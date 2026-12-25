import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport,
  type Server,
} from '@modelcontextprotocol/server'
import type { Gateway } from './gateway'
import { createToolServer } from './mcp'

interface Session {
  server: Server
  transport: WebStandardStreamableHTTPServerTransport
  lastUsed: number
  open: number
}

export function serveHttp(gateway: Gateway) {
  // 2026-07-28 uses per-request servers and subscriptions/listen. A 2025 client
  // needs a session and a persistent GET stream for the same list_changed event.
  const modern = createMcpHandler(() => createToolServer(gateway))
  const sessions = new Map<string, Session>()

  async function dispatch(request: Request) {
    const id = request.headers.get('mcp-session-id')
    if (id) {
      const session = sessions.get(id)
      if (!session) return new Response('MCP session expired', { status: 404 })
      return session.transport.handleRequest(request)
    }
    if (request.method !== 'POST' || !(await isLegacyRequest(request))) return modern.fetch(request)
    if (sessions.size >= 100) return new Response('Too many MCP sessions', { status: 503 })
    const server = createToolServer(gateway)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized(id) {
        sessions.set(id, { server, transport, open: 0, lastUsed: Date.now() })
      },
    })
    server.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId)
    }
    await server.connect(transport)
    try {
      return await transport.handleRequest(request)
    } finally {
      if (!transport.sessionId) await server.close()
    }
  }

  const handler = toNodeHandler({ fetch: dispatch })
  const cleanup = setInterval(() => {
    for (const session of sessions.values()) {
      if (!session.open && Date.now() - session.lastUsed > 30 * 60_000) void session.server.close()
    }
  }, 60_000)

  gateway.onChange = () => {
    modern.notify.toolsChanged()
    for (const { server } of sessions.values()) {
      void server.sendToolListChanged().catch((error) => console.error('[appmcp]', error.message))
    }
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse) {
      const id = req.headers['mcp-session-id']
      const session = typeof id === 'string' ? sessions.get(id) : undefined
      if (session) session.open++
      try {
        await handler(req, res)
      } finally {
        if (session) {
          session.open--
          session.lastUsed = Date.now()
        }
      }
    },
    async close() {
      clearInterval(cleanup)
      await Promise.all([modern.close(), ...Array.from(sessions.values(), ({ server }) => server.close())])
    },
  }
}
