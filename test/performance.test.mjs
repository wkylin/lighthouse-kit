import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { savePerformanceTrace, summarizePerformanceTrace } from '../src/profiling/performance.mjs'

const origin = 1_000_000
const url = 'https://example.com/app.js'
const event = (name, start, duration, data = {}, extra = {}) => ({ name, cat: 'devtools.timeline', ph: 'X',
  pid: 11, tid: 12, ts: origin + start * 1000, dur: duration * 1000, args: { data }, ...extra })
const trace = (events = []) => ({ traceEvents: [
  { name: 'thread_name', cat: '__metadata', ph: 'M', pid: 11, tid: 12, ts: 0, args: { name: 'CrRendererMain' } },
  { name: 'thread_name', cat: '__metadata', ph: 'M', pid: 11, tid: 13, ts: 0, args: { name: 'DedicatedWorker thread' } },
  { name: 'thread_name', cat: '__metadata', ph: 'M', pid: 21, tid: 22, ts: 0, args: { name: 'CrRendererMain' } },
  { name: 'TracingStartedInBrowser', cat: 'disabled-by-default-devtools.timeline', ph: 'I', pid: 1, tid: 2,
    ts: origin - 1000, args: { data: { frames: [{ frame: 'root', processId: 11, url: 'https://example.com/' }] } } },
  { name: 'navigationStart', cat: 'blink.user_timing', ph: 'R', pid: 11, tid: 12, ts: origin,
    args: { frame: 'root', data: { documentLoaderURL: 'https://example.com/' } } },
  ...events,
] })

const nestedTrace = () => trace([
  event('RunTask', -100, 80),
  event('RunTask', 0, 100),
  event('FunctionCall', 1, 80, { functionName: 'outer', url, lineNumber: 1, columnNumber: 3 }),
  event('Layout', 20, 10), event('Paint', 30, 5),
  event('MajorGC', 40, 15), event('V8.GC_MARK_SCOPES', 42, 3),
  event('RunTask', 120, 0, {}, { ph: 'B' }),
  event('FunctionCall', 125, 20, { functionName: 'handler', url, lineNumber: 6, columnNumber: 2 }),
  event('Layout', 150, 0, {}, { ph: 'B' }), event('Layout', 160, 0, {}, { ph: 'E' }),
  event('RunTask', 180, 0, {}, { ph: 'E' }),
  event('RunTask', 0, 150, {}, { tid: 13 }),
  event('FunctionCall', 1, 140, { functionName: 'workerOnly', url }, { tid: 13 }),
  event('RunTask', 0, 160, {}, { pid: 21, tid: 22 }),
])

test('navigation statistics select the renderer main thread and sum exclusive times once', async () => {
  const result = await summarizePerformanceTrace(nestedTrace())
  assert.equal(result.version, 1)
  assert.equal(result.scope, 'navigation')
  assert.equal(result.duration, 180)
  assert.equal(result.mainThreadTime, 160)
  assert.equal(result.scriptingTime, 70)
  assert.equal(result.renderingTime, 20)
  assert.equal(result.paintingTime, 5)
  assert.equal(result.gcTime, 15)
  assert.equal(result.gcCount, 1)
  assert.equal(result.layoutCount, 2)
  assert.equal(result.paintCount, 1)
  assert.equal(result.longTaskCount, 2)
  assert.equal(result.longTaskTime, 160)
  assert.equal(result.maxTaskDuration, 100)
  assert.equal(result.blockingTime, 60)
  assert.deepEqual(result.gcEvents, [{ name: 'MajorGC', startTime: 40, duration: 15 }])
})

test('FunctionCall fallback reports observed functions and converts trace positions to zero-based CDP positions', async () => {
  const result = await summarizePerformanceTrace(nestedTrace())
  assert.equal(result.functionTiming, 'trace-events')
  assert.deepEqual(result.topFunctions.map((f) => [f.functionName, f.selfTime, f.totalTime, f.calls]), [
    ['outer', 50, 80, 1], ['handler', 20, 20, 1],
  ])
  assert.equal(result.topFunctions[0].url, url)
  assert.equal(result.topFunctions[0].lineNumber, 0)
  assert.equal(result.topFunctions[0].columnNumber, 2)
  assert.ok(result.notes.some((note) => note.includes('FunctionCall')))
})

function profileEvents({ pid = 11, tid = 12, id = 'profile', name = 'outerSampled', sampleNode = 2 } = {}) {
  return [
    event('Profile', 0, 0, { startTime: origin }, { ph: 'P', cat: 'disabled-by-default-v8.cpu_profiler', pid, tid, id }),
    event('ProfileChunk', 40, 0, { cpuProfile: { nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', scriptId: '0' } },
      { id: 2, parent: 1, callFrame: { functionName: name, url, scriptId: '1', lineNumber: 0, columnNumber: 2 } },
      { id: 3, parent: 2, callFrame: { functionName: 'innerSampled', url, scriptId: '1', lineNumber: 4, columnNumber: 6 } },
    ], samples: [sampleNode, 3, 3, 2] }, timeDeltas: [10000, 10000, 10000, 10000] },
    { ph: 'P', cat: 'disabled-by-default-v8.cpu_profiler', pid, tid: 99, id }),
  ]
}

test('CPU samples supply exclusive function hotspots without mixing worker profiles or traced calls', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', 0, 80), event('FunctionCall', 1, 60, { functionName: 'rawEventOnly', url }),
    ...profileEvents(), ...profileEvents({ tid: 13, id: 'worker-profile', name: 'workerOnly' }),
  ]))
  assert.equal(result.functionTiming, 'cpu-sampling')
  assert.deepEqual(result.topFunctions.map((f) => [f.functionName, f.selfTime, f.totalTime, f.calls]), [
    ['innerSampled', 20, 20, 1], ['outerSampled', 10, 30, 1],
  ])
  assert.equal(result.topFunctions[0].lineNumber, 4)
  assert.equal(result.topFunctions[0].columnNumber, 6)
  assert.ok(result.notes.some((note) => note.includes('并非精确调用次数')))
})

test('invalid CPU samples degrade to genuine trace functions without hiding the timeline', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', 0, 80), event('FunctionCall', 1, 60, { functionName: 'realFunction', url }),
    ...profileEvents({ sampleNode: 999 }),
  ]))
  assert.equal(result.functionTiming, 'trace-events')
  assert.equal(result.topFunctions[0].functionName, 'realFunction')
  assert.ok(result.notes.some((note) => note.includes('CPU 采样无法解析')))
})

test('profile ids from other processes cannot overwrite the main renderer profile', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', 0, 80), ...profileEvents(),
    ...profileEvents({ pid: 21, tid: 22, name: 'otherRenderer' }),
  ]))
  assert.equal(result.functionTiming, 'cpu-sampling')
  assert.ok(result.topFunctions.some((f) => f.functionName === 'outerSampled'))
  assert.ok(result.topFunctions.every((f) => f.functionName !== 'otherRenderer'))
})

test('CPU parsing preserves original arrays and uses translated Profile timestamps', async () => {
  const events = profileEvents()
  events[0].args.data.startTime = 999_000_000_000
  events[0].args.data.cpuProfile = {
    nodes: [{ id: 1, callFrame: { functionName: '(root)', url: '', scriptId: '0' } }],
    samples: [],
  }
  events[1].args.data.cpuProfile.nodes.shift()
  const input = trace([event('RunTask', 0, 80), ...events])
  const before = structuredClone(input)
  const result = await summarizePerformanceTrace(input)
  assert.equal(result.functionTiming, 'cpu-sampling')
  assert.deepEqual(input, before)
  assert.deepEqual(await summarizePerformanceTrace(input), result)
})

test('malformed CPU payloads cannot discard otherwise usable main-thread statistics', async () => {
  const malformed = profileEvents()
  malformed[1].args.data.timeDeltas = {}
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', 0, 80), event('FunctionCall', 1, 60, { functionName: 'realFunction', url }), ...malformed,
  ]))
  assert.equal(result.functionTiming, 'trace-events')
  assert.equal(result.mainThreadTime, 80)
  assert.ok(result.notes.some((note) => note.includes('CPU 采样结构无法解析')))
})

test('without samples or function locations the profile says function attribution is unavailable', async () => {
  const result = await summarizePerformanceTrace(trace([event('RunTask', 0, 10)]))
  assert.equal(result.functionTiming, 'unavailable')
  assert.deepEqual(result.topFunctions, [])
  assert.equal(result.longTaskCount, 0)
  assert.equal(result.blockingTime, 0)
  assert.equal(result.gcCount, 0)
  assert.equal(result.gcTime, 0)
})

test('the 50ms threshold is strict and before-navigation tasks do not contribute', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', -100, 90), event('RunTask', 0, 50), event('RunTask', 60, 50.001),
  ]))
  assert.equal(result.mainThreadTime, 100.001)
  assert.equal(result.longTaskCount, 1)
  assert.equal(result.blockingTime, 0.001)
})

test('cross-navigation tasks are clipped for self time and excluded from complete long-task counts', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', -20, 80), event('FunctionCall', 10, 20, { functionName: 'inRange', url }),
  ]))
  assert.equal(result.mainThreadTime, 60)
  assert.equal(result.scriptingTime, 20)
  assert.equal(result.longTaskCount, 0)
  assert.equal(result.blockingTime, 0)
})

test('unbounded trace tasks are identified rather than fabricated as complete long tasks', async () => {
  const result = await summarizePerformanceTrace(trace([
    event('RunTask', 0, 0, {}, { ph: 'B' }),
    event('FunctionCall', 10, 90, { functionName: 'inferredParent', url }),
  ]))
  assert.equal(result.longTaskCount, 0)
  assert.equal(result.mainThreadTime, 100)
  assert.ok(result.notes.some((note) => note.includes('缺少结束事件')))
})

test('detail lists are bounded while complete counts and totals remain intact', async () => {
  const events = []
  for (let i = 0; i < 25; i++) {
    events.push(event('RunTask', i * 100, 80),
      event('FunctionCall', i * 100 + 1, 60, { functionName: `function${i}`, url, lineNumber: i + 1, columnNumber: 1 }),
      event('MinorGC', i * 100 + 65, 5))
  }
  const result = await summarizePerformanceTrace(trace(events))
  assert.equal(result.longTaskCount, 25)
  assert.equal(result.gcCount, 25)
  assert.equal(result.longTasks.length, 20)
  assert.equal(result.gcEvents.length, 20)
  assert.equal(result.topFunctions.length, 20)
  assert.equal(result.longTaskTime, 2000)
  assert.equal(result.gcTime, 125)
})

test('invalid or unidentifiable main-thread traces fail with an actionable error', async () => {
  for (const raw of [null, {}, [], { traceEvents: [] }]) await assert.rejects(summarizePerformanceTrace(raw), /traceEvents/)
  await assert.rejects(summarizePerformanceTrace({ traceEvents: [event('RunTask', 0, 100)] }), /Performance 主线程时间线/)
  await assert.rejects(summarizePerformanceTrace(trace([])), /缺少有效的主线程任务/)
})

test('trace persistence preserves DevTools-compatible data and metadata', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-performance-'))
  try {
    const raw = { ...nestedTrace(), metadata: { source: 'Lighthouse' } }
    const file = path.join(dir, 'performance.trace.json')
    assert.equal(await savePerformanceTrace(raw, file), file)
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), raw)
    const arrayFile = path.join(dir, 'array.trace.json')
    await savePerformanceTrace(raw.traceEvents, arrayFile)
    assert.deepEqual(JSON.parse(await fs.readFile(arrayFile, 'utf8')).traceEvents, raw.traceEvents)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
