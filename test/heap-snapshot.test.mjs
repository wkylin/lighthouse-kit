import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CDPSessionEvent } from 'puppeteer-core'
import { captureFullHeapSnapshot, summarizeHeapSnapshot } from '../src/profiling/heap.mjs'

function snapshotFixture(records, { reordered = false, detachedness = true, rootIndex } = {}) {
  const nodeFields = reordered ? ['edge_count', 'id', 'name', 'self_size', 'type'] : ['type', 'name', 'id', 'self_size', 'edge_count']
  if (detachedness) nodeFields.push('detachedness')
  const edgeFields = reordered ? ['to_node', 'type', 'name_or_index'] : ['type', 'name_or_index', 'to_node']
  const nodeTypes = ['synthetic', 'object', 'array', 'string', 'native', 'hidden']
  const edgeTypes = ['property', 'internal', 'element', 'hidden', 'shortcut', 'weak']
  const strings = ['']
  const text = (value) => { let index = strings.indexOf(value); if (index < 0) { index = strings.length; strings.push(value) }; return index }
  const nodes = []
  const edges = []
  for (const [i, record] of records.entries()) {
    const values = { type: nodeTypes.indexOf(record.type), name: text(record.name ?? ''), id: record.id ?? i * 2 + 1,
      self_size: record.size ?? 0, edge_count: record.edges?.length ?? 0, detachedness: record.detachedness ?? 0 }
    nodes.push(...nodeFields.map((field) => values[field]))
    for (const edge of record.edges ?? []) {
      const values = { type: edgeTypes.indexOf(edge.type), name_or_index: ['element', 'hidden'].includes(edge.type) ? edge.name : text(edge.name), to_node: edge.to * nodeFields.length }
      edges.push(...edgeFields.map((field) => values[field]))
    }
  }
  return {
    snapshot: { meta: { node_fields: nodeFields, node_types: nodeFields.map((field) => field === 'type' ? nodeTypes : field === 'name' ? 'string' : 'number'),
      edge_fields: edgeFields, edge_types: edgeFields.map((field) => field === 'type' ? edgeTypes : field === 'name_or_index' ? 'string_or_number' : 'node') },
    node_count: records.length, edge_count: edges.length / edgeFields.length, ...(rootIndex == null ? {} : { root_index: rootIndex * nodeFields.length }) },
    nodes, edges, strings,
  }
}

function graphFixture(options) {
  return snapshotFixture([
    { type: 'synthetic', name: '(GC roots)', edges: [{ type: 'shortcut', name: 'global', to: 1 }, { type: 'weak', name: 'weak-only', to: 5 }, { type: 'property', name: 'weakMap', to: 6 }] },
    { type: 'object', name: 'Window', size: 10, edges: [{ type: 'property', name: 'cache', to: 2 }, { type: 'property', name: 'text', to: 3 }] },
    { type: 'object', name: 'Cache', size: 100, edges: [{ type: 'property', name: 'owner', to: 1 }, { type: 'property', name: 'leak', to: 4 }] },
    { type: 'string', name: 'PRIVATE STRING CONTENT', size: 200 },
    { type: 'native', name: '<div>', size: 104, detachedness: 2 },
    { type: 'object', name: 'WeakOnly', size: 500 },
    { type: 'object', name: 'WeakMap', size: 24, edges: [{ type: 'internal', name: 'table', to: 7 }] },
    { type: 'array', name: 'system / EphemeronHashTable', size: 32, edges: [{ type: 'internal', name: 'value', to: 8 }] },
    { type: 'object', name: 'WeakValue', size: 800 },
  ], options)
}

test('heap statistics decode dynamic fields and count shallow bytes without exposing string values', () => {
  for (const reordered of [false, true]) {
    const result = summarizeHeapSnapshot(graphFixture({ reordered }))
    assert.equal(result.nodeCount, 9)
    assert.equal(result.edgeCount, 9)
    assert.equal(result.totalSelfSize, 1770)
    assert.equal(result.detachedNodeCount, 1)
    assert.equal(result.typeStats.find((row) => row.type === 'object').count, 5)
    assert.equal(result.topConstructors.find((row) => row.name === 'Cache').selfSize, 100)
    assert.equal(result.largestObjects[0].name, 'WeakValue')
    assert.equal(result.largestObjects.find((row) => row.type === 'string').name, '(string)')
    assert.ok(!JSON.stringify(result).includes('PRIVATE STRING CONTENT'))
    assert.ok(!('retainedSize' in result.largestObjects[0]))
    assert.ok(Number.isFinite(Date.parse(result.capturedAt)))
  }
})

test('retaining paths handle cycles, preserve edge names and exclude weak and conditional WeakMap paths', () => {
  const result = summarizeHeapSnapshot(graphFixture())
  const detached = result.detachedNodes[0]
  assert.equal(detached.name, '<div>')
  assert.equal(detached.pathStatus, 'found')
  assert.deepEqual(detached.retainingPath.map((step) => step.id), [1, 3, 5, 9])
  assert.deepEqual(detached.retainingPath.map((step) => step.edgeName), [null, 'global', 'cache', 'leak'])
  for (const name of ['WeakOnly', 'WeakValue']) {
    const object = result.largestObjects.find((row) => row.name === name)
    assert.equal(object.pathStatus, 'unreachable')
    assert.deepEqual(object.retainingPath, [])
  }
  assert.equal(result.largestObjects.find((row) => row.name === 'WeakMap').pathStatus, 'found', 'a property named weakMap is still an ordinary strong edge to the container itself')
})

test('explicit root offsets are respected and numeric element edges stay numeric labels', () => {
  const fixture = snapshotFixture([
    { type: 'object', name: 'Unrelated', size: 1 },
    { type: 'synthetic', name: 'root', edges: [{ type: 'element', name: 12, to: 2 }] },
    { type: 'object', name: 'Object', size: 2 },
  ], { rootIndex: 1, reordered: true })
  const object = summarizeHeapSnapshot(fixture).largestObjects[0]
  assert.deepEqual(object.retainingPath.map((step) => step.name), ['root', 'Object'])
  assert.equal(object.retainingPath[1].edgeName, '12')
  assert.equal(object.retainingPath[1].edgeType, 'element')
})

test('old snapshots can identify explicitly named detached nodes without confusing string payloads', () => {
  const fixture = snapshotFixture([
    { type: 'synthetic', name: 'root' },
    { type: 'native', name: 'Detached HTMLDivElement', size: 12 },
    { type: 'string', name: 'Detached HTMLDivElement', size: 30 },
  ], { detachedness: false })
  const result = summarizeHeapSnapshot(fixture)
  assert.equal(result.detachedNodeCount, 1)
  assert.equal(result.detachedNodes[0].type, 'native')
})

test('summary limits rank arrays and refuses to present incomplete paths as root retaining paths', () => {
  const records = Array.from({ length: 50 }, (_, i) => ({ type: i ? 'object' : 'synthetic', name: i ? `Object${i}` : 'root',
    size: i, detachedness: i ? 2 : 0, edges: i < 49 ? [{ type: 'property', name: 'child', to: i + 1 }] : [] }))
  const result = summarizeHeapSnapshot(snapshotFixture(records))
  assert.equal(result.detachedNodeCount, 49)
  assert.equal(result.largestObjects.length, 20)
  assert.equal(result.detachedNodes.length, 20)
  assert.equal(result.topConstructors.length, 20)
  assert.equal(result.largestObjects[0].pathStatus, 'depth-limit')
  assert.deepEqual(result.largestObjects[0].retainingPath, [])
  assert.ok(result.largestObjects.every((row) => row.retainingPath.length <= 30))
})

test('an empty heap graph is valid but inconsistent and malformed schemas are rejected', () => {
  const empty = summarizeHeapSnapshot(snapshotFixture([]))
  assert.equal(empty.nodeCount, 0)
  assert.equal(empty.edgeCount, 0)
  assert.equal(empty.totalSelfSize, 0)
  assert.deepEqual(empty.largestObjects, [])
  for (const modify of [
    (s) => { delete s.snapshot.meta },
    (s) => { s.nodes.pop() },
    (s) => { s.snapshot.node_count++ },
    (s) => { s.edges[2] = 1 },
    (s) => { s.edges[2] = 999999 },
    (s) => { s.nodes[4] = 999999 },
    (s) => { s.nodes[1] = -1 },
    (s) => { s.snapshot.root_index = 1 },
  ]) {
    const fixture = graphFixture()
    modify(fixture)
    assert.throws(() => summarizeHeapSnapshot(fixture), /Invalid heap snapshot/)
  }
})

async function destination(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lhkit-heap-test-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return { dir, file: path.join(dir, 'memory.heapsnapshot') }
}

function mockPage(onSnapshot, { enable } = {}) {
  const client = new EventEmitter()
  const calls = []
  client.send = async (method, params) => {
    calls.push({ method, params })
    if (method === 'HeapProfiler.enable' && enable) return enable()
    if (method === 'HeapProfiler.takeHeapSnapshot') return onSnapshot(client)
    return {}
  }
  client.detach = async () => { calls.push({ method: 'detach' }); client.emit(CDPSessionEvent.Disconnected) }
  return { page: { target: () => ({ createCDPSession: async () => client }) }, client, calls }
}

test('full snapshot collector writes chunks, validates the graph and atomically preserves the original JSON', async (t) => {
  const { dir, file } = await destination(t)
  const raw = JSON.stringify(graphFixture())
  const { page, client, calls } = mockPage(async (client) => {
    for (let i = 0; i < raw.length; i += 31) client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: raw.slice(i, i + 31) })
  })
  const result = await captureFullHeapSnapshot(page, { file, maxSnapshotBytes: Buffer.byteLength(raw) })
  assert.equal(result.totalSelfSize, 1770)
  assert.equal(await fsp.readFile(file, 'utf8'), raw)
  assert.equal((await fsp.stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await fsp.readdir(dir), ['memory.heapsnapshot'])
  assert.deepEqual(calls.find((call) => call.method === 'HeapProfiler.takeHeapSnapshot').params, { reportProgress: false })
  assert.ok(calls.some((call) => call.method === 'HeapProfiler.collectGarbage'))
  assert.equal(calls.at(-1).method, 'detach')
  assert.equal(client.listenerCount('HeapProfiler.addHeapSnapshotChunk'), 0)
})

test('snapshot byte limits count UTF-8 bytes and clean partial output even if more chunks arrive', async (t) => {
  const { dir, file } = await destination(t)
  const { page, client, calls } = mockPage(async (client) => {
    client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '界界' })
    client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: 'ignored' })
  })
  await assert.rejects(captureFullHeapSnapshot(page, { file, maxSnapshotBytes: 5 }), /exceeds maxSnapshotBytes/)
  client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: 'late ignored' })
  assert.deepEqual(await fsp.readdir(dir), [])
  assert.equal(calls.at(-1).method, 'detach')
})

test('continuous snapshots keep an externally owned HeapProfiler session alive to preserve object IDs', async (t) => {
  const { dir, file } = await destination(t)
  const raw = JSON.stringify(graphFixture())
  const { page, client, calls } = mockPage(async (client) => client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: raw }))
  await captureFullHeapSnapshot(page, { file, session: client })
  await captureFullHeapSnapshot(page, { file: path.join(dir, 'second.heapsnapshot'), session: client })
  assert.equal(calls.filter(call => call.method === 'HeapProfiler.takeHeapSnapshot').length, 2)
  assert.ok(!calls.some(call => call.method === 'detach'))
  assert.equal(client.listenerCount('HeapProfiler.addHeapSnapshotChunk'), 0)
})

test('timeout releases a hanging CDP capture and removes its partial file', async (t) => {
  const { dir, file } = await destination(t)
  const { page, client, calls } = mockPage(async (client) => {
    client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '{"snapshot":' })
    await new Promise(() => {})
  })
  await assert.rejects(captureFullHeapSnapshot(page, { file, timeoutMs: 20 }), /timed out/)
  assert.deepEqual(await fsp.readdir(dir), [])
  assert.ok(calls.some((call) => call.method === 'detach'))
  assert.equal(client.listenerCount('HeapProfiler.addHeapSnapshotChunk'), 0)
})

test('abort and disconnected sessions fail collection without publishing a partial snapshot', async (t) => {
  for (const action of ['abort', 'disconnect']) {
    const { dir, file } = await destination(t)
    const controller = new AbortController()
    const { page } = mockPage(async (client) => {
      client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '{}' })
      if (action === 'abort') controller.abort()
      else client.emit(CDPSessionEvent.Disconnected)
    })
    await assert.rejects(captureFullHeapSnapshot(page, { file, signal: controller.signal }), /aborted|disconnected/)
    assert.deepEqual(await fsp.readdir(dir), [])
  }
})

test('write errors, protocol errors and truncated JSON remove temporary files and detach', async (t) => {
  for (const mode of ['write', 'protocol', 'json']) {
    const { dir, file } = await destination(t)
    let restore
    if (mode === 'write') {
      const original = fs.writeSync
      fs.writeSync = () => { throw new Error('Simulated disk failure') }
      restore = () => { fs.writeSync = original }
    }
    const { page, calls } = mockPage(async (client) => {
      client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '{' })
      if (mode === 'protocol') throw new Error('Protocol capture failed')
    })
    try {
      await assert.rejects(captureFullHeapSnapshot(page, { file }), /disk failure|Protocol capture failed|Invalid heap snapshot JSON/)
    } finally { restore?.() }
    assert.deepEqual(await fsp.readdir(dir), [])
    assert.equal(calls.at(-1).method, 'detach')
  }
})

test('already aborted collection does not create a session; invalid limits fail immediately', async (t) => {
  const { dir, file } = await destination(t)
  const controller = new AbortController()
  controller.abort()
  let opened = false
  const page = { target: () => ({ createCDPSession: async () => { opened = true } }) }
  await assert.rejects(captureFullHeapSnapshot(page, { file, signal: controller.signal }), /aborted/)
  await assert.rejects(captureFullHeapSnapshot(page, { file, maxSnapshotBytes: 0 }), /maxSnapshotBytes/)
  await assert.rejects(captureFullHeapSnapshot(page, { file, timeoutMs: 0 }), /timeoutMs/)
  assert.equal(opened, false)
  assert.deepEqual(await fsp.readdir(dir), [])
})

test('temporary file cleanup failure still releases the profiler session', async (t) => {
  const { file } = await destination(t)
  const original = fs.rmSync
  const { page, calls } = mockPage(async (client) => { client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: '{' }) })
  fs.rmSync = () => { throw new Error('Simulated cleanup failure') }
  try {
    await assert.rejects(captureFullHeapSnapshot(page, { file }), /cleanup failure/)
  } finally { fs.rmSync = original }
  assert.ok(calls.some((call) => call.method === 'detach'))
})

test('a session that opens after timeout is still detached and cannot leave a late artifact', async (t) => {
  const { dir, file } = await destination(t)
  let resolveSession
  let detached = 0
  const page = { target: () => ({ createCDPSession: () => new Promise((resolve) => { resolveSession = resolve }) }) }
  await assert.rejects(captureFullHeapSnapshot(page, { file, timeoutMs: 20 }), /timed out/)
  resolveSession({ detach: async () => { detached++ } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(detached, 1)
  assert.deepEqual(await fsp.readdir(dir), [])
})
