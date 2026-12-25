import { createHash, randomUUID } from 'node:crypto'
import { specTypeSchemas, type Tool } from '@modelcontextprotocol/server'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv'
import { WebSocket, WebSocketServer } from 'ws'
import { fromBrowser, isObject, MAX_FRAME_BYTES, MAX_TOOLS_PER_PAGE, type FromAdapter, type JsonObject, type ToolDescriptor, type ToolRejection } from '../../rpc-protocol'

type Validator = ReturnType<AjvJsonSchemaValidator['getValidator']>

interface Entry {
  id: string
  socket: WebSocket
  tool: Tool
  schemaKey: string
  validate: Validator
  validateOutput?: Validator
}

interface PendingCall {
  socket: WebSocket
  resolve(value: unknown): void
  reject(error: Error): void
}

const MAX_PENDING_CALLS = 128

// Claude Code applies the limit after adding the server name from our MCP configs.
const MAX_PUBLIC_NAME_LENGTH = 128 - 'mcp__appmcp__'.length

function exposedName(pageId: string, name: string) {
  const readable = pageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'page'
  const pageDigest = createHash('sha256').update(pageId).digest('hex').slice(0, 16)
  const page = 'p_' + readable + '_' + pageDigest
  const literal = page + '__' + name
  if (!name.includes('.') && literal.length <= MAX_PUBLIC_NAME_LENGTH) return literal

  // Claude Code folds dots into underscores. Keep aliases outside the literal namespace
  // so even a tool named exactly like an alias suffix can coexist with it.
  const prefix = page + '_h__'
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 8)
  const stem = name.replaceAll('.', '_').slice(0, MAX_PUBLIC_NAME_LENGTH - prefix.length - digest.length - 1)
  return prefix + stem + '_' + digest
}

function registry(pageId: string, label: string, socket: WebSocket,
  descriptors: ToolDescriptor[], current: ReadonlyMap<string, Entry>) {
  const entries = new Map<string, Entry>()
  const seenNames = new Set<string>()
  const seenIds = new Set<string>()
  const schemaIds = new Set<string>()
  const acceptedIds: string[] = []
  const rejected: ToolRejection[] = []
  for (const { id, name, description, title, inputSchema, outputSchema, annotations } of descriptors) {
    if (seenNames.has(name) || seenIds.has(id)) throw new Error('Duplicate tool name or id')
    seenNames.add(name)
    seenIds.add(id)
    if (entries.size >= MAX_TOOLS_PER_PAGE) {
      rejected.push({ id, reason: 'Page limit of ' + MAX_TOOLS_PER_PAGE + ' tools reached' })
      continue
    }
    const publicName = exposedName(pageId, name)
    if (entries.has(publicName)) {
      rejected.push({ id, reason: 'MCP tool name collision' })
      continue
    }
    const schemaId = inputSchema.$id
    if (typeof schemaId === 'string' && schemaIds.has(schemaId)) {
      rejected.push({ id, reason: 'Duplicate inputSchema $id' })
      continue
    }
    try {
      const tool = specTypeSchemas.Tool['~standard'].validate({
        name: publicName, description: '[' + label + '] ' + description, title, inputSchema, outputSchema, annotations,
      })
      if (tool.issues || inputSchema.$async || outputSchema?.$async || (outputSchema && outputSchema.type !== 'object')) {
        rejected.push({ id, reason: 'Expected synchronous MCP object schemas' })
        continue
      }
      // Reuse only this socket's unchanged schemas. AJV caches $id even after some failed compilations.
      const prior = current.get(publicName)
      const schemaKey = JSON.stringify([inputSchema, outputSchema])
      const cached = prior?.socket === socket && prior.schemaKey === schemaKey ? prior : undefined
      const validate = cached?.validate ?? new AjvJsonSchemaValidator().getValidator(inputSchema)
      const validateOutput = outputSchema
        ? cached?.validateOutput ?? new AjvJsonSchemaValidator().getValidator(outputSchema)
        : undefined
      entries.set(publicName, { id, socket, tool: tool.value, schemaKey, validate, validateOutput })
      if (typeof schemaId === 'string') schemaIds.add(schemaId)
      acceptedIds.push(id)
    } catch {
      rejected.push({ id, reason: 'Cannot compile tool schema. Check its types and $ref targets.' })
    }
  }
  return { entries, acceptedIds, rejected }
}

function send(socket: WebSocket, message: FromAdapter) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

/** Routes each exposed tool to the exact page connection that registered it. */
export class Gateway {
  readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })
  onChange?: () => void
  private readonly pages = new Map<string, { socket: WebSocket; token: string }>()
  private readonly entries = new Map<string, Entry>()
  private readonly pending = new Map<string, PendingCall>()
  private readonly heartbeat: NodeJS.Timeout

  constructor(private readonly callTimeoutMs: number, heartbeatMs: number) {
    const waitingForPong = new WeakSet<WebSocket>()
    this.sockets.on('connection', socket => {
      socket.on('pong', () => waitingForPong.delete(socket))
      socket.on('error', () => socket.terminate())
      socket.on('close', () => this.removeSocket(socket))
      socket.on('message', (data, binary) => {
        if (socket.readyState !== WebSocket.OPEN) return
        try {
          if (binary) throw new Error('Expected JSON text')
          this.receive(socket, JSON.parse(data.toString()))
        } catch {
          socket.close(1008, 'Invalid AppMCP message or tool schema')
        }
      })
    })
    this.heartbeat = setInterval(() => {
      for (const socket of this.sockets.clients) {
        if (waitingForPong.has(socket)) socket.terminate()
        else if (socket.readyState === WebSocket.OPEN) {
          waitingForPong.add(socket)
          socket.ping()
        }
      }
    }, heartbeatMs)
  }

  private receive(socket: WebSocket, message: unknown) {
    if (!fromBrowser(message)) throw new Error('Invalid bridge message')
    if (message.type === 'sync') {
      const { pageId, pageToken, tools } = message
      const prior = this.pages.get(pageId)
      if (prior && prior.socket !== socket && pageToken !== prior.token) throw new Error('Page identity token mismatch')
      const { entries, acceptedIds, rejected } = registry(pageId, message.label.trim(), socket, tools, this.entries)
      for (const name of entries.keys()) {
        const collision = this.entries.get(name)
        if (collision && collision.socket !== socket && collision.socket !== prior?.socket) throw new Error('Page ID collision')
      }
      if (prior && prior.socket !== socket) {
        this.removeSocket(prior.socket, false)
        prior.socket.close(4001, 'Page identity reconnected elsewhere')
      }
      // A new snapshot replaces registrations but leaves in-flight calls on this socket intact.
      this.clearRegistry(socket)
      const token = prior?.token ?? pageToken
      this.pages.set(pageId, { socket, token })
      for (const [name, entry] of entries) this.entries.set(name, entry)
      send(socket, { type: 'synced', pageToken: token, acceptedIds, rejected })
      this.onChange?.()
      return
    }
    const call = this.pending.get(message.id)
    if (!call || call.socket !== socket) return
    if (message.type === 'result') call.resolve(message.value)
    else call.reject(new Error(message.message))
  }

  private clearRegistry(socket: WebSocket) {
    for (const [id, page] of this.pages) {
      if (page.socket !== socket) continue
      this.pages.delete(id)
      for (const [name, entry] of this.entries) {
        if (entry.socket === socket) this.entries.delete(name)
      }
      return true
    }
    return false
  }

  private removeSocket(socket: WebSocket, notify = true) {
    if (!this.clearRegistry(socket)) return
    for (const [id, call] of this.pending) {
      if (call.socket !== socket) continue
      call.reject(new Error('Frontend page disconnected'))
      this.pending.delete(id)
    }
    if (notify) this.onChange?.()
  }

  list() {
    return Array.from(this.entries.values(), ({ tool }) => tool)
  }

  has(name: string) {
    return this.entries.has(name)
  }

  async call(name: string, args: JsonObject, signal: AbortSignal) {
    const entry = this.entries.get(name)
    if (!entry || entry.socket.readyState !== WebSocket.OPEN) throw new Error('Target frontend page is unavailable')
    if (this.pending.size >= MAX_PENDING_CALLS) throw new Error('Too many pending tool calls')
    const validation = entry.validate(args)
    if (!validation.valid) throw new Error('Invalid arguments: ' + validation.errorMessage)
    signal.throwIfAborted()
    const { socket } = entry
    const id = randomUUID()
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const cancel = (reason: string) => {
      if (!this.pending.delete(id)) return
      send(socket, { type: 'cancel', id })
      reject(new Error(reason))
    }
    const abort = () => cancel('Tool call cancelled')
    const timer = setTimeout(() => cancel('Frontend tool timed out'), this.callTimeoutMs)
    this.pending.set(id, { socket, resolve, reject })
    signal.addEventListener('abort', abort, { once: true })
    try {
      send(socket, { type: 'call', id, toolId: entry.id, arguments: args })
      const value = await promise
      if (entry.validateOutput && (!isObject(value) || !entry.validateOutput(value).valid)) {
        throw new Error('Tool result does not match outputSchema')
      }
      return { value, outputSchema: entry.tool.outputSchema }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      this.pending.delete(id)
    }
  }

  async close(): Promise<void> {
    this.onChange = undefined
    clearInterval(this.heartbeat)
    for (const call of this.pending.values()) call.reject(new Error('Adapter shutting down'))
    this.pending.clear()
    for (const socket of this.sockets.clients) socket.terminate()
    await new Promise<void>(resolve => this.sockets.close(() => resolve()))
  }
}
