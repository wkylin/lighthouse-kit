// V8 堆快照统计。self_size 是浅大小；引用路径不等同支配树或 retained size。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { CDPSessionEvent } from 'puppeteer-core'

const LIMIT = 20
const PATH_LIMIT = 30
const STRING_TYPES = new Set(['string', 'concatenated string', 'sliced string'])
const CONSTRUCTOR_TYPES = new Set(['object', 'native', 'closure', 'array', 'regexp'])
const CONDITIONAL_CONTAINER = /(?:^|\W)(?:WeakMap|EphemeronHashTable)(?:$|\W)/i
const CONDITIONAL_EDGE = /ephemeron|part of key|\b(?:key|value)\b.*\bWeakMap\b|\bWeakMap\b.*\b(?:key|value)\b/i
const trim = (text) => text.length > 160 ? `${text.slice(0, 157)}…` : text
const invalid = (message) => { throw new Error(`Invalid heap snapshot: ${message}`) }
const integer = (value) => Number.isSafeInteger(value) && value >= 0

function decode(snapshot) {
  const header = snapshot?.snapshot
  const meta = header?.meta
  if (!meta || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges) || !Array.isArray(snapshot.strings)) invalid('missing metadata or arrays')
  const nodeFields = meta.node_fields
  const edgeFields = meta.edge_fields
  const fields = (list, required) => {
    if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length || list.some((name) => typeof name !== 'string')) invalid('invalid field definitions')
    const result = Object.fromEntries(list.map((name, index) => [name, index]))
    if (required.some((name) => !(name in result))) invalid(`missing fields: ${required.join(', ')}`)
    return result
  }
  const nf = fields(nodeFields, ['type', 'name', 'id', 'self_size', 'edge_count'])
  const ef = fields(edgeFields, ['type', 'name_or_index', 'to_node'])
  const nodeTypes = meta.node_types?.[nf.type]
  const edgeTypes = meta.edge_types?.[ef.type]
  if (!Array.isArray(nodeTypes) || !Array.isArray(edgeTypes) || nodeTypes.some((v) => typeof v !== 'string') || edgeTypes.some((v) => typeof v !== 'string')) invalid('invalid type definitions')
  const ns = nodeFields.length
  const es = edgeFields.length
  if (snapshot.nodes.length % ns || snapshot.edges.length % es) invalid('truncated flat arrays')
  const nodeCount = snapshot.nodes.length / ns
  const edgeCount = snapshot.edges.length / es
  if (header.node_count !== nodeCount || header.edge_count !== edgeCount || nodeCount > 0x7fffffff || edgeCount > 0x7fffffff) invalid('node or edge count mismatch')
  if (snapshot.strings.some((value) => typeof value !== 'string')) invalid('invalid strings table')
  const rootOffset = header.root_index ?? meta.root_index ?? 0
  if (!integer(rootOffset) || rootOffset % ns || (nodeCount ? rootOffset >= snapshot.nodes.length : rootOffset !== 0)) invalid('invalid root index')
  const firstEdges = new Uint32Array(nodeCount + 1)
  let cursor = 0
  for (let ordinal = 0; ordinal < nodeCount; ordinal++) {
    const offset = ordinal * ns
    for (const field of ['type', 'name', 'id', 'self_size', 'edge_count']) if (!integer(snapshot.nodes[offset + nf[field]])) invalid(`invalid node ${field}`)
    if (snapshot.nodes[offset + nf.type] >= nodeTypes.length || snapshot.nodes[offset + nf.name] >= snapshot.strings.length) invalid('invalid node type or name index')
    if ('detachedness' in nf && !integer(snapshot.nodes[offset + nf.detachedness])) invalid('invalid detachedness')
    firstEdges[ordinal] = cursor
    cursor += snapshot.nodes[offset + nf.edge_count]
    if (cursor > edgeCount) invalid('node edge count exceeds edges array')
  }
  firstEdges[nodeCount] = cursor
  if (cursor !== edgeCount) invalid('node edge counts do not match edges array')
  for (let offset = 0; offset < snapshot.edges.length; offset += es) {
    const type = snapshot.edges[offset + ef.type]
    const name = snapshot.edges[offset + ef.name_or_index]
    const target = snapshot.edges[offset + ef.to_node]
    if (!integer(type) || type >= edgeTypes.length || !integer(name) || !integer(target) || target % ns || target >= snapshot.nodes.length) invalid('invalid edge index')
    if (!['element', 'hidden'].includes(edgeTypes[type]) && name >= snapshot.strings.length) invalid('invalid edge name index')
  }
  const type = (ordinal) => nodeTypes[snapshot.nodes[ordinal * ns + nf.type]]
  const name = (ordinal) => snapshot.strings[snapshot.nodes[ordinal * ns + nf.name]]
  const node = (ordinal) => ({
    id: snapshot.nodes[ordinal * ns + nf.id],
    name: STRING_TYPES.has(type(ordinal)) ? `(${type(ordinal)})` : trim(name(ordinal)) || (ordinal === rootOffset / ns ? '(GC root)' : '(anonymous)'),
    type: type(ordinal),
    selfSize: snapshot.nodes[ordinal * ns + nf.self_size],
  })
  const edge = (ordinal) => {
    const offset = ordinal * es
    const edgeType = edgeTypes[snapshot.edges[offset + ef.type]]
    const index = snapshot.edges[offset + ef.name_or_index]
    return {
      target: snapshot.edges[offset + ef.to_node] / ns,
      edgeType,
      edgeName: ['element', 'hidden'].includes(edgeType) ? String(index) : snapshot.strings[index],
    }
  }
  return { snapshot, nf, ns, nodeCount, edgeCount, root: rootOffset / ns, firstEdges, type, name, node, edge }
}

function retainingPaths(graph, targets) {
  const parents = new Int32Array(graph.nodeCount).fill(-1)
  const parentEdges = new Int32Array(graph.nodeCount).fill(-1)
  const queue = new Uint32Array(graph.nodeCount)
  const pending = new Set(targets)
  let head = 0
  let tail = 0
  if (graph.nodeCount) {
    parents[graph.root] = graph.root
    queue[tail++] = graph.root
    pending.delete(graph.root)
  }
  while (head < tail && pending.size) {
    const current = queue[head++]
    // WeakMap 的条件保留语义不能用普通强引用 BFS 证明，保守不穿过该容器。
    if (CONDITIONAL_CONTAINER.test(graph.name(current))) continue
    for (let e = graph.firstEdges[current]; e < graph.firstEdges[current + 1]; e++) {
      const edge = graph.edge(e)
      if (edge.edgeType === 'weak' || CONDITIONAL_EDGE.test(edge.edgeName) || parents[edge.target] !== -1) continue
      parents[edge.target] = current
      parentEdges[edge.target] = e
      queue[tail++] = edge.target
      pending.delete(edge.target)
    }
  }
  return (target) => {
    if (parents[target] === -1) return { retainingPath: [], pathStatus: 'unreachable' }
    const ordinals = []
    let current = target
    while (true) {
      ordinals.push(current)
      if (current === graph.root) break
      // 不返回缺少根、却看起来完整的局部路径。
      if (ordinals.length >= PATH_LIMIT) return { retainingPath: [], pathStatus: 'depth-limit' }
      current = parents[current]
    }
    return {
      retainingPath: ordinals.reverse().map((ordinal) => {
        const node = graph.node(ordinal)
        const edge = ordinal === graph.root ? null : graph.edge(parentEdges[ordinal])
        return { id: node.id, name: node.name, type: node.type, edgeName: edge ? trim(edge.edgeName) : null, edgeType: edge?.edgeType ?? null }
      }),
      pathStatus: 'found',
    }
  }
}

function isDetached(graph, ordinal) {
  const detachedness = 'detachedness' in graph.nf ? graph.snapshot.nodes[ordinal * graph.ns + graph.nf.detachedness] : null
  return detachedness === 2 || (['native', 'object'].includes(graph.type(ordinal)) && /^(?:Detached\b|\(Detached\b)/i.test(graph.name(ordinal)))
}

/** 完整 V8 JSON → 有界浅大小统计和一种可复核的根引用路径。 */
export function summarizeHeapSnapshot(snapshot) {
  const graph = decode(snapshot)
  const types = new Map()
  const constructors = new Map()
  const largest = []
  const detached = []
  let totalSelfSize = 0
  let detachedNodeCount = 0
  const rank = (a, b) => b.selfSize - a.selfSize || a.id - b.id
  const addTop = (list, entry) => { list.push(entry); list.sort(rank); if (list.length > LIMIT) list.pop() }
  for (let ordinal = 0; ordinal < graph.nodeCount; ordinal++) {
    const node = graph.node(ordinal)
    totalSelfSize += node.selfSize
    const type = types.get(node.type) ?? { type: node.type, count: 0, selfSize: 0 }
    type.count++
    type.selfSize += node.selfSize
    types.set(node.type, type)
    if (CONSTRUCTOR_TYPES.has(node.type)) {
      const key = `${node.type}\0${graph.name(ordinal)}`
      const constructor = constructors.get(key) ?? { name: node.name, type: node.type, count: 0, selfSize: 0 }
      constructor.count++
      constructor.selfSize += node.selfSize
      constructors.set(key, constructor)
    }
    if (node.type !== 'synthetic' && node.selfSize > 0) addTop(largest, { ...node, ordinal })
    if (isDetached(graph, ordinal)) {
      detachedNodeCount++
      addTop(detached, { ...node, ordinal })
    }
  }
  const pathFor = retainingPaths(graph, [...largest, ...detached].map((node) => node.ordinal))
  const detail = ({ ordinal, ...node }) => ({ ...node, ...pathFor(ordinal) })
  const bySize = (a, b) => b.selfSize - a.selfSize || b.count - a.count || a.type.localeCompare(b.type) || (a.name ?? '').localeCompare(b.name ?? '')
  return {
    version: 1,
    nodeCount: graph.nodeCount,
    edgeCount: graph.edgeCount,
    totalSelfSize,
    detachedNodeCount,
    typeStats: [...types.values()].sort(bySize).slice(0, LIMIT),
    topConstructors: [...constructors.values()].sort(bySize).slice(0, LIMIT),
    largestObjects: largest.map(detail),
    detachedNodes: detached.map(detail),
    capturedAt: new Date().toISOString(),
  }
}

/** CDP chunks → bounded temporary file → validated summary → atomic final snapshot. */
export async function captureFullHeapSnapshot(page, { file, maxSnapshotBytes = 134217728, timeoutMs = 60000, signal, session } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('Heap snapshot requires a file path')
  if (!Number.isSafeInteger(maxSnapshotBytes) || maxSnapshotBytes < 1) throw new Error('Invalid heap snapshot maxSnapshotBytes')
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Invalid heap snapshot timeoutMs')
  if (signal?.aborted) throw new Error('Heap snapshot aborted')
  const temporary = `${file}.${randomUUID()}.part`
  const deadline = Date.now() + timeoutMs
  let client
  let fd = null
  let accepting = false
  let bytes = 0
  let failure
  let rejectFailure
  let detachPromise
  const failed = new Promise((_, reject) => { rejectFailure = reject })
  const detach = () => {
    if (!client) return Promise.resolve()
    detachPromise ??= Promise.resolve().then(() => client.detach()).catch(() => {})
    return detachPromise
  }
  const fail = (error) => {
    if (failure) return
    failure = error
    accepting = false
    rejectFailure(error)
    void detach()
  }
  const ensureActive = () => {
    if (!failure && Date.now() >= deadline) fail(new Error(`Heap snapshot timed out after ${timeoutMs} ms`))
    if (failure) throw failure
  }
  const onAbort = () => fail(new Error('Heap snapshot aborted'))
  const onDisconnect = () => fail(new Error('Heap snapshot CDP session disconnected'))
  const onChunk = ({ chunk }) => {
    if (!accepting) return
    try {
      if (typeof chunk !== 'string') throw new Error('Invalid heap snapshot chunk')
      const size = Buffer.byteLength(chunk, 'utf8')
      if (bytes + size > maxSnapshotBytes) throw new Error(`Heap snapshot exceeds maxSnapshotBytes (${maxSnapshotBytes} bytes)`)
      // 同步逐块落盘，不让异步写入队列继续缓存整个快照。
      const buffer = Buffer.from(chunk, 'utf8')
      for (let written = 0; written < buffer.length;) {
        const count = fs.writeSync(fd, buffer, written, buffer.length - written)
        if (!count) throw new Error('Heap snapshot write made no progress')
        written += count
      }
      bytes += size
    } catch (error) { fail(error) }
  }
  const timer = setTimeout(() => fail(new Error(`Heap snapshot timed out after ${timeoutMs} ms`)), timeoutMs)
  signal?.addEventListener('abort', onAbort, { once: true })
  const collect = async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 连续快照共用一个会话，保留 V8 对象 ID；错误仍会断开以取消未完成的采集。
    client = session ?? await page.target().createCDPSession()
    if (failure) { void detach(); throw failure }
    client.on(CDPSessionEvent.Disconnected, onDisconnect)
    await client.send('HeapProfiler.enable')
    ensureActive()
    await client.send('HeapProfiler.collectGarbage')
    ensureActive()
    fd = fs.openSync(temporary, 'wx', 0o600)
    client.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
    accepting = true
    await client.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    accepting = false
    ensureActive()
    fs.closeSync(fd)
    fd = null
    const raw = fs.readFileSync(temporary, 'utf8')
    let snapshot
    try { snapshot = JSON.parse(raw) } catch { throw new Error('Invalid heap snapshot JSON (possibly incomplete)') }
    const summary = summarizeHeapSnapshot(snapshot)
    ensureActive()
    fs.renameSync(temporary, file)
    return summary
  }
  try {
    return await Promise.race([collect(), failed])
  } finally {
    accepting = false
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    client?.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
    client?.off(CDPSessionEvent.Disconnected, onDisconnect)
    if (fd != null) { try { fs.closeSync(fd) } catch {} }
    let cleanupError
    try { fs.rmSync(temporary, { force: true }) } catch (error) { cleanupError = error }
    // detach 也释放会话的 profiler；失败连接上的清理不能无限等待。
    if (client && (!session || failure)) {
      let cleanupTimer
      await Promise.race([detach(), new Promise((resolve) => { cleanupTimer = setTimeout(resolve, 1000) })])
      clearTimeout(cleanupTimer)
    }
    if (cleanupError) throw cleanupError
  }
}

/** 用于同一 HeapProfiler 会话内的身份比较；不保留字符串内容或引用整个原始快照。 */
export function heapObjectIndex(snapshot) {
  const graph = decode(snapshot)
  const objects = new Map()
  for (let ordinal = 0; ordinal < graph.nodeCount; ordinal++) {
    const type = graph.type(ordinal)
    if (!CONSTRUCTOR_TYPES.has(type)) continue
    const node = graph.node(ordinal)
    objects.set(node.id, { ...node, key: JSON.stringify([type, graph.name(ordinal)]), detached: isDetached(graph, ordinal) })
  }
  return objects
}

/** A/B 间新对象在 C 的存活情况，配合 A < B < C 的构造器数量增长筛选候选。 */
export function compareHeapObjects(baseline, after, final) {
  const groups = new Map()
  for (const [stage, objects] of [baseline, after, final].entries()) {
    for (const node of objects.values()) {
      const row = groups.get(node.key) ?? { name: node.name, type: node.type, counts: [0, 0, 0], detachedCounts: [0, 0, 0], selfSizes: [0, 0, 0], survivorCount: 0, survivorIds: [] }
      row.counts[stage]++
      if (node.detached) row.detachedCounts[stage]++
      row.selfSizes[stage] += node.selfSize
      groups.set(node.key, row)
    }
  }
  let survivorCount = 0
  for (const [id, node] of after) {
    if (baseline.has(id) || final.get(id)?.key !== node.key) continue
    survivorCount++
    const row = groups.get(node.key)
    row.survivorCount++
    if (row.survivorIds.length < 10) row.survivorIds.push(id)
  }
  const growing = [...groups.values()].filter((row) => row.counts[0] < row.counts[1] && row.counts[1] < row.counts[2] && row.survivorCount > 0)
    .sort((a, b) => Number(b.detachedCounts[2] > 0) - Number(a.detachedCounts[2] > 0) || b.survivorCount - a.survivorCount || b.selfSizes[2] - a.selfSizes[2] || a.name.localeCompare(b.name))
  return { survivorCount, growingCount: growing.length, growing: growing.slice(0, 20) }
}
