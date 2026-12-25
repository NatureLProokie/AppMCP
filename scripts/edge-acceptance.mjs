import assert from 'node:assert/strict'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import WebSocket from 'ws'

const cdpUrl = process.env.EDGE_CDP_URL ?? 'http://127.0.0.1:9333'
const adapterUrl = new URL(process.env.APPMCP_URL ?? 'http://127.0.0.1:' + (process.env.APPMCP_PORT ?? '8789') + '/mcp')
const demoUrl = new URL(process.env.APPMCP_DEMO_URL ?? 'http://127.0.0.1:5178/')
const token = process.env.APPMCP_TOKEN
const targets = await (await fetch(cdpUrl + '/json')).json()
assert.ok(Array.isArray(targets), 'Edge DevTools endpoint did not return page targets')
const runId = Date.now().toString(36)
const designLabel = 'Edge设计工作台-' + runId
const acceptanceLabel = 'Edge验收工作台-' + runId
async function openPage(label) {
  const pageUrl = new URL(demoUrl)
  pageUrl.searchParams.set('label', label)
  return (await fetch(cdpUrl + '/json/new?' + encodeURIComponent(pageUrl.href), { method: 'PUT' })).json()
}
const firstTarget = await openPage(designLabel)
const secondTarget = await openPage(acceptanceLabel)

async function connectPage(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  let next = 0
  const pending = new Map()
  socket.on('message', (raw) => {
    const message = JSON.parse(raw)
    const resolve = pending.get(message.id)
    if (resolve) { pending.delete(message.id); resolve(message) }
  })
  const evaluate = (expression) => new Promise((resolve) => {
    const id = ++next
    pending.set(id, resolve)
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  })
  let status
  for (let attempt = 0; attempt < 50; attempt++) {
    status = await evaluate('document.querySelector("[role=status]")?.textContent')
    if (status.result.result.value?.includes('已同步 2 个工具')) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.match(status.result.result.value, /已同步 2 个工具/)
  return { socket, status: status.result.result.value }
}

const first = await connectPage(firstTarget)
const second = await connectPage(secondTarget)
const client = new Client({ name: 'edge-acceptance', version: '1' }, { versionNegotiation: { mode: 'auto' } })
await client.connect(new StreamableHTTPClientTransport(adapterUrl, {
  requestInit: token ? { headers: { Authorization: 'Bearer ' + token } } : {},
}))
try {
  const findTool = (tools, label, suffix) => {
    const matches = tools.filter((item) => item.description.includes(label) && item.name.endsWith(suffix))
    assert.equal(matches.length, 1, label + ' tool ' + suffix)
    return matches[0].name
  }
  const initial = (await client.listTools()).tools
  const select = findTool(initial, designLabel, '__select_model')
  const firstGet = findTool(initial, designLabel, '__get_current_model')
  const secondGet = findTool(initial, acceptanceLabel, '__get_current_model')
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result))
    return result.structuredContent
  }
  const changed = await call(select, { id: 'crystal', wireframe: true })
  const firstModel = await call(firstGet)
  const secondModel = await call(secondGet)
  assert.equal(firstModel.model.id, 'crystal')
  assert.equal(secondModel.model.id, 'trefoil')
  assert.equal(firstModel.pageId, changed.pageId)
  assert.notEqual(firstModel.pageId, secondModel.pageId)
  assert.equal(firstModel.callNumber, 2)
  assert.equal(secondModel.callNumber, 1)
  const updated = (await client.listTools()).tools
  assert.equal(updated.filter((item) => item.description.includes(designLabel)).length, 3)
  assert.equal(updated.filter((item) => item.description.includes(acceptanceLabel)).length, 2)
  console.log(JSON.stringify({ edgePages: [first.status, second.status], pageIds: [firstModel.pageId, secondModel.pageId], models: [firstModel.model, secondModel.model], toolCounts: [3, 2] }))
} finally {
  await client.close()
  first.socket.close()
  second.socket.close()
  await Promise.all([firstTarget, secondTarget].map((target) => fetch(cdpUrl + '/json/close/' + target.id)))
}
