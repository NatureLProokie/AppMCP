import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ensureWebMCP } from '../packages/webmcp-client/dist/index.js'

function fallback(t) {
  const originalDocument = globalThis.document
  const originalWindow = globalThis.window
  const hadSecureContext = Object.hasOwn(globalThis, 'isSecureContext')
  const originalSecureContext = globalThis.isSecureContext
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    if (hadSecureContext) globalThis.isSecureContext = originalSecureContext
    else delete globalThis.isSecureContext
  })

  globalThis.document = {}
  globalThis.window = { location: { origin: 'http://demo.example:5178' } }
  globalThis.isSecureContext = false

  return ensureWebMCP()
}

test('insecure context fallback registers, executes and unregisters tools', async (t) => {
  const context = fallback(t)
  assert.equal(document.modelContext, context)
  let changes = 0
  context.addEventListener('toolchange', () => changes++)
  await context.registerTool({
    name: 'read_state',
    description: 'Read current state',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => ({ ok: true }),
  })
  assert.equal(changes, 1)

  const [tool] = await context.getTools()
  assert.equal(tool.name, 'read_state')
  assert.equal(tool.source, globalThis.window)
  assert.deepEqual(JSON.parse(await context.executeTool(tool, {})), { ok: true })

  const controller = new AbortController()
  await context.registerTool({
    name: 'dynamic',
    description: 'Temporary tool',
    inputSchema: { type: 'object', properties: {} },
    execute: () => 'value',
  }, { signal: controller.signal })
  assert.equal((await context.getTools()).length, 2)
  controller.abort()
  assert.equal((await context.getTools()).length, 1)
  assert.equal(changes, 3)
  await assert.rejects(context.executeTool(tool, {}, { signal: AbortSignal.abort() }), /aborted/i)
  await assert.rejects(context.registerTool({
    name: 'read_state',
    description: 'Duplicate',
    execute: () => null,
  }), /already registered/i)
})

test('fallback rejects unserializable results promptly and still handles later calls', { timeout: 2000 }, async t => {
  const context = fallback(t)
  const cycle = {}
  cycle.self = cycle
  const values = [1n, cycle, undefined, 'ok']
  await context.registerTool({ name: 'read', description: 'read', execute: () => values.shift() })
  const [tool] = await context.getTools()
  for (let i = 0; i < 3; i++) {
    await assert.rejects(context.executeTool(tool), { name: 'OperationError' })
  }
  assert.equal(JSON.parse(await context.executeTool(tool)), 'ok')
})

test('fallback propagates cancellation to an executing tool and ignores late results', async t => {
  const context = fallback(t)
  const started = Promise.withResolvers()
  const late = Promise.withResolvers()
  await context.registerTool({
    name: 'wait', description: 'wait',
    execute(_, { signal }) {
      started.resolve(signal)
      return late.promise
    },
  })
  const [tool] = await context.getTools()
  const controller = new AbortController()
  const result = context.executeTool(tool, {}, { signal: controller.signal })
  const signal = await started.promise
  controller.abort()
  assert.ok(signal.aborted)
  await assert.rejects(result, { name: 'AbortError' })
  late.resolve(1n)
})
