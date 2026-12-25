import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { startAdapter, DEFAULT_PORT } from '@appmcp/adapter'
import { ensureDevCert } from './dev-cert.mjs'

const host = '127.0.0.1'
if (process.env.APPMCP_HOST && process.env.APPMCP_HOST !== host) {
  throw new Error('The demo binds to 127.0.0.1. Use startAdapter() with authentication for network access.')
}
if (process.env.APPMCP_HTTPS === '1') {
  const cert = ensureDevCert()
  process.env.APPMCP_HTTPS_KEY = cert.keyPath
  process.env.APPMCP_HTTPS_CERT = cert.certPath
}
const scheme = process.env.APPMCP_HTTPS_KEY && process.env.APPMCP_HTTPS_CERT ? 'https' : 'http'
const origin = `${scheme}://${host}:5178`
const adapter = await startAdapter({
  host,
  port: Number(process.env.APPMCP_PORT ?? DEFAULT_PORT),
  wsPath: process.env.APPMCP_WS_PATH,
  token: process.env.APPMCP_TOKEN,
  allowedOrigins: [origin],
})
process.env.APPMCP_PORT = String(adapter.port)
let vite
try {
  const root = fileURLToPath(new URL('../examples/vue-demo', import.meta.url))
  vite = await createServer({ root })
  vite.httpServer.once('close', adapter.close)
  await vite.listen()
  console.log('MCP  http://127.0.0.1:' + adapter.port + '/mcp')
  console.log('Vue  ' + origin + '/')
} catch (error) {
  await Promise.all([vite?.close(), adapter.close()])
  throw error
}
