import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { localhostAllowedHostnames, validateHostHeader } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { DEFAULT_WS_PATH } from '../../rpc-protocol'
import { Gateway } from './gateway'
import { serveHttp } from './http'
import { createToolServer } from './mcp'

export interface Identity {
  /** Stable, verified account or tenant identifier shared by browser and MCP requests. */
  subject: string
  /** Abort on logout or expiry to disconnect this session's active streams. */
  signal?: AbortSignal
}

export interface AdapterOptions {
  host?: string
  port?: number
  transport?: 'http' | 'stdio'
  wsPath?: string
  /** Exact browser origins, including scheme and non-default port. */
  allowedOrigins?: string[]
  /** Optional existing login check on the WebSocket upgrade, e.g. an HttpOnly cookie. */
  authorizeBrowser?: (req: IncomingMessage) => boolean | Promise<boolean>
  /** Optional MCP HTTP bearer token. Never sent to the browser. */
  token?: string
  /** HTTP only. Authenticate both channels and isolate their gateway and MCP sessions by subject. */
  authenticate?: (req: IncomingMessage, channel: 'browser' | 'mcp') => Identity | null | Promise<Identity | null>
  callTimeoutMs?: number
  heartbeatMs?: number
}

export const DEFAULT_PORT = 8789
export const DEV_ORIGINS = [
  'http://127.0.0.1:5178',
  'http://localhost:5178',
]

function authorized(header: string | undefined, token: string) {
  const received = Buffer.from(header ?? '')
  const expected = Buffer.from('Bearer ' + token)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

function stdio(gateway: Gateway) {
  return serveStdio(() => {
    const server = createToolServer(gateway)
    gateway.onChange = () => {
      void server.sendToolListChanged().catch((error) => console.error('[appmcp]', error.message))
    }
    return server
  })
}

/** Start one gateway and one MCP transport. In stdio mode the HTTP listener only accepts WS. */
export async function startAdapter(options: AdapterOptions = {}) {
  const {
    host = '127.0.0.1', port = DEFAULT_PORT, wsPath = DEFAULT_WS_PATH, transport = 'http',
    token, callTimeoutMs = 30_000, heartbeatMs = 25_000, authorizeBrowser, authenticate,
  } = options
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port')
  if (!/^\/(?!\/)[^?#]+$/.test(wsPath) || wsPath === '/mcp') throw new Error('Invalid WebSocket path')
  for (const duration of [callTimeoutMs, heartbeatMs]) {
    if (!Number.isInteger(duration) || duration <= 0 || duration > 2147483647) throw new Error('Invalid timeout')
  }
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host)
  if (authenticate && transport !== 'http') throw new Error('Identity isolation requires HTTP transport')
  if (token !== undefined && !token.trim()) throw new Error('APPMCP_TOKEN must not be blank')
  if (!loopback && !authorizeBrowser && !authenticate) {
    throw new Error('Provide authorizeBrowser when binding the adapter outside loopback')
  }
  if (!loopback && transport === 'http' && !token && !authenticate) {
    throw new Error('Set APPMCP_TOKEN when exposing MCP HTTP outside loopback')
  }
  if (!loopback && !options.allowedOrigins?.length) throw new Error('Specify allowedOrigins outside loopback')
  const origins = new Set(options.allowedOrigins ?? DEV_ORIGINS)
  const hostnames = localhostAllowedHostnames()
  for (const origin of origins) {
    const url = new URL(origin)
    if (!['https:', 'http:'].includes(url.protocol) || origin !== url.origin) {
      throw new Error('Expected an exact browser origin: ' + origin)
    }
    hostnames.push(url.hostname)
  }
  function trusted(req: IncomingMessage) {
    return validateHostHeader(req.headers.host, hostnames).ok &&
      (req.headers.origin === undefined || origins.has(req.headers.origin))
  }

  // Each identity owns the entire MCP transport, including legacy sessions and list-change streams.
  function createScope() {
    const gateway = new Gateway(callTimeoutMs, heartbeatMs)
    const http = transport === 'http' ? serveHttp(gateway) : undefined
    return {
      gateway, http, active: 0, lastUsed: Date.now(),
      close: () => Promise.all([gateway.close(), http?.close()]),
    }
  }
  const scopes = new Map<string, ReturnType<typeof createScope>>()
  let pipe: ReturnType<typeof serveStdio> | undefined
  let closing: Promise<void> | undefined
  const pendingUpgrades = new Set<Duplex>()
  const cleanup = authenticate && setInterval(() => {
    for (const [subject, scope] of scopes) {
      if (scope.active || scope.gateway.sockets.clients.size || Date.now() - scope.lastUsed < 30 * 60_000) continue
      scopes.delete(subject)
      void scope.close().catch(() => console.error('[appmcp] Failed to close idle session'))
    }
  }, 60_000)

  async function identify(req: IncomingMessage, channel: 'browser' | 'mcp'): Promise<Identity | null> {
    try {
      if (channel === 'browser' && authorizeBrowser && !(await authorizeBrowser(req))) return null
      if (!authenticate) return { subject: 'local' }
      const identity = await authenticate(req, channel)
      if (typeof identity?.subject !== 'string' || !identity.subject.trim() || identity.signal?.aborted) return null
      return identity
    } catch {
      return null
    }
  }

  function getScope(subject: string) {
    const existing = scopes.get(subject)
    if (existing) return existing
    if (scopes.size >= 100) return undefined
    const scope = createScope()
    scopes.set(subject, scope)
    return scope
  }

  const server = createServer((req, res) => {
    if (!trusted(req)) return res.writeHead(403).end()
    if (transport !== 'http' || req.url?.split('?')[0] !== '/mcp') return res.writeHead(404).end()
    async function handle() {
      const allowed = !token || authorized(req.headers.authorization, token)
      const identity = allowed && await identify(req, 'mcp')
      if (closing || res.destroyed) return res.destroy()
      if (!identity || identity.signal?.aborted) {
        return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
      }
      const scope = getScope(identity.subject)
      if (!scope?.http) return res.writeHead(503).end()
      const revoke = () => res.destroy()
      scope.active++
      identity.signal?.addEventListener('abort', revoke, { once: true })
      res.once('close', () => {
        scope.active--
        scope.lastUsed = Date.now()
        identity.signal?.removeEventListener('abort', revoke)
      })
      await scope.http.handle(req, res)
    }
    void handle().catch(() => res.destroy())
  })

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (req.url?.split('?')[0] !== wsPath || !origins.has(req.headers.origin ?? '') || !trusted(req)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    async function upgrade() {
      const identity = await identify(req, 'browser')
      if (closing || socket.destroyed) return socket.destroy()
      if (!identity || identity.signal?.aborted) {
        return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      }
      const scope = getScope(identity.subject)
      if (!scope) return socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      const { sockets } = scope.gateway
      sockets.handleUpgrade(req, socket, head, connection => {
        const revoke = () => connection.terminate()
        identity.signal?.addEventListener('abort', revoke, { once: true })
        connection.once('close', () => {
          identity.signal?.removeEventListener('abort', revoke)
          scope.lastUsed = Date.now()
        })
        sockets.emit('connection', connection, req)
      })
    }
    pendingUpgrades.add(socket)
    void upgrade().catch(() => socket.destroy()).finally(() => pendingUpgrades.delete(socket))
  })

  async function shutdown() {
    if (cleanup) clearInterval(cleanup)
    const stopped = new Promise<void>(resolve => server.close(() => resolve()))
    for (const socket of pendingUpgrades) socket.destroy()
    await Promise.all([pipe?.close(), ...Array.from(scopes.values(), scope => scope.close())])
    server.closeAllConnections()
    await stopped
  }
  const close = () => closing ??= shutdown()
  try {
    server.listen(port, host)
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener')
    if (transport === 'stdio') {
      const scope = createScope()
      scopes.set('local', scope)
      pipe = stdio(scope.gateway)
    }
    return { port: address.port, close }
  } catch (error) {
    await close()
    throw error
  }
}
