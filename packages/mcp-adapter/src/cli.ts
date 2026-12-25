#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { startAdapter, DEFAULT_PORT } from './server'

const { values } = parseArgs({
  options: {
    help: { type: 'boolean', short: 'h' },
    stdio: { type: 'boolean' },
    host: { type: 'string', default: process.env.APPMCP_HOST ?? '127.0.0.1' },
    port: { type: 'string', default: process.env.APPMCP_PORT ?? String(DEFAULT_PORT) },
    'allowed-origins': { type: 'string', default: process.env.APPMCP_ALLOWED_ORIGINS },
    'ws-path': { type: 'string', default: process.env.APPMCP_WS_PATH },
  },
})
if (values.help) {
  console.log('Usage: appmcp [--stdio] [--host HOST] [--port PORT] [--ws-path PATH] [--allowed-origins ORIGINS]')
  console.log('Environment: APPMCP_HOST, APPMCP_PORT, APPMCP_WS_PATH, APPMCP_ALLOWED_ORIGINS,')
  console.log('  APPMCP_TOKEN, APPMCP_CALL_TIMEOUT_MS, APPMCP_HEARTBEAT_MS')
  console.log('The CLI binds to loopback only. For non-loopback bindings, use startAdapter() with')
  console.log('authorizeBrowser or authenticate, allowedOrigins, and MCP HTTP access control.')
  process.exit(0)
}
const transport = values.stdio ? 'stdio' : 'http'
const callTimeoutMs = process.env.APPMCP_CALL_TIMEOUT_MS
const heartbeatMs = process.env.APPMCP_HEARTBEAT_MS
const adapter = await startAdapter({
  transport,
  host: values.host,
  port: Number(values.port),
  allowedOrigins: values['allowed-origins']?.split(',').map((origin) => origin.trim()),
  wsPath: values['ws-path'],
  token: process.env.APPMCP_TOKEN,
  callTimeoutMs: callTimeoutMs === undefined ? undefined : Number(callTimeoutMs),
  heartbeatMs: heartbeatMs === undefined ? undefined : Number(heartbeatMs),
})
console.error('[appmcp] MCP ' + transport + ' · listening on ' + values.host + ':' + adapter.port)
process.once('SIGINT', adapter.close)
process.once('SIGTERM', adapter.close)
if (values.stdio) process.stdin.once('end', adapter.close)
