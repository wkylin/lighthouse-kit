import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ConfigError, normalizeConfig } from '../src/config.mjs'
import { compareHeapObjects, heapObjectIndex } from '../src/profiling/heap.mjs'
import { collectScenarios, timingBreakdown } from '../src/scenarios/index.mjs'
import { restoreRunScenarios, scenarioSummariesForPage } from '../src/scenarios/summary.mjs'

const norm = (scenarios) => normalizeConfig({ serve: { url: 'https://x.test' }, scenarios }, '/p', null)
const run = async () => {}
const result = (inp, extra = {}) => ({ name: 'preview', repeat: 3, definitionHash: 'abc', memoryRequested: true,
  interaction: { inp, tbt: 0, cls: 0, settings: { throttlingMethod: 'devtools' } }, memory: null, errors: [], ...extra })

test('scenarios default to a keyboard focus probe and A/B/C memory with explicit opt-outs', () => {
  const [defaultScenario] = norm().scenarios
  assert.equal(defaultScenario.name, 'keyboard-focus')
  assert.equal(defaultScenario.scope, 'keyboard-focus')
  assert.equal(defaultScenario.repeat, 3)
  assert.equal(defaultScenario.memory, true)
  assert.equal(typeof defaultScenario.run, 'function')
  assert.deepEqual(norm(true).scenarios, norm().scenarios)
  assert.deepEqual(norm(false).scenarios, [])
  assert.deepEqual(norm([]).scenarios, [])
  assert.equal(norm([{ name: 'preview', run }]).scenarios[0].memory, true)
  assert.equal(norm([{ name: 'preview', run, memory: false }]).scenarios[0].memory, false)
})

test('scenarios validate callbacks, directory names, pages and budgets', () => {
  const [scenario] = norm([{ name: 'preview', pages: ['/files'], run }]).scenarios
  assert.equal(scenario.run, run)
  assert.equal(scenario.repeat, 3)
  assert.equal(scenario.memory, true)
  assert.equal(scenario.timeoutMs, 60000)
  for (const scenarios of ['true', 1, {}, Array(21).fill({ name: 'x', run }), [null], [{ name: '../escape', run }], [{ name: '.', run }],
    [{ name: 'x' }], [{ name: 'x', run }, { name: 'X', run }], [{ name: 'x', run, pages: [] }], [{ name: 'x', run, pages: ['bad'] }],
    [{ name: 'x', run, memory: 1 }], ...[0, 51, 1.5, NaN].map(repeat => [{ name: 'x', run, repeat }]),
    ...[0, Infinity, 2147483648].map(timeoutMs => [{ name: 'x', run, timeoutMs }])]) assert.throws(() => norm(scenarios), ConfigError)
})

function heap(records) {
  // 字段顺序与 V8 常见格式不同，比较器仍须按 metadata 解码。
  return { snapshot: { node_count: records.length + 1, edge_count: 0, meta: {
    node_fields: ['name', 'edge_count', 'self_size', 'id', 'type', 'detachedness'], node_types: ['string', 'number', 'number', 'number', ['synthetic', 'object', 'string'], 'number'],
    edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [['property'], 'string_or_number', 'node'],
  } }, strings: ['', 'root', ...records.map((row) => row.name)],
  nodes: [1, 0, 0, 1, 0, 0, ...records.flatMap((row, i) => [i + 2, 0, row.size ?? 24, row.id, row.type === 'string' ? 2 : 1, row.detached ? 2 : 0])], edges: [] }
}
const index = (records) => heapObjectIndex(heap(records))
const previews = (count) => Array.from({ length: count }, (_, i) => ({ id: i * 2 + 3, name: 'FilePreview' }))

test('A/B allocations surviving C require continued constructor growth to become retention candidates', () => {
  const comparison = compareHeapObjects(index(previews(1)), index(previews(4)), index(previews(7)))
  assert.equal(comparison.survivorCount, 3)
  assert.equal(comparison.growingCount, 1)
  assert.deepEqual(comparison.growing[0].counts, [1, 4, 7])
  assert.deepEqual(comparison.growing[0].survivorIds, [5, 7, 9])
  assert.deepEqual(comparison.growing[0].selfSizes, [24, 96, 168])
})

test('one-item caching, reclaimed objects, and same-size replacements are not persistent growth', () => {
  for (const [a, b, c] of [
    [[], previews(1), previews(1)],
    [previews(1), previews(4), previews(1)],
    [previews(1), previews(4), [{ id: 101, name: 'FilePreview' }]],
    [previews(1), previews(4), previews(7).map((row) => ({ ...row, id: row.id + 100 }))],
  ]) assert.equal(compareHeapObjects(index(a), index(b), index(c)).growingCount, 0)
  assert.equal(heapObjectIndex(heap([{ id: 3, name: 'PRIVATE STRING', type: 'string' }])).size, 0)
})

test('detached components remain visible when many browser constructor groups grow', () => {
  const records = (count) => [
    ...Array.from({ length: 25 }, (_, group) => Array.from({ length: count + 1 }, (_, i) => ({ id: 101 + group * 20 + i * 2, name: `BrowserBuffer${group}` }))).flat(),
    ...Array.from({ length: count }, (_, i) => ({ id: 3 + i * 2, name: 'Preview', detached: true })),
  ]
  const result = compareHeapObjects(index([]), index(records(1)), index(records(2)))
  assert.equal(result.growingCount, 26)
  assert.equal(result.growing.length, 20)
  assert.equal(result.growing[0].name, 'Preview')
  assert.deepEqual(result.growing[0].detachedCounts, [0, 1, 2])
})

test('INP attribution uses input, processing and next-paint boundaries and preserves missing observations', () => {
  assert.deepEqual(timingBreakdown({ timeStamp: 100, processingStart: 112, processingEnd: 412, duration: 328 }),
    { inputDelay: 12, processingDuration: 300, presentationDelay: 16 })
  assert.equal(timingBreakdown(null), null)
  assert.equal(timingBreakdown({ timeStamp: 1, processingStart: 0, processingEnd: 4, duration: 16 }), null)
  assert.equal(timingBreakdown({ timeStamp: 0, processingStart: 1, processingEnd: NaN, duration: 16 }), null)
})

test('INP attribution includes later click processing in the selected pointer interaction', () => {
  const selected = { timeStamp: 100, processingStart: 112, processingEnd: 114, duration: 328, interactionId: 7, frame: 'main' }
  assert.deepEqual(timingBreakdown(selected, [
    { ...selected, type: 'click', processingStart: 115, processingEnd: 412 },
    { ...selected, interactionId: 0, processingStart: 115, processingEnd: 999 },
    { ...selected, frame: 'other', processingStart: 115, processingEnd: 999 },
  ]), { inputDelay: 12, processingDuration: 300, presentationDelay: 16 })
})

test('scenario aggregation retains unknown INP and actual-run details while excluding failed scans', () => {
  const page = { ok: true, representative: 2, runs: [
    { index: 1, ok: true, scenarios: [result(null)] }, { index: 2, ok: true, scenarios: [result(320)] },
    { index: 3, ok: true, scenarios: [result(280)] }, { index: 4, ok: false, scenarios: [result(0)] },
  ] }
  const [summary] = scenarioSummariesForPage(page)
  assert.equal(summary.inp, 300)
  assert.equal(summary.inpRuns, 2)
  assert.equal(summary.attempts, 3)
  assert.equal(summary.interactionDetail.index, 2)
  assert.equal(scenarioSummariesForPage({ ...page, runs: [page.runs[0]] })[0].inp, null)
  page.runs[2].scenarios[0].definitionHash = 'changed'
  assert.equal(scenarioSummariesForPage(page)[0].compatible, false)
  assert.equal(scenarioSummariesForPage(page)[0].inp, null)
})

test('malformed optional lifecycle records remain unavailable instead of crashing reports', () => {
  const [summary] = scenarioSummariesForPage({ ok: true, runs: [{ index: 1, ok: true,
    scenarios: [result(null, { memory: { checkpoints: { length: 3 }, comparison: { growingCount: 1, growing: [] } } })] }] })
  assert.equal(summary.memoryRuns, 0)
  assert.equal(summary.memoryDetail, null)
})

test('scan abort closes an active scenario context and stops queued work', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-scenario-abort-'))
  const controller = new AbortController()
  let opened = 0
  let closed = 0
  try {
    const browser = { createBrowserContext: async () => { opened++; return {
      newPage: () => { setTimeout(() => controller.abort(new Error('fixture abort')), 5); return new Promise(() => {}) },
      close: async () => { closed++ },
    } } }
    const config = norm([{ name: 'one', run }, { name: 'two', run }])
    const results = await collectScenarios({ browser, config, dir, pagePath: '/', settings: {}, signal: controller.signal })
    assert.equal(opened, 1)
    assert.equal(closed, 1)
    assert.equal(results.length, 1)
    assert.match(results[0].errors[0], /fixture abort/)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('missing scenario fields can be recovered without overriding explicit failures', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-scenario-restore-'))
  try {
    const runDir = path.join(dir, 'pages', 'files', 'run-1')
    await fs.mkdir(runDir, { recursive: true })
    await fs.writeFile(path.join(runDir, 'scenarios.json'), JSON.stringify([result(300)]))
    const page = { ok: true, slug: 'files', runs: [{ index: 1, ok: true }] }
    await restoreRunScenarios(dir, page)
    assert.equal(page.runs[0].scenarios[0].interaction.inp, 300)
    page.runs[0].scenarios = null
    await restoreRunScenarios(dir, page)
    assert.equal(page.runs[0].scenarios, null)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('hanging browser stages time out, close their contexts and do not prevent subsequent scenarios', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-scenario-timeout-'))
  let closed = 0
  try {
    const config = norm([{ name: 'one', run, memory: false, timeoutMs: 15 }, { name: 'two', run, memory: false, timeoutMs: 15 }])
    const browser = { createBrowserContext: async () => ({ newPage: () => new Promise(() => {}), close: async () => { closed++ } }) }
    const results = await collectScenarios({ browser, config, url: 'https://x.test', pagePath: '/', dir, settings: {} })
    assert.equal(results.length, 2)
    assert.equal(closed, 2)
    for (const result of results) {
      assert.equal(result.interaction, null)
      assert.match(result.errors[0], /超时/)
    }
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'scenarios.json'), 'utf8')).length, 2)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('page filters skip inapplicable scenarios without launching browser contexts', async () => {
  const config = norm([{ name: 'files', pages: ['/files'], run }])
  assert.equal(await collectScenarios({ config, pagePath: '/about' }), null)
})
