import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { WebSocket } from 'ws'
import { startAdapter } from '@appmcp/adapter'

const origin = 'http://localhost:5178'
const read = { id: 'one', name: 'get_current_model', description: 'Read the model', inputSchema: { type: 'object' } }
const select = {
  id: 'two', name: 'model.select', description: 'Select a model',
  inputSchema: {
    type: 'object', properties: { id: { type: 'integer', minimum: 1 } },
    required: ['id'], additionalProperties: false,
  },
}

function next(emitter, name) {
  return once(emitter, name, { signal: AbortSignal.timeout(5000) }).then(([value]) => value)
}

async function page(t, port, options = {}) {
  const pageId = options.pageId ?? randomUUID()
  const label = options.label ?? pageId
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/appmcp/ws', { origin, ...options })
  t.after(() => socket.terminate())
  await next(socket, 'open')
  const send = (message) => socket.send(JSON.stringify(message))
  const receive = async () => JSON.parse(await next(socket, 'message'))
  let pageToken = options.pageToken ?? randomUUID()
  async function sync(...tools) {
    const response = receive()
    send({ type: 'sync', pageId, pageToken, label, tools })
    const synced = await response
    assert.equal(synced.type, 'synced')
    assert.equal(typeof synced.pageToken, 'string')
    pageToken = synced.pageToken
    return synced
  }
  const publicName = (name) => {
    const readable = pageId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'page'
    const digest = createHash('sha256').update(pageId).digest('hex').slice(0, 16)
    return `p_${readable}_${digest}__${name}`
  }
  return { socket, send, receive, sync, pageId, label, pageToken: () => pageToken, publicName }
}

async function setup(t, options = {}) {
  const adapter = await startAdapter({ port: 0, ...options })
  t.after(adapter.close)
  return adapter
}

async function connect(t, transport, modern = true) {
  const changes = new EventEmitter()
  const client = new Client({ name: 'appmcp-test', version: '1' }, {
    versionNegotiation: { mode: modern ? { pin: '2026-07-28' } : 'legacy' },
    listChanged: { tools: { onChanged(error, tools) { changes.emit(error ? 'error' : 'tools', error ?? tools) } } },
  })
  await client.connect(transport)
  t.after(() => client.close())
  assert.equal(client.getServerCapabilities().tools.listChanged, true)
  assert.equal(client.getNegotiatedProtocolVersion(), modern ? '2026-07-28' : '2025-11-25')
  return { client, changed: () => next(changes, 'tools') }
}

function http(port, token) {
  return new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), {
    requestInit: token ? { headers: { Authorization: 'Bearer ' + token } } : {},
  })
}

for (const modern of [true, false]) {
  const revision = modern ? '2026-07-28' : '2025-11-25'
  test('HTTP ' + revision + ' announces add, remove, reconnect and disconnect', async (t) => {
    const { port } = await setup(t)
    const { client, changed } = await connect(t, http(port), modern)
    assert.deepEqual((await client.listTools()).tools, [])
    const tab = await page(t, port)
    const added = changed()
    await tab.sync(read, select)
    const tools = await added
    assert.equal(tools.length, 2)
    assert.equal(tools[0].name, tab.publicName(read.name))
    assert.match(tools[1].name, /__model_select_[0-9a-f]{8}$/)
    assert.deepEqual(tools[1].inputSchema, select.inputSchema)
    assert.equal('id' in tools[0], false)
    const removed = changed()
    await tab.sync(read)
    assert.deepEqual((await removed).map((tool) => tool.name), [tab.publicName(read.name)])
    const offline = changed()
    tab.socket.close()
    assert.deepEqual(await offline, [])
    const reconnected = changed()
    const replacement = await page(t, port)
    await replacement.sync(read)
    assert.equal((await reconnected)[0].name, replacement.publicName(read.name))
  })

  test('stdio ' + revision + ' publishes dynamic tools and executes over the same gateway', async (t) => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['packages/mcp-adapter/dist/cli.mjs', '--stdio', '--port', '0'],
      stderr: 'pipe',
    })
    const ready = next(transport.stderr, 'data')
    const { client, changed } = await connect(t, transport, modern)
    const port = Number(String(await ready).match(/127\.0\.0\.1:(\d+)/)?.[1])
    assert.ok(port > 0)
    const tab = await page(t, port)
    const added = changed()
    await tab.sync(read)
    assert.equal((await added)[0].name, tab.publicName(read.name))
    const result = client.callTool({ name: tab.publicName(read.name), arguments: {} })
    const request = await tab.receive()
    assert.equal(request.toolId, read.id)
    tab.send({ type: 'result', id: request.id, value: { current: 'A' } })
    assert.deepEqual((await result).structuredContent, { current: 'A' })
    await client.close()
    assert.equal(tab.socket.readyState, WebSocket.CLOSED)
  })
}

test('tools/call validates schemas and correlates out-of-order responses', async (t) => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  await tab.sync(read, select)
  const { client } = await connect(t, http(port))
  await assert.rejects(client.callTool({ name: 'absent' }), /Unknown frontend tool/)
  const selectName = (await client.listTools()).tools.find(tool => tool.description.endsWith(select.description)).name
  const invalid = await client.callTool({ name: selectName, arguments: { id: 0 } })
  assert.ok(invalid.isError)
  assert.match(invalid.content[0].text, /Invalid arguments/)
  const one = client.callTool({ name: tab.publicName(read.name) })
  const req1 = await tab.receive()
  const two = client.callTool({ name: selectName, arguments: { id: 5 } })
  const req2 = await tab.receive()
  assert.equal(req1.toolId, read.id)
  assert.equal(req2.toolId, select.id)
  assert.deepEqual(req2.arguments, { id: 5 })
  assert.notEqual(req1.id, req2.id)
  tab.send({ type: 'error', id: req2.id, message: 'model unavailable' })
  tab.send({ type: 'result', id: req1.id, value: { model: 'A' } })
  const [result, error] = await Promise.all([one, two])
  assert.deepEqual(result.structuredContent, { model: 'A' })
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  assert.equal(error.isError, true)
  assert.equal(error.content[0].text, 'model unavailable')
})

test('rejects incompatible schemas individually and recovers on the same socket', async (t) => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  const good = { ...read, inputSchema: { type: 'object', $id: 'https://example.org/read' } }
  await tab.sync(good, select)
  const { client } = await connect(t, http(port))
  const selectName = (await client.listTools()).tools.find(tool => tool.description.endsWith(select.description)).name
  const inFlight = client.callTool({ name: selectName, arguments: { id: 5 } })
  const request = await tab.receive()
  const invalid = [
    { type: 'string' },
    { type: 'object', $ref: '#/$defs/missing' },
    { type: 'object', $id: good.inputSchema.$id },
    { type: 'object', $async: true },
  ].map((inputSchema, index) => ({ ...read, id: 'bad-' + index, name: 'bad_' + index, inputSchema }))
  const ack = await tab.sync(...invalid.slice(0, 2), good, ...invalid.slice(2))
  assert.deepEqual(ack.acceptedIds, [good.id])
  assert.deepEqual(ack.rejected.map(item => item.id), invalid.map(tool => tool.id))
  assert.ok(ack.rejected.every(item => item.reason.length > 0))
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), [tab.publicName(read.name)])
  tab.send({ type: 'result', id: request.id, value: { done: true } })
  assert.equal((await inFlight).structuredContent.done, true)

  const empty = await tab.sync(invalid[0])
  assert.deepEqual(empty.acceptedIds, [])
  assert.deepEqual((await client.listTools()).tools, [])
  const corrected = { ...invalid[0], inputSchema: { type: 'object' } }
  const restored = await tab.sync(good, corrected)
  assert.deepEqual(restored.rejected, [])
  const call = client.callTool({ name: tab.publicName(corrected.name) })
  const current = await tab.receive()
  assert.equal(current.toolId, corrected.id)
  tab.send({ type: 'result', id: current.id, value: 'restored' })
  assert.equal((await call).content[0].text, 'restored')
})

test('keeps dotted and literal tool names distinct across Claude Code normalization and resync', async (t) => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  const { client } = await connect(t, http(port))
  const dotted = { ...read, name: 'audit.name', description: 'Dotted tool' }
  const literal = { ...select, name: 'audit_name', description: 'Literal tool' }
  const long = { ...read, id: 'long', name: 'audit.' + 'x'.repeat(122) }
  await tab.sync(dotted, literal, long)
  const listNames = async () => (await client.listTools()).tools.map(tool => tool.name).sort()
  const names = await listNames()
  assert.equal(names.length, 3)
  assert.ok(names.every(name => /^[a-zA-Z0-9_-]+$/.test(name) && ('mcp__appmcp__' + name).length <= 128))
  assert.equal(new Set(names).size, 3)
  assert.ok(names.includes(tab.publicName(literal.name)))
  const alias = (await client.listTools()).tools.find(tool => tool.description.endsWith('Dotted tool')).name
  await tab.sync(literal)
  await tab.sync(long, literal, dotted)
  assert.deepEqual(await listNames(), names)
  for (const [name, tool] of [[alias, dotted], [tab.publicName(literal.name), literal]]) {
    const call = client.callTool({ name, arguments: { id: 5 } })
    const request = await tab.receive()
    assert.equal(request.toolId, tool.id)
    tab.send({ type: 'result', id: request.id, value: tool.name })
    assert.equal((await call).content[0].text, tool.name)
  }
})

test('routes identical tool names to the selected browser page', async (t) => {
  const { port } = await setup(t)
  const first = await page(t, port, { pageId: '11111111-1111-4111-8111-111111111111', label: '设计工作台' })
  const second = await page(t, port, { pageId: '22222222-2222-4222-8222-222222222222', label: '资产工作台' })
  await first.sync(read)
  const { client, changed } = await connect(t, http(port))
  const added = changed()
  await second.sync(read)
  await added
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(({ name }) => name).sort(), [first.publicName(read.name), second.publicName(read.name)].sort())
  assert.equal(tools.find(({ name }) => name === first.publicName(read.name)).description, '[设计工作台] Read the model')
  assert.equal(tools.find(({ name }) => name === second.publicName(read.name)).description, '[资产工作台] Read the model')

  const firstCall = client.callTool({ name: first.publicName(read.name), arguments: {} })
  const firstRequest = await first.receive()
  const secondCall = client.callTool({ name: second.publicName(read.name), arguments: {} })
  const secondRequest = await second.receive()
  assert.equal(firstRequest.toolId, read.id)
  assert.equal(secondRequest.toolId, read.id)
  first.send({ type: 'result', id: firstRequest.id, value: { page: 'first' } })
  second.send({ type: 'result', id: secondRequest.id, value: { page: 'second' } })
  assert.deepEqual((await firstCall).structuredContent, { page: 'first' })
  assert.deepEqual((await secondCall).structuredContent, { page: 'second' })

  const removed = changed()
  first.socket.close()
  const remaining = await removed
  assert.deepEqual(remaining.map(({ name }) => name), [second.publicName(read.name)])
  assert.equal((await client.listTools()).tools[0].name, second.publicName(read.name))
})

test('rejects a page-id takeover with the wrong reconnect token', async (t) => {
  const { port } = await setup(t)
  const original = await page(t, port, { pageId: '33333333-3333-4333-8333-333333333333', label: '原页面' })
  await original.sync(read)
  const attacker = await page(t, port, { pageId: original.pageId, label: '冒充页面' })
  attacker.send({ type: 'sync', pageId: attacker.pageId, pageToken: attacker.pageToken(), label: attacker.label, tools: [read] })
  assert.equal(await next(attacker.socket, 'close'), 1008)
  assert.equal((await (await connect(t, http(port))).client.listTools()).tools[0].name, original.publicName(read.name))
})

test('accepts a replacement that reuses the client-generated page token', async (t) => {
  const { port } = await setup(t)
  const first = await page(t, port, {
    pageId: '44444444-4444-4444-8444-444444444444',
    pageToken: 'client-generated-token',
  })
  first.send({ type: 'sync', pageId: first.pageId, pageToken: first.pageToken(), label: first.label, tools: [read] })
  const firstSynced = await first.receive()
  assert.equal(firstSynced.pageToken, 'client-generated-token')
  const attacker = await page(t, port, { pageId: first.pageId, pageToken: 'wrong-token' })
  attacker.send({ type: 'sync', pageId: first.pageId, pageToken: attacker.pageToken(), label: attacker.label, tools: [read] })
  assert.equal(await next(attacker.socket, 'close'), 1008)
  const firstClosed = next(first.socket, 'close')

  const replacement = await page(t, port, {
    pageId: first.pageId,
    pageToken: 'client-generated-token',
  })
  await replacement.sync(read)
  assert.equal(await firstClosed, 4001)
  const { client } = await connect(t, http(port))
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name), [replacement.publicName(read.name)])
})

test('reserves the Claude Code server prefix when shortening long tool names', async (t) => {
  const { port } = await setup(t)
  const tab = await page(t, port, { pageId: '66666666-6666-4666-8666-666666666666', label: '长名称页面' })
  const available = 128 - 'mcp__appmcp__'.length - tab.publicName('').length
  const literal = { ...read, name: 'tool_'.padEnd(available, 'x') }
  const over = { ...read, id: 'over', name: literal.name + 'a' }
  const longest = { ...read, id: 'longest', name: literal.name.padEnd(128, 'b') }
  await tab.sync(literal, over, longest)
  const { client } = await connect(t, http(port))
  const names = (await client.listTools()).tools.map(tool => tool.name)
  assert.equal(new Set(names).size, 3)
  assert.ok(names.includes(tab.publicName(literal.name)))
  assert.ok(names.every(name => ('mcp__appmcp__' + name).length <= 128))
  assert.equal(names.filter(name => /_[0-9a-f]{8}$/.test(name)).length, 2)
})

test('only a valid snapshot can replace the page, pending calls never migrate', async (t) => {
  const { port } = await setup(t)
  const old = await page(t, port)
  await old.sync(read)
  const { client } = await connect(t, http(port))
  const bad = await page(t, port)
  bad.send({ type: 'sync', tools: [read, read] })
  assert.equal(await next(bad.socket, 'close'), 1008)
  const inFlight = client.callTool({ name: old.publicName(read.name) })
  const request = await old.receive()
  const replacement = await page(t, port, { pageId: old.pageId, label: old.label, pageToken: old.pageToken() })
  replacement.send({ type: 'result', id: request.id, value: 'foreign' })
  const close = next(old.socket, 'close')
  await replacement.sync({ ...read, id: 'new-document' })
  assert.equal(await close, 4001)
  assert.equal((await inFlight).isError, true)
  const result = client.callTool({ name: replacement.publicName(read.name) })
  const dispatched = await replacement.receive()
  assert.equal(dispatched.toolId, 'new-document')
  replacement.send({ type: 'result', id: dispatched.id, value: 'hello' })
  assert.equal((await result).content[0].text, 'hello')
})

test('deadline cancels the browser call, ignores late replies and survives heartbeats', async (t) => {
  const { port } = await setup(t, { callTimeoutMs: 140, heartbeatMs: 100 })
  const tab = await page(t, port)
  await tab.sync(read)
  const { client } = await connect(t, http(port))
  const result = client.callTool({ name: tab.publicName(read.name) })
  const request = await tab.receive()
  assert.deepEqual(await tab.receive(), { type: 'cancel', id: request.id })
  assert.match((await result).content[0].text, /timed out/)
  tab.send({ type: 'result', id: request.id, value: 1 })
  await wait(250)
  assert.equal(tab.socket.readyState, WebSocket.OPEN)
  const silent = await page(t, port, { pageId: tab.pageId, label: tab.label, pageToken: tab.pageToken(), autoPong: false })
  await silent.sync(read)
  assert.equal(await next(silent.socket, 'close'), 1006)
  assert.deepEqual((await client.listTools()).tools, [])
})

test('gateway rejects untrusted origins, uses browser session callback and separate HTTP bearer', async (t) => {
  const { port } = await setup(t, { token: 'test-only', authorizeBrowser: (req) => req.headers.cookie === 'test=ok' })
  for (const [source, expected] of [['https://untrusted.example', 403], [origin, 401]]) {
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/appmcp/ws', { origin: source })
    assert.match((await next(socket, 'error')).message, new RegExp(String(expected)))
  }
  const missingOrigin = new WebSocket('ws://127.0.0.1:' + port + '/appmcp/ws')
  assert.match((await next(missingOrigin, 'error')).message, /403/)
  const tab = await page(t, port, { headers: { cookie: 'test=ok' } })
  await tab.sync(read)
  const url = 'http://127.0.0.1:' + port + '/mcp'
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await fetch(url, { headers: { origin: 'https://other.example' } })).status, 403)
  const { client } = await connect(t, http(port, 'test-only'))
  assert.equal((await client.listTools()).tools[0].name, tab.publicName(read.name))
})

test('non-loopback binding requires browser authorization and HTTP bearer access', async () => {
  await assert.rejects(startAdapter({ host: '0.0.0.0', port: 0 }), /authorizeBrowser/)
  await assert.rejects(
    startAdapter({ host: '0.0.0.0', port: 0, authorizeBrowser: () => true }),
    /APPMCP_TOKEN/,
  )
})

for (const modern of [true, false]) {
  test('isolates tools, calls, sessions and revocation by identity (' + (modern ? 'modern' : 'legacy') + ')', async t => {
    const session = new AbortController()
    const { port } = await setup(t, {
      async authenticate(req, channel) {
        const key = channel === 'browser' ? req.headers.cookie : req.headers.authorization
        if (key === 'session=a' || key === 'Bearer alice') return { subject: 'alice', signal: session.signal }
        if (key === 'session=b' || key === 'Bearer bob') return { subject: 'bob' }
        return null
      },
    })
    const url = 'http://127.0.0.1:' + port + '/mcp'
    assert.equal((await fetch(url)).status, 401)
    const denied = new WebSocket('ws://127.0.0.1:' + port + '/appmcp/ws', { origin })
    assert.match((await next(denied, 'error')).message, /401/)
    const a = await page(t, port, { headers: { cookie: 'session=a' } })
    const b = await page(t, port, { headers: { cookie: 'session=b' } })
    await a.sync(read)
    await b.sync(read)
    const transport = http(port, 'alice')
    const alice = await connect(t, transport, modern)
    const bob = await connect(t, http(port, 'bob'), modern)
    const names = async ({ client }) => (await client.listTools()).tools.map(tool => tool.name)
    assert.deepEqual(await names(alice), [a.publicName(read.name)])
    assert.deepEqual(await names(bob), [b.publicName(read.name)])
    await assert.rejects(bob.client.callTool({ name: a.publicName(read.name) }), /Unknown frontend tool/)
    if (!modern) {
      assert.ok(transport.sessionId)
      const headers = { Authorization: 'Bearer bob', 'Mcp-Session-Id': transport.sessionId }
      assert.equal((await fetch(url, { headers })).status, 404)
    }
    const closed = next(a.socket, 'close')
    session.abort()
    await closed
    assert.equal((await fetch(url, { headers: { Authorization: 'Bearer alice' } })).status, 401)
    assert.deepEqual(await names(bob), [b.publicName(read.name)])
    const call = bob.client.callTool({ name: b.publicName(read.name) })
    b.send({ type: 'result', id: (await b.receive()).id, value: 'bob' })
    assert.equal((await call).content[0].text, 'bob')
  })
}

test('rejects invalid security settings before listening', async () => {
  await assert.rejects(startAdapter({ token: ' ' }), /APPMCP_TOKEN/)
  await assert.rejects(startAdapter({ transport: 'stdio', authenticate: () => null }), /requires HTTP/)
  await assert.rejects(startAdapter({ host: '0.0.0.0', authenticate: () => null }), /allowedOrigins/)
  await assert.rejects(startAdapter({
    host: '0.0.0.0', allowedOrigins: [origin], authorizeBrowser: () => true, allowUnauthenticatedLan: true,
  }), /APPMCP_TOKEN/)
})

test('treats failed, blank and pre-aborted identities as unauthorized', async t => {
  let identity = () => null
  const { port } = await setup(t, { authenticate: (req, channel) => identity(req, channel) })
  const url = 'http://127.0.0.1:' + port + '/mcp'
  const results = [
    () => null,
    () => ({ subject: '   ' }),
    () => ({ subject: 'alice', signal: AbortSignal.abort() }),
    () => { throw new Error('Authentication service unavailable') },
  ]
  for (const result of results) {
    identity = result
    assert.equal((await fetch(url)).status, 401)
  }
})

test('closes a browser connection that sends a descriptor with a blank description', async t => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  const closed = next(tab.socket, 'close')
  tab.send({
    type: 'sync', pageId: tab.pageId, pageToken: tab.pageToken(), label: tab.label,
    tools: [{ ...read, description: '   ' }],
  })
  assert.equal(await closed, 1008)
})

test('advertises outputSchema and validates against the schema active when the call started', async t => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  const outputSchema = { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] }
  const invalid = { ...select, outputSchema: { type: 'object', $ref: '#/missing' } }
  const synced = await tab.sync({ ...read, outputSchema }, invalid)
  assert.deepEqual(synced.acceptedIds, [read.id])
  assert.equal(synced.rejected[0].id, invalid.id)
  const { client } = await connect(t, http(port))
  const [tool] = (await client.listTools()).tools
  assert.deepEqual(tool.outputSchema, outputSchema)
  const valid = client.callTool({ name: tool.name })
  tab.send({ type: 'result', id: (await tab.receive()).id, value: { n: 1 } })
  assert.deepEqual((await valid).structuredContent, { n: 1 })
  const bad = client.callTool({ name: tool.name })
  const request = await tab.receive()
  await tab.sync(read)
  tab.send({ type: 'result', id: request.id, value: { n: 'redact-me' } })
  const error = await bad
  assert.equal(error.isError, true)
  assert.match(error.content[0].text, /outputSchema/)
  assert.doesNotMatch(error.content[0].text, /redact-me/)
})

test('bounds the number of tools in each snapshot and allows resync', async t => {
  const { port } = await setup(t)
  const tab = await page(t, port)
  const tools = Array.from({ length: 129 }, (_, index) => ({ ...read, id: String(index), name: 'tool_' + index }))
  const ack = await tab.sync(...tools)
  assert.equal(ack.acceptedIds.length, 128)
  assert.equal(ack.rejected[0].id, '128')
  assert.match(ack.rejected[0].reason, /limit/)
  assert.deepEqual((await tab.sync(read)).acceptedIds, [read.id])
})
