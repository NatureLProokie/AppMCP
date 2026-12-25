import { installWebMCP, type WebMCP } from '@w3c/webmcp-polyfill'
import { isObject, type ToolDescriptor } from '../../rpc-protocol'
import { installInsecureWebMCP } from './insecure'

/** Call in the browser, before the application registers its first tool. */
export function ensureWebMCP(): WebMCP.ModelContext {
  if (typeof document === 'undefined') {
    throw new Error('WebMCP requires a browser document')
  }
  installWebMCP()
  if (!document.modelContext) installInsecureWebMCP()
  const context = document.modelContext
  if (!context?.registerTool || !context.getTools || !context.executeTool) {
    throw new Error('This browser exposes an incomplete document.modelContext')
  }
  return context
}

export interface RejectedTool {
  name: string
  reason: string
}

export async function discover(context: WebMCP.ModelContext, nextId: () => string) {
  const registry = new Map<string, WebMCP.Tool>()
  const tools: ToolDescriptor[] = []
  const rejectedTools: RejectedTool[] = []
  for (const tool of await context.getTools()) {
    // getTools also discovers same-origin frames. This bridge belongs to this document.
    const owner = tool.source ?? tool.window
    if (owner !== undefined && owner !== window) continue
    if (tool.source === null) continue
    if (typeof tool.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name)) {
      rejectedTools.push({ name: String(tool.name ?? ''), reason: 'Tool name must be 1 to 128 ASCII letters, digits, "_", "-" or "."' })
      continue
    }
    if (typeof tool.description !== 'string' || !tool.description.trim()) {
      rejectedTools.push({ name: tool.name, reason: 'Tool description must not be empty' })
      continue
    }
    const schema = tool.inputSchema ?? { properties: {} }
    if (!isObject(schema) || ('type' in schema && schema.type !== 'object')) {
      rejectedTools.push({ name: tool.name, reason: 'MCP inputSchema must describe an object' })
      continue
    }
    const output = tool.outputSchema
    if (output != null && (!isObject(output) || ('type' in output && output.type !== 'object'))) {
      rejectedTools.push({ name: tool.name, reason: 'MCP outputSchema must describe an object' })
      continue
    }
    const id = nextId()
    registry.set(id, tool)
    const readOnlyHint = tool.annotations?.readOnlyHint
    tools.push({
      id,
      name: tool.name,
      description: tool.description,
      inputSchema: { type: 'object', ...schema },
      ...(output && { outputSchema: { type: 'object', ...output } }),
      ...(tool.title && { title: tool.title }),
      ...(typeof readOnlyHint === 'boolean' && { annotations: { readOnlyHint } }),
    })
  }
  return { registry, tools, rejectedTools }
}

export async function execute(context: WebMCP.ModelContext, tool: WebMCP.Tool | undefined,
  args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  if (!tool) throw new Error('Tool registration is no longer available')
  // The official polyfill returns JSON text. Native implementations may return
  // the structured value directly, so keep both WebMCP execution forms usable.
  const result: unknown = await context.executeTool(tool, args, { signal })
  if (typeof result !== 'string') return result
  try {
    return JSON.parse(result)
  } catch {
    return result
  }
}
