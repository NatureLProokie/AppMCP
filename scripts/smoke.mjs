import assert from 'node:assert/strict'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const port = process.env.APPMCP_PORT ?? '8789'
const endpoint = new URL(process.env.APPMCP_URL ?? 'http://127.0.0.1:' + port + '/mcp')
const token = process.env.APPMCP_TOKEN
const client = new Client({ name: 'appmcp-smoke', version: '0.1.1' }, {
  versionNegotiation: { mode: 'auto' },
})
const transport = new StreamableHTTPClientTransport(endpoint, {
  requestInit: token ? { headers: { Authorization: 'Bearer ' + token } } : {},
})
try {
  await client.connect(transport)
  const { tools } = await client.listTools()
  console.log('MCP', client.getNegotiatedProtocolVersion(), 'tools/list', tools.map(({ name }) => name))
  const currentModel = tools.find(({ name }) => name.endsWith('__get_current_model'))
  assert.ok(currentModel, 'Open the Vue demo and wait for synchronization')
  const result = await client.callTool({ name: currentModel.name, arguments: {} })
  assert.ok(!result.isError, result.content[0]?.text)
  const data = JSON.parse(result.content[0].text)
  assert.ok(data.model.id && data.pageId && data.callNumber > 0)
  assert.deepEqual(result.structuredContent, data)
  console.log('tools/call get_current_model', data)
} finally {
  await client.close()
}
