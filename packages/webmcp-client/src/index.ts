import type { WebMCP } from '@w3c/webmcp-polyfill'
import { DEFAULT_WS_PATH, MAX_FRAME_BYTES, MAX_PAGE_LABEL_LENGTH, REPLACED, fromAdapter, type FromAdapter, type FromBrowser } from '../../rpc-protocol'
import { discover, ensureWebMCP, execute, type RejectedTool } from './webmcp'

const MAX_RECENT_CALLS = 2048

export { ensureWebMCP }
export type { WebMCP, RejectedTool }

export type BridgeStatus =
  | { state: 'connecting' | 'reconnecting' | 'replaced' | 'closed' }
  | { state: 'connected'; toolCount: number; pageId: string; label: string; rejectedTools: RejectedTool[] }
  | { state: 'error'; message: string }

export interface BridgeOptions {
  context?: WebMCP.ModelContext
  /** Root-relative path or an absolute ws(s) URL, independent of the SPA base. */
  path?: string
  /** Readable base label. A short per-page identifier is appended automatically. */
  label?: string
  onStatus?: (status: BridgeStatus) => void
}

function socketUrl(path: string): URL {
  const url = new URL(path, window.location.origin)
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (url.protocol !== 'wss:' && (url.protocol !== 'ws:' || window.location.protocol === 'https:')) {
    throw new Error('Invalid or insecure WebSocket URL')
  }
  return url
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function randomId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function truncateLabel(value: string, maxLength: number) {
  let result = ''
  for (const character of value) {
    if (result.length + character.length > maxLength) break
    result += character
  }
  return result.trimEnd()
}

/** Bind only this connection to its Tool handles and outstanding executions. */
function bind(socket: WebSocket, context: WebMCP.ModelContext, pageId: string, label: string,
  pageToken: { value: string }, synced: (count: number, rejectedTools: RejectedTool[]) => void) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const running = new Map<string, AbortController>()
  const recent = new Map<string, ReturnType<typeof setTimeout>>()
  let registry = new Map<string, WebMCP.Tool>()
  let awaiting: Awaited<ReturnType<typeof discover>> | undefined
  let nextId = 0
  let reading = false
  let dirty = false

  function send(message: FromBrowser) {
    if (signal.aborted || socket.readyState !== WebSocket.OPEN) return
    const frame = JSON.stringify(message)
    if (new TextEncoder().encode(frame).length > MAX_FRAME_BYTES) {
      if (message.type === 'sync') throw new Error('Tool snapshot exceeds 1 MiB')
      socket.send(JSON.stringify({ type: 'error', id: message.id, message: 'Tool response exceeds 1 MiB' }))
      return
    }
    socket.send(frame)
  }

  // At most one snapshot is in flight. An ordered 'synced' frame is the cutover point:
  // calls sent before it still target the handles from the previous discovery.
  async function sync() {
    dirty = true
    if (reading || awaiting || signal.aborted) return
    reading = true
    try {
      do {
        dirty = false
        const snapshot = await discover(context, () => String(++nextId))
        if (signal.aborted) return
        if (dirty) continue
        awaiting = snapshot
        send({ type: 'sync', pageId, pageToken: pageToken.value, label, tools: snapshot.tools })
      } while (dirty)
    } catch (error) {
      if (!signal.aborted) {
        console.error('[appmcp] Tool discovery failed', messageOf(error))
        socket.close(4002, 'Tool discovery failed')
      }
    } finally {
      reading = false
    }
  }

  async function call(request: Extract<FromAdapter, { type: 'call' }>) {
    if (recent.has(request.id)) return socket.close(4003, 'Duplicate tool call ID')
    if (recent.size >= MAX_RECENT_CALLS) {
      send({ type: 'error', id: request.id, message: 'Too many recent tool calls. Retry after older calls expire.' })
      return
    }
    const replayExpiry = setTimeout(() => recent.delete(request.id), 60_000)
    if (typeof replayExpiry === 'object' && replayExpiry !== null && 'unref' in replayExpiry) replayExpiry.unref()
    recent.set(request.id, replayExpiry)
    const controller = new AbortController()
    running.set(request.id, controller)
    try {
      const value = await execute(context, registry.get(request.toolId), request.arguments, controller.signal)
      if (value === undefined) throw new Error('Tool results must be JSON serializable')
      if (!controller.signal.aborted) send({ type: 'result', id: request.id, value })
    } catch (error) {
      if (!controller.signal.aborted) send({ type: 'error', id: request.id, message: messageOf(error) })
    } finally {
      running.delete(request.id)
    }
  }

  socket.addEventListener('message', ({ data }) => {
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch {
      socket.close(4003, 'Invalid JSON')
      return
    }
    if (!fromAdapter(message)) {
      socket.close(4003, 'Invalid adapter message')
      return
    }
    if (message.type === 'call' && recent.has(message.id)) {
      socket.close(4003, 'Duplicate tool call ID')
      return
    }
    switch (message.type) {
      case 'synced': {
        if (!awaiting) return
        const { registry: next, rejectedTools } = awaiting
        for (const { id, reason } of message.rejected ?? []) {
          const tool = next.get(id)
          if (!tool) return socket.close(4003, 'Invalid rejected tool ID')
          rejectedTools.push({ name: tool.name, reason })
          next.delete(id)
        }
        if (message.acceptedIds) {
          const accepted = new Set(message.acceptedIds)
          if (accepted.size !== next.size || accepted.size !== message.acceptedIds.length ||
            message.acceptedIds.some(id => !next.has(id))) {
            return socket.close(4003, 'Invalid accepted tool IDs')
          }
        }
        pageToken.value = message.pageToken
        registry = next
        awaiting = undefined
        synced(registry.size, rejectedTools)
        if (dirty) void sync()
        break
      }
      case 'call':
        if (!running.has(message.id)) void call(message)
        break
      case 'cancel':
        running.get(message.id)?.abort()
    }
  }, { signal })

  context.addEventListener('toolchange', sync, { signal })
  void sync()
  return () => {
    lifetime.abort()
    for (const call of running.values()) call.abort()
    running.clear()
    for (const expiry of recent.values()) clearTimeout(expiry)
    recent.clear()
    registry.clear()
    awaiting = undefined
  }
}

/** Start a reconnecting bridge. Close it when the application unmounts. */
export function connectWebMCP(options: BridgeOptions = {}): { close(): void } {
  const { context = ensureWebMCP(), path = DEFAULT_WS_PATH, onStatus } = options
  const pageId = randomId()
  const suffix = ` · ${pageId.slice(0, 8)}`
  const requestedLabel = options.label?.trim() || document.title.trim() || window.location.host || 'page'
  const label = `${truncateLabel(requestedLabel, MAX_PAGE_LABEL_LENGTH - suffix.length) || 'page'}${suffix}`
  const url = socketUrl(path)
  const lifetime = new AbortController()
  const { signal } = lifetime
  let socket: WebSocket | undefined
  let unbind: (() => void) | undefined
  let retry: number | undefined
  let delay = 500
  let suspended = false
  const pageToken = { value: randomId() }

  function disconnect() {
    window.clearTimeout(retry)
    unbind?.()
    unbind = undefined
    const previous = socket
    socket = undefined
    previous?.close(1000, 'Page closed')
  }

  function connect() {
    if (socket || signal.aborted || suspended) return
    const ws = new WebSocket(url)
    socket = ws
    onStatus?.({ state: 'connecting' })
    ws.onopen = () => {
      if (socket !== ws) return
      unbind = bind(ws, context, pageId, label, pageToken, (toolCount, rejectedTools) => {
        delay = 500
        onStatus?.({ state: 'connected', toolCount, pageId, label, rejectedTools })
      })
    }
    ws.onclose = ({ code, reason }) => {
      if (socket !== ws) return
      disconnect()
      if (suspended) return
      if (code === REPLACED) {
        lifetime.abort()
        onStatus?.({ state: 'replaced' })
      } else if ([1008, 1009, 4002, 4003].includes(code)) {
        lifetime.abort()
        onStatus?.({ state: 'error', message: reason || 'Bridge message rejected' })
      } else {
        retry = window.setTimeout(connect, delay)
        delay = Math.min(delay * 2, 10_000)
        onStatus?.({ state: 'reconnecting' })
      }
    }
  }

  connect()
  window.addEventListener('pagehide', () => {
    suspended = true
    disconnect()
  }, { signal })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      suspended = false
      connect()
    }
  }, { signal })
  return {
    close() {
      if (signal.aborted) return
      lifetime.abort()
      disconnect()
      onStatus?.({ state: 'closed' })
    },
  }
}
