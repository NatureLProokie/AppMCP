import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectWebMCP } from '../packages/webmcp-client/dist/index.js'

class TestWebSocket extends EventTarget {
  static OPEN = 1
  static instances = []

  readyState = 0
  sent = []
  onopen
  onclose

  constructor(url) {
    super()
    this.url = url
    TestWebSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = TestWebSocket.OPEN
      this.onopen?.()
    })
  }

  send(raw) {
    this.sent.push(JSON.parse(raw))
  }

  receive(message) {
    const event = new Event('message')
    Object.defineProperty(event, 'data', { value: JSON.stringify(message) })
    this.dispatchEvent(event)
  }

  close(code = 1000, reason = '') {
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

function connectTestPage(t, options) {
  const originalWindow = globalThis.window
  const originalWebSocket = globalThis.WebSocket
  let bridge
  t.after(() => {
    bridge?.close()
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    globalThis.WebSocket = originalWebSocket
  })

  globalThis.window = {
    location: { origin: 'http://localhost', host: 'localhost', protocol: 'http:' },
    addEventListener() {},
    clearTimeout,
    setTimeout,
  }
  globalThis.WebSocket = TestWebSocket
  TestWebSocket.instances = []
  bridge = connectWebMCP(options)
  return TestWebSocket.instances.at(-1)
}

test('keeps only acknowledged handles and clears schema diagnostics on the next snapshot', async (t) => {
  const context = new EventTarget()
  const good = { name: 'good', description: 'valid', inputSchema: { type: 'object' } }
  const local = { name: 'local', description: 'wrong root', inputSchema: { type: 'string' } }
  const remote = { name: 'remote', description: 'bad reference', inputSchema: { type: 'object', $ref: '#/missing' } }
  const unnamed = { name: 'bad name', description: 'invalid name', inputSchema: { type: 'object' } }
  const undescribed = { name: 'undescribed', description: '  ', inputSchema: { type: 'object' } }
  context.getTools = async () => [local, good, remote, unnamed, undescribed]
  const executed = []
  context.executeTool = async tool => {
    executed.push(tool)
    return 'true'
  }
  const statuses = []
  const socket = connectTestPage(t, { context, label: 'schema', onStatus: status => statuses.push(status) })
  await new Promise(resolve => setImmediate(resolve))
  const first = socket.sent[0]
  assert.deepEqual(first.tools.map(tool => tool.name), ['good', 'remote'])
  const [accepted, rejected] = first.tools
  context.getTools = async () => [good]
  context.dispatchEvent(new Event('toolchange'))
  socket.receive({
    type: 'synced', pageToken: first.pageToken, acceptedIds: [accepted.id],
    rejected: [{ id: rejected.id, reason: 'Cannot compile inputSchema' }],
  })
  assert.equal(statuses.at(-1).toolCount, 1)
  assert.deepEqual(
    statuses.at(-1).rejectedTools.map(tool => tool.name).sort(),
    ['bad name', 'local', 'remote', 'undescribed'],
  )
  socket.receive({ type: 'call', id: '1', toolId: rejected.id, arguments: {} })
  socket.receive({ type: 'call', id: '2', toolId: accepted.id, arguments: {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(executed, [good])
  assert.equal(socket.sent.find(frame => frame.id === '1').type, 'error')
  const second = socket.sent.find(frame => frame.type === 'sync' && frame !== first)
  socket.receive({ type: 'synced', pageToken: second.pageToken, acceptedIds: [second.tools[0].id], rejected: [] })
  assert.equal(statuses.at(-1).state, 'connected')
  assert.deepEqual(statuses.at(-1).rejectedTools, [])
})

test('rejects an over-capacity call without disconnecting the page bridge', async (t) => {
  const context = new EventTarget()
  context.getTools = async () => []
  const socket = connectTestPage(t, { context, label: 'test page' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(socket.sent[0]?.type, 'sync')
  assert.equal(socket.sent[0]?.label, 'test page · ' + socket.sent[0]?.pageId.slice(0, 8))
  const secondBridge = connectWebMCP({ context, label: 'test page' })
  const secondSocket = TestWebSocket.instances.at(-1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.notEqual(secondSocket.sent[0]?.pageId, socket.sent[0]?.pageId)
  assert.notEqual(secondSocket.sent[0]?.label, socket.sent[0]?.label)
  assert.ok(secondSocket.sent[0]?.label.startsWith('test page · '))
  secondBridge.close()
  const thirdBridge = connectWebMCP({ context, label: '长标签🧭'.repeat(20) })
  const thirdSocket = TestWebSocket.instances.at(-1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(thirdSocket.sent[0]?.label.length <= 80)
  assert.ok(thirdSocket.sent[0]?.label.endsWith(' · ' + thirdSocket.sent[0]?.pageId.slice(0, 8)))
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(thirdSocket.sent[0]?.label))
  thirdBridge.close()

  socket.receive({ type: 'synced', pageToken: 'test-token' })
  for (let index = 0; index < 2048; index++) {
    socket.receive({ type: 'call', id: 'call-' + index, toolId: 'missing', arguments: {} })
  }
  socket.receive({ type: 'call', id: 'call-overflow', toolId: 'missing', arguments: {} })

  assert.equal(socket.readyState, TestWebSocket.OPEN)
  assert.ok(socket.sent.some((message) => message.type === 'error' && message.id === 'call-overflow'))
})

test('keeps the page identity and token when reconnecting', async (t) => {
  const originalWindow = globalThis.window
  const originalWebSocket = globalThis.WebSocket
  let bridge
  t.after(() => {
    bridge?.close()
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
    globalThis.WebSocket = originalWebSocket
  })

  const timers = new Map()
  let nextTimer = 0
  globalThis.window = {
    location: { origin: 'http://localhost', host: 'localhost', protocol: 'http:' },
    addEventListener() {},
    clearTimeout(id) { timers.delete(id) },
    setTimeout(callback) {
      const id = ++nextTimer
      timers.set(id, callback)
      return id
    },
  }
  globalThis.WebSocket = TestWebSocket
  TestWebSocket.instances = []

  const statuses = []
  const context = new EventTarget()
  context.getTools = async () => []
  bridge = connectWebMCP({ context, label: 'reconnect page', onStatus: (status) => statuses.push(status) })
  const firstSocket = TestWebSocket.instances.at(-1)
  await new Promise((resolve) => setImmediate(resolve))
  const firstSync = firstSocket.sent[0]
  assert.equal(firstSync?.type, 'sync')
  assert.equal(typeof firstSync?.pageToken, 'string')
  firstSocket.close(1006, 'Network lost')

  assert.equal(timers.size, 1)
  const retry = [...timers.values()][0]
  timers.clear()
  retry()
  const secondSocket = TestWebSocket.instances.at(-1)
  await new Promise((resolve) => setImmediate(resolve))
  const secondSync = secondSocket.sent[0]
  assert.notEqual(secondSocket, firstSocket)
  assert.equal(secondSync?.type, 'sync')
  assert.equal(secondSync?.pageId, firstSync?.pageId)
  assert.equal(secondSync?.pageToken, firstSync?.pageToken)
  secondSocket.receive({ type: 'synced', pageToken: secondSync.pageToken })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(statuses.at(-1)?.state, 'connected')
  assert.equal(secondSocket.sent.at(-1)?.type, 'sync')
})
