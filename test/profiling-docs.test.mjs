import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { renderDevDoc } from '../src/docs/dev.mjs'
import { renderLeadDoc } from '../src/docs/lead.mjs'
import { markdownToHtmlFragment } from '../src/docs/html.mjs'
import { profilingSection } from '../src/docs/profiling.mjs'
import { writeIndex } from '../src/report/index-page.mjs'

const MiB = 1024 ** 2
const scores = { perf: 80, a11y: 100, bp: 100, seo: 100, agentic: null }
const metrics = { fcp: 1000, lcp: 2000, tbt: 100, cls: 0, si: 2000 }

function performance(value, functionName) {
  return {
    version: 1, scope: 'navigation', artifact: 'performance.trace.json', functionTiming: 'cpu-sampling', notes: [],
    duration: 1000 + value, mainThreadTime: value, scriptingTime: value * 0.6,
    renderingTime: value * 0.2, paintingTime: value * 0.1, gcTime: value * 0.1, gcCount: 1,
    longTaskCount: 1, longTaskTime: value, maxTaskDuration: value, blockingTime: value - 50, layoutCount: 2, paintCount: 3,
    topFunctions: [{ functionName, url: 'https://example.test/assets/app.js', lineNumber: 9, columnNumber: 4,
      selfTime: 60, totalTime: 80, calls: 4, source: { file: 'src/Board.vue', share: 0.6 },
      sourceLocation: { file: 'src/Board.vue', line: 15, column: 5, name: 'renderBoard' } }],
    longTasks: [{ startTime: 20, duration: 120, blockingTime: 70, url: 'https://example.test/assets/app.js' }],
    gcEvents: [{ name: 'MajorGC', startTime: 150, duration: 20 }],
  }
}

function heap(value) {
  const object = {
    id: 11, name: 'Detached HTMLDivElement', type: 'native', selfSize: 4096, pathStatus: 'found',
    retainingPath: [
      { id: 1, name: '(GC roots)', type: 'synthetic', edgeName: null, edgeType: null },
      { id: 5, name: 'Window', type: 'object', edgeName: 'global', edgeType: 'shortcut' },
      { id: 11, name: 'Detached HTMLDivElement', type: 'native', edgeName: 'cachedNode', edgeType: 'property' },
    ],
  }
  return {
    version: 1, artifact: 'memory.heapsnapshot', capturedAt: '2026-11-28T12:00:00.000Z',
    nodeCount: value, edgeCount: value * 2, totalSelfSize: value / 100 * MiB, detachedNodeCount: 2,
    typeStats: [{ type: 'object', count: value, selfSize: value / 100 * MiB }],
    topConstructors: [{ name: 'BoardState', type: 'object', count: 10, selfSize: 8192 }],
    largestObjects: [object], detachedNodes: [object],
  }
}

function analysis() {
  const run = (index, value, ok = true) => ({
    index, ok, scores, metrics, error: null,
    profiling: { requested: { performance: true, heapSnapshot: true }, performance: performance(value, `renderRun${index}`), heapSnapshot: heap(value), errors: [] },
    memory: { allocationSampling: { duration: 1000, samplingInterval: 32768, sampleCount: 2, totalAllocatedBytes: 65536,
      topFunctions: [{ functionName: `allocateRun${index}`, url: 'https://example.test/assets/app.js', lineNumber: 19, columnNumber: 0, size: 65536, sampleCount: 2,
        source: { file: 'src/Board.vue', share: 1 }, sourceLocation: { file: 'src/Board.vue', line: 25, column: 1, name: 'allocate' } }] } },
  })
  return {
    round: { id: 'r1', name: null, partial: false, origin: 'https://example.test', startedAt: '2026-11-28T12:00:00.000Z',
      finishedAt: '2026-11-28T12:01:00.000Z', lighthouseVersion: '13.5.0', runs: 3, visit: 'first', git: null },
    pages: [{ page: '/a', slug: 'a', ok: true, finalUrl: 'https://example.test/a', error: null, representative: 2,
      median: { scores, metrics }, runs: [run(1, 100), run(2, 300), run(3, 999, false)] }],
    findings: [], facts: {}, aiSent: [],
  }
}

const section = (a, options = { details: true }) => {
  const lines = []
  profilingSection(a, lines, options)
  return lines.join('\n')
}

test('profiling reports use medians for scalar summaries and one identified run for details', () => {
  const md = section(analysis())
  assert.ok(md.includes('| /a | 2/2 | 1200 ms | 200 ms |'), 'failed runs do not affect the aggregate')
  assert.ok(md.includes('| /a | 2/2 | 200 | 400 | 2 MiB | 2 |'))
  assert.ok(md.includes('Performance 时间线：第 2 次运行'))
  assert.ok(md.includes('Memory 完整堆快照：第 2 次运行'))
  assert.ok(md.includes('renderRun2') && !md.includes('renderRun1') && !md.includes('renderRun3'))
  assert.ok(md.includes('allocateRun2') && !md.includes('allocateRun1'))
  assert.ok(md.includes('/assets/app.js:10:5') && md.includes('/assets/app.js:20:1'))
  assert.ok(md.includes('src/Board.vue:15:5（renderBoard）') && md.includes('src/Board.vue:25:1（allocate）'))
  assert.ok(md.includes('src/Board.vue') && md.includes('精确行号'))
  assert.ok(md.includes('函数采样热点') && md.includes('不等于实际函数调用次数'))
  assert.ok(md.includes('cachedNode') && md.includes('浅大小不是对象保留大小') && md.includes('不能证明泄漏'))
  assert.ok(md.includes('不等于 Lighthouse 模拟 TBT 或真实 INP'))
})

test('overview and developer report link existing raw artifact markers at their correct relative paths', async (t) => {
  const a = analysis()
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-profiling-report-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const html = await fs.readFile(writeIndex(dir, a, []), 'utf8')
  assert.ok(html.includes('href="./pages/a/run-2/performance.trace.json"'))
  assert.ok(html.includes('href="./pages/a/run-2/memory.heapsnapshot"'))
  assert.ok(html.includes('renderRun2') && html.includes('cachedNode'))
  assert.ok(!html.includes('docs/dev.html') && !html.includes('docs/lead.html'))
  const md = renderDevDoc(a)
  assert.ok(md.includes('(../pages/a/run-2/performance.trace.json)'))
  assert.ok(md.includes('(../pages/a/run-2/memory.heapsnapshot)'))
  const lead = renderLeadDoc(a, { baseline: null, trend: [] })
  assert.ok(lead.includes('| /a | 2/2 | 1200 ms | 200 ms |'))
  assert.ok(lead.includes('完整堆快照统计'))
  assert.ok(!lead.includes('renderRun2') && !lead.includes('cachedNode') && !lead.includes('src/Board.vue'))
})

test('function event fallback is identified without claiming CPU samples', () => {
  const a = analysis()
  a.pages[0].runs[1].profiling.performance.functionTiming = 'trace-events'
  const md = section(a)
  assert.ok(md.includes('函数事件热点'))
  assert.ok(!md.includes('函数采样热点'))
})

test('missing and untrusted artifact names never become raw links', () => {
  const a = analysis()
  delete a.pages[0].runs[1].profiling.performance.artifact
  a.pages[0].runs[1].profiling.heapSnapshot.artifact = '../../.env'
  const md = section(a)
  assert.ok(md.includes('renderRun2'))
  assert.ok(!md.includes('](../pages/') && !md.includes('../../.env'))
})

test('heap opt-out and failed collection have distinct report states', () => {
  const a = analysis()
  for (const run of a.pages[0].runs) {
    run.profiling.heapSnapshot = null
    run.profiling.requested.heapSnapshot = false
  }
  let md = section(a)
  assert.ok(md.includes('完整堆快照未采集；可通过 profiling.heapSnapshot 开启'))
  assert.ok(!md.includes('已请求完整堆快照'))
  for (const run of a.pages[0].runs) {
    run.profiling.requested.heapSnapshot = true
    run.profiling.errors.push('heap snapshot exceeds maxSnapshotBytes')
  }
  md = section(a)
  assert.ok(md.includes('已请求完整堆快照，但没有可用统计'))
  assert.ok(md.includes('heap snapshot exceeds maxSnapshotBytes'))
  assert.ok(!md.includes('memory.heapsnapshot)'))
})

test('disabling both collectors does not imply failed or successful collection', () => {
  const a = analysis()
  for (const run of a.pages[0].runs) {
    run.profiling = null
    delete run.memory
  }
  a.pages[0].profiling = null
  a.pages[0].median.profiling = null
  const md = section(a)
  assert.ok(md.includes('Performance 时间线未采集；可通过 profiling.performance 开启'))
  assert.ok(md.includes('完整堆快照未采集；可通过 profiling.heapSnapshot 开启'))
  assert.ok(!md.includes('已请求') && !md.includes('采集失败') && !md.includes('采集提示'))
  assert.ok(!md.includes('| 页面 | 有效次数 |'), 'disabled collectors do not invent zero-valued measurement tables')
  assert.ok(!md.includes('](../pages/'))
})

test('legacy rounds stay quiet, while available allocation hotspots remain useful', () => {
  const a = analysis()
  for (const run of a.pages[0].runs) delete run.profiling
  assert.ok(section(a).includes('allocateRun2'))
  for (const run of a.pages[0].runs) delete run.memory
  assert.equal(section(a), '')
})

test('heap path limits and unreachable objects stay explicit; dynamic names are safe in HTML', () => {
  const a = analysis()
  const p = a.pages[0].runs[1].profiling
  p.performance.topFunctions[0].functionName = '<script>alert(1)</script> | [test](javascript:alert(1))'
  p.heapSnapshot.largestObjects[0].pathStatus = 'unreachable'
  p.heapSnapshot.detachedNodes = [{ id: 2, name: '<img src=x onerror=alert(1)>', type: 'native', selfSize: 1, pathStatus: 'depth-limit', retainingPath: [] }]
  const md = section(a)
  assert.ok(md.includes('未找到强引用路径'))
  assert.ok(md.includes('引用路径超过展示深度限制'))
  const html = markdownToHtmlFragment(md)
  assert.ok(!html.includes('<script>') && !html.includes('<img src=x'))
  assert.ok(!html.includes('href="javascript:'))
  assert.ok(html.includes('&lt;script&gt;'))
})

test('large detail arrays are bounded and missing numbers never print invalid numeric strings', () => {
  const a = analysis()
  a.pages[0].runs[1].profiling.performance.topFunctions = Array.from({ length: 100 }, (_, i) => ({ functionName: `hotFunction${i}` }))
  const md = section(a)
  assert.ok(md.includes('hotFunction19'))
  assert.ok(!md.includes('hotFunction20'))
  assert.ok(!/NaN|Infinity|undefined/.test(md))
})
