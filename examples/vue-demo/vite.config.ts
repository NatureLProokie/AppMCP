import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

const port = Number(process.env.APPMCP_PORT ?? 8789)
const path = process.env.APPMCP_WS_PATH ?? '/appmcp/ws'
const keyPath = process.env.APPMCP_HTTPS_KEY
const certPath = process.env.APPMCP_HTTPS_CERT
if (Boolean(keyPath) !== Boolean(certPath)) throw new Error('Provide both the HTTPS key and certificate')
const https = keyPath && certPath ? { key: readFileSync(keyPath), cert: readFileSync(certPath) } : undefined
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  plugins: [vue()],
  define: {
    'import.meta.env.APPMCP_DEV_PATH': JSON.stringify(path),
    'import.meta.env.APPMCP_DEV_MCP_URL': JSON.stringify('http://127.0.0.1:' + port + '/mcp'),
  },
  build: {
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three.core.js$/ },
            { name: 'three-renderer', test: /three.module.js$/ },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    fs: { allow: [local('./'), local('../../node_modules'), local('../../packages/webmcp-client/dist')] },
    https,
    port: 5178,
    strictPort: true,
    proxy: {
      [path]: { target: 'http://127.0.0.1:' + port, ws: true },
    },
  },
})
