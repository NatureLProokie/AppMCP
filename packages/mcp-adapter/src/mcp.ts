import { ProtocolError, ProtocolErrorCode, Server, type CallToolResult } from '@modelcontextprotocol/server'
import { isObject } from '../../rpc-protocol'
import type { Gateway } from './gateway'

export function createToolServer(gateway: Gateway) {
  const server = new Server(
    { name: 'appmcp', version: '0.1.1' },
    { capabilities: { tools: { listChanged: true } } },
  )
  server.setRequestHandler('tools/list', () => ({ tools: gateway.list() }))
  server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
    const { name } = params
    if (!gateway.has(name)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown frontend tool: ' + name)
    }
    try {
      const { value, outputSchema } = await gateway.call(name, params.arguments ?? {}, mcpReq.signal)
      const result: CallToolResult = {
        content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) ?? String(value) }],
      }
      if (isObject(value)) result.structuredContent = value
      return server.projectCallToolResult(result, outputSchema)
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Frontend tool failed'
      return { isError: true, content: [{ type: 'text', text }] }
    }
  })
  return server
}
