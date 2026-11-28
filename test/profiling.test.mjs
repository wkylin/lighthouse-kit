import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { aggregateProfiling, collectRunProfiling, profileDetailsForSummary, profilingForSummary, restoreRunProfiling } from '../src/profiling/index.mjs'
import { summarizePerformanceTrace } from '../src/profiling/performance.mjs'
import { summarizeHeapSnapshot } from '../src/profiling/heap.mjs'
import { analyzeRound } from '../src/analyze/index.mjs'
import { writeDocs } from '../src/docs/index.mjs'
import { writeIndex } from '../src/report/index-page.mjs'
import { config, makeRound } from './helpers.mjs'

const bundle = 'https://localhost:4443/js/MBoard-q88wBfdR.js'
const trace = { traceEvents: [
  { name: 'thread_name', cat: '__metadata', ph: 'M', pid: 1, tid: 2, ts: 0, args: { name: 'CrRendererMain' } },
  { name: 'TracingStartedInBrowser', cat: 'disabled-by-default-devtools.timeline', ph: 'I', pid: 3, tid: 4, ts: 999000,
    args: { data: { frames: [{ frame: 'root', processId: 1, url: 'https://localhost:4443/m/home' }] } } },
  { name: 'navigationStart', cat: 'blink.user_timing', ph: 'R', pid: 1, tid: 2, ts: 1000000,
    args: { frame: 'root', data: { documentLoaderURL: 'https://localhost:4443/m/home' } } },
  { name: 'RunTask', cat: 'devtools.timeline', ph: 'X', pid: 1, tid: 2, ts: 1000000, dur: 80000, args: {} },
  { name: 'FunctionCall', cat: 'devtools.timeline', ph: 'X', pid: 1, tid: 2, ts: 1001000, dur: 60000,
    args: { data: { functionName: 'renderBoard', url: bundle, lineNumber: 1, columnNumber: 2 } } },
  { name: 'MajorGC', cat: 'devtools.timeline', ph: 'X', pid: 1, tid: 2, ts: 1070000, dur: 5000, args: {} },
] }
const heap = {
  snapshot: { meta: { node_fields: ['type', 'name', 'id', 'self_size', 'edge_count', 'detachedness'],
    node_types: [['synthetic', 'object', 'native'], 'string', 'number', 'number', 'number', 'number'],
    edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [['property', 'shortcut'], 'string_or_number', 'node'] }, node_count: 3, edge_count: 2 },
  nodes: [0, 0, 1, 0, 1, 0, 1, 1, 3, 32, 1, 0, 2, 2, 5, 128, 0, 2],
  edges: [1, 3, 6, 0, 4, 12], strings: ['(GC roots)', 'Window', '<div>', 'global', 'retainedNode'],
}
const performance = await summarizePerformanceTrace(trace)
const heapStats = summarizeHeapSnapshot(heap)
const run = (index, p, h, ok = true) => ({ index, ok, profiling: { performance: p, heapSnapshot: h, errors: [] } })

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-profiling-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

function heapPage(raw = heap) {
  const client = new EventEmitter()
  let detached = false
  client.send = async (method) => {
    if (method === 'HeapProfiler.takeHeapSnapshot') client.emit('HeapProfiler.addHeapSnapshotChunk', { chunk: JSON.stringify(raw) })
    return {}
  }
  client.detach = async () => { detached = true }
  return { page: { target: () => ({ createCDPSession: async () => client }) }, detached: () => detached }
}

test('default profile collection persists both trace and full heap with separate statistics', async (t) => {
  const dir = await temporary(t)
  const mock = heapPage()
  const result = await collectRunProfiling({ page: mock.page, trace, dir })
  assert.deepEqual(result.errors, [])
  assert.equal(result.performance.longTaskCount, 1)
  assert.equal(result.performance.artifact, 'performance.trace.json')
  assert.equal(result.heapSnapshot.nodeCount, 3)
  assert.equal(result.heapSnapshot.artifact, 'memory.heapsnapshot')
  assert.equal(result.heapSnapshot.detachedNodes[0].retainingPath.at(-1).edgeName, 'retainedNode')
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'performance.trace.json'), 'utf8')), trace)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'memory.heapsnapshot'), 'utf8')), heap)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'performance.json'), 'utf8')), result.performance)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'heap-summary.json'), 'utf8')), result.heapSnapshot)
  assert.equal(mock.detached(), true)
})

test('explicit diagnostic opt-outs skip collection and still allow trace-only capture', async (t) => {
  const dir = await temporary(t)
  const page = { target() { throw new Error('heap must not run') } }
  assert.equal(await collectRunProfiling({ page, dir, options: { performance: false, heapSnapshot: false } }), null)
  assert.deepEqual(await fs.readdir(dir), [])
  const result = await collectRunProfiling({ page, trace, dir, options: { heapSnapshot: false } })
  assert.ok(result.performance)
  assert.equal(result.heapSnapshot, null)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.requested, { performance: true, heapSnapshot: false })
})

test('one failed diagnostic never discards another successful diagnostic or leaves partial files', async (t) => {
  const dir = await temporary(t)
  let result = await collectRunProfiling({ page: heapPage().page, trace: null, dir, options: { heapSnapshot: true } })
  assert.equal(result.performance, null)
  assert.ok(result.heapSnapshot)
  assert.equal(result.errors.length, 1)
  result = await collectRunProfiling({ page: heapPage().page, trace, dir, options: { heapSnapshot: true, maxSnapshotBytes: 1 } })
  assert.ok(result.performance)
  assert.equal(result.heapSnapshot, null)
  assert.match(result.errors[0], /maxSnapshotBytes/)
  assert.deepEqual((await fs.readdir(dir)).sort(), ['performance.json', 'performance.trace.json'])
})

test('aggregation excludes failed scans and invalid statistics and keeps per-kind coverage', () => {
  const runs = [run(1, performance, null), run(2, { ...performance, mainThreadTime: 160 }, heapStats), run(3, { ...performance, mainThreadTime: 999 }, heapStats, false),
    run(4, { ...performance, mainThreadTime: NaN }, { ...heapStats, nodeCount: -1 })]
  const before = structuredClone(runs)
  const result = aggregateProfiling(runs)
  assert.equal(result.runs, 2)
  assert.equal(result.performance.runs, 2)
  assert.equal(result.performance.mainThreadTime, 120)
  assert.equal(result.heapSnapshot.runs, 1)
  assert.equal(result.heapSnapshot.nodeCount, 3)
  assert.deepEqual(runs, before)
  assert.equal(aggregateProfiling([run(1, null, null)]), null)
  assert.equal(aggregateProfiling([run(1, performance, heapStats, false)]), null)
})

test('representative details never combine hotspots or object paths across runs', () => {
  const page = { ok: true, representative: 2, runs: [run(1, performance, null), run(2, null, heapStats), run(3, performance, heapStats, false)] }
  const details = profileDetailsForSummary(page)
  assert.equal(details.performance.index, 1)
  assert.equal(details.heapSnapshot.index, 2)
  assert.deepEqual(details.heapSnapshot.profile.detachedNodes[0].retainingPath, heapStats.detachedNodes[0].retainingPath)
  assert.equal(details.allocationSampling, null)
  const cached = aggregateProfiling(page.runs)
  assert.deepEqual(profilingForSummary({ ok: true, median: { profiling: cached } }), cached)
  assert.equal(profilingForSummary({ ...page, runs: [run(1, null, null)], profiling: cached }), null)
  assert.equal(profilingForSummary({ ok: false, profiling: cached }), null)
})

test('raw-only profile restoration creates deterministic summaries and real artifact links', async (t) => {
  const dir = await temporary(t)
  const page = { page: '/', slug: 'root', ok: true, runs: [{ index: 1, ok: true }], representative: 1 }
  const runDir = path.join(dir, 'pages/root/run-1')
  await fs.mkdir(runDir, { recursive: true })
  await fs.writeFile(path.join(runDir, 'performance.trace.json'), JSON.stringify(trace))
  await fs.writeFile(path.join(runDir, 'memory.heapsnapshot'), JSON.stringify(heap))
  await restoreRunProfiling(dir, page)
  assert.equal(page.runs[0].profiling.performance.mainThreadTime, 80)
  assert.equal(page.runs[0].profiling.heapSnapshot.nodeCount, 3)
  assert.equal(page.runs[0].profiling.heapSnapshot.artifact, 'memory.heapsnapshot')
  const first = structuredClone(page.runs[0].profiling)
  const again = { ...page, runs: [{ index: 1, ok: true }] }
  await restoreRunProfiling(dir, again)
  assert.deepEqual(again.runs[0].profiling, first)
})

test('restoration ignores stale files after explicit failure and excludes failed runs', async (t) => {
  const dir = await temporary(t)
  for (const index of [1, 2, 3]) {
    const runDir = path.join(dir, 'pages/root', `run-${index}`)
    await fs.mkdir(runDir, { recursive: true })
    await fs.writeFile(path.join(runDir, 'performance.json'), JSON.stringify(performance))
  }
  const page = { slug: 'root', ok: true, runs: [
    { index: 1, ok: true, profiling: null }, { index: 2, ok: true, profiling: { performance: null, heapSnapshot: null, errors: ['failed'] } }, { index: 3, ok: false },
  ] }
  const before = structuredClone(page)
  await restoreRunProfiling(dir, page)
  assert.deepEqual(page, before)
})

test('summary-only profiles are useful without inventing raw artifact links, corrupt files remain optional', async (t) => {
  const dir = await temporary(t)
  const runDir = path.join(dir, 'pages/root/run-1')
  await fs.mkdir(runDir, { recursive: true })
  await fs.writeFile(path.join(runDir, 'performance.json'), JSON.stringify({ ...performance, artifact: '../../.env' }))
  await fs.writeFile(path.join(runDir, 'heap-summary.json'), '{broken')
  const page = { slug: 'root', ok: true, runs: [{ index: 1, ok: true }] }
  await restoreRunProfiling(dir, page)
  assert.equal(page.runs[0].profiling.performance.mainThreadTime, 80)
  assert.equal(page.runs[0].profiling.performance.artifact, undefined)
  assert.equal(page.runs[0].profiling.heapSnapshot, undefined)
})

test('analyze restores diagnostics, attaches source hints and renders all three report entry points', async (t) => {
  const dir = await makeRound()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const runDir = path.join(dir, 'pages/m/home/run-1')
  await fs.writeFile(path.join(runDir, 'performance.trace.json'), JSON.stringify(trace))
  await fs.writeFile(path.join(runDir, 'memory.heapsnapshot'), JSON.stringify(heap))
  const analysis = await analyzeRound(dir, config)
  const page = analysis.pages[0]
  assert.equal(page.median.profiling.performance.mainThreadTime, 80)
  assert.equal(page.median.profiling.heapSnapshot.nodeCount, 3)
  assert.deepEqual(page.runs[0].profiling.performance.topFunctions[0].source, { file: 'src/mobile/ui/MBoard.vue', share: 0.6 })
  const first = await fs.readFile(path.join(dir, 'analysis.json'), 'utf8')
  await analyzeRound(dir, config)
  assert.equal(await fs.readFile(path.join(dir, 'analysis.json'), 'utf8'), first)
  await writeDocs(dir, analysis, config, { baseline: null, trend: [] })
  writeIndex(dir, analysis)
  for (const name of ['index.html', 'docs/dev.html', 'docs/lead.html']) {
    const html = await fs.readFile(path.join(dir, name), 'utf8')
    assert.ok(html.includes('Performance 时间线与 Memory 堆快照'))
    assert.ok(html.includes('80 ms'))
    if (name !== 'docs/lead.html') assert.ok(html.includes('renderBoard') && html.includes('retainedNode'))
  }
})

test('reanalyzing inline statistics removes links to deleted raw artifacts', async (t) => {
  const dir = await makeRound()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'pages/m/home/summary.json')
  const summary = JSON.parse(await fs.readFile(file, 'utf8'))
  summary.runs[0].profiling = { performance: { ...performance, artifact: 'performance.trace.json' }, heapSnapshot: null, errors: [] }
  await fs.writeFile(file, JSON.stringify(summary))
  const analysis = await analyzeRound(dir, config)
  assert.equal(analysis.pages[0].runs[0].profiling.performance.artifact, undefined)
  assert.equal(analysis.pages[0].median.profiling.performance.mainThreadTime, 80)
  const html = await fs.readFile(writeIndex(dir, analysis), 'utf8')
  assert.ok(!html.includes('href="./pages/m/home/run-1/performance.trace.json"'))
})

test('malformed cached detail arrays cannot interrupt Lighthouse analysis', async (t) => {
  for (const inline of [false, true]) {
    const dir = await makeRound()
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const broken = { ...performance, topFunctions: {}, longTasks: {}, gcEvents: null, notes: 42 }
    if (inline) {
      const file = path.join(dir, 'pages/m/home/summary.json')
      const summary = JSON.parse(await fs.readFile(file, 'utf8'))
      summary.runs[0].profiling = { performance: broken, heapSnapshot: null, errors: [] }
      await fs.writeFile(file, JSON.stringify(summary))
    } else await fs.writeFile(path.join(dir, 'pages/m/home/run-1/performance.json'), JSON.stringify(broken))
    const analysis = await analyzeRound(dir, config)
    assert.ok(analysis.findings.some(f => f.id === 'bootup-time'))
    assert.equal(analysis.pages[0].median.profiling.performance.mainThreadTime, 80)
    assert.deepEqual(analysis.pages[0].runs[0].profiling.performance.topFunctions, [])
    await writeDocs(dir, analysis, config, { baseline: null, trend: [] })
  }
})

test('corrupt diagnostic statistics remain visible as unavailable without blocking Lighthouse findings', async (t) => {
  const dir = await makeRound()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.writeFile(path.join(dir, 'pages/m/home/run-1/performance.json'), '{broken')
  const analysis = await analyzeRound(dir, config)
  assert.ok(analysis.findings.some(f => f.id === 'bootup-time'))
  assert.equal(analysis.pages[0].median.profiling, null)
  assert.match(analysis.pages[0].runs[0].profiling.errors[0], /performance.*统计/)
  const output = await fs.readFile(writeIndex(dir, analysis), 'utf8')
  assert.ok(output.includes('采集提示'))
})
