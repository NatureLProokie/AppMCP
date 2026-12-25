export const DEFAULT_WS_PATH = '/appmcp/ws'
export const REPLACED = 4001
export const MAX_PAGE_LABEL_LENGTH = 80
export const MAX_TOOLS_PER_PAGE = 128
export const MAX_FRAME_BYTES = 1024 * 1024

export type JsonObject = Record<string, unknown>

// An id is scoped to a single WebSocket. Only explicitly selected metadata goes on the wire.
export interface ToolDescriptor {
  id: string
  name: string
  description: string
  inputSchema: JsonObject
  outputSchema?: JsonObject
  title?: string
  annotations?: { readOnlyHint: boolean }
}

export type FromBrowser =
  | { type: 'sync'; pageId: string; pageToken: string; label: string; tools: ToolDescriptor[] }
  | { type: 'result'; id: string; value: unknown }
  | { type: 'error'; id: string; message: string }

export interface ToolRejection {
  id: string
  reason: string
}

export type FromAdapter =
  | { type: 'synced'; pageToken: string; acceptedIds?: string[]; rejected?: ToolRejection[] }
  | { type: 'call'; id: string; toolId: string; arguments: JsonObject }
  | { type: 'cancel'; id: string }

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function isTool(value: unknown): value is ToolDescriptor {
  return isObject(value) && isId(value.id) &&
    typeof value.name === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value.name) &&
    typeof value.description === 'string' && value.description.trim().length > 0 && isObject(value.inputSchema) &&
    (value.outputSchema === undefined || isObject(value.outputSchema)) &&
    (value.title === undefined || typeof value.title === 'string') &&
    (value.annotations === undefined ||
      (isObject(value.annotations) && typeof value.annotations.readOnlyHint === 'boolean'))
}

export function fromBrowser(value: unknown): value is FromBrowser {
  if (!isObject(value)) return false
  if (value.type === 'sync') return isId(value.pageId) && isId(value.pageToken) && typeof value.label === 'string' && value.label.trim().length > 0 && value.label.length <= MAX_PAGE_LABEL_LENGTH && Array.isArray(value.tools) && value.tools.every(isTool)
  if (!isId(value.id)) return false
  if (value.type === 'result') return Object.hasOwn(value, 'value')
  return value.type === 'error' && typeof value.message === 'string'
}

export function fromAdapter(value: unknown): value is FromAdapter {
  if (!isObject(value)) return false
  if (value.type === 'synced') {
    if (!isId(value.pageToken)) return false
    // Older adapters acknowledge the entire snapshot without individual IDs.
    if (value.acceptedIds === undefined && value.rejected === undefined) return true
    return Array.isArray(value.acceptedIds) && value.acceptedIds.every(isId) &&
      Array.isArray(value.rejected) && value.rejected.every(item =>
        isObject(item) && isId(item.id) && typeof item.reason === 'string')
  }
  if (!isId(value.id)) return false
  if (value.type === 'cancel') return true
  return value.type === 'call' && isId(value.toolId) && isObject(value.arguments)
}
