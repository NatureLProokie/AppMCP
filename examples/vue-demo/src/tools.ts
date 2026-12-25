import type { WebMCP } from '@appmcp/client'
import { watch } from 'vue'
import { current, errorMessage, models, record, registered, snapshot, stats, wireframe } from './state'

const emptyInput = { type: 'object', properties: {}, additionalProperties: false } as const

export async function registerTools(context: WebMCP.ModelContext, signal: AbortSignal) {
  await context.registerTool({
    name: 'get_current_model',
    description: '读取当前选中的三维模型与显示模式',
    inputSchema: emptyInput,
    annotations: { readOnlyHint: true },
    execute: () => record('get_current_model', snapshot()),
  }, { signal })

  await context.registerTool({
    name: 'select_model',
    description: '切换当前模型，可同时切换线框模式',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', enum: models.map(({ id }) => id) },
        wireframe: { type: 'boolean', description: '开启线框后可查询网格数据' },
      },
      required: ['id'], additionalProperties: false,
    },
    execute: (args) => {
      const model = models.find(({ id }) => id === args.id)
      if (!model || (args.wireframe !== undefined && typeof args.wireframe !== 'boolean')) {
        throw new TypeError('Invalid model selection')
      }
      current.value = model
      if (args.wireframe !== undefined) wireframe.value = args.wireframe
      return record('select_model', snapshot())
    },
  }, { signal })

  // A component's tool only lives while that view is active.
  const stop = watch(wireframe, (enabled, _, onCleanup) => {
    if (!enabled) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    void context.registerTool({
      name: 'model.get_mesh',
      description: '读取当前几何体的顶点数与三角面数',
      inputSchema: emptyInput,
      annotations: { readOnlyHint: true },
      execute: () => record('model.get_mesh', { id: current.value.id, ...stats.value }),
    }, { signal: controller.signal }).catch((error) => {
      if (!controller.signal.aborted) errorMessage.value = String(error)
    })
  }, { immediate: true })
  signal.addEventListener('abort', stop, { once: true })

  // The UI displays local registrations independently of the adapter's acknowledged count.
  let revision = 0
  async function refresh() {
    const version = ++revision
    const tools = await context.getTools()
    if (!signal.aborted && revision === version) registered.value = tools
  }
  context.addEventListener('toolchange', refresh, { signal })
  await refresh()
}
