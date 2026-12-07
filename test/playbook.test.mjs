import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyPlaybook } from '../src/analyze/playbook.mjs'

const finding = (id, {
  impactTotal = 0,
  savings = { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 },
  group = 'performance',
  files = ['src/app.js'],
  pages = ['/'],
} = {}) => ({
  id,
  group,
  impactTotal,
  savings,
  pages,
  evidence: files.map((file) => ({ modules: [{ file, share: 1, thirdParty: false }] })),
})

test('classifyPlaybook assigns each impact-effort quadrant', () => {
  const findings = [
    finding('do-first', { impactTotal: 100 }),
    finding('plan', { impactTotal: 100, files: ['src/a.js', 'src/b.js', 'src/c.js'] }),
    finding('opportunistic', { savings: { lcp: 20, tbt: 0, fcp: 0, cls: 0, bytes: 0 } }),
    finding('defer', {
      savings: { lcp: 0, tbt: 20, fcp: 0, cls: 0, bytes: 0 },
      files: ['src/a.js', 'src/b.js', 'src/c.js'],
    }),
  ]

  const result = classifyPlaybook(findings)

  assert.deepEqual(result.doFirst.map((item) => item.finding.id), ['do-first'])
  assert.deepEqual(result.plan.map((item) => item.finding.id), ['plan'])
  assert.deepEqual(result.opportunistic.map((item) => item.finding.id), ['opportunistic'])
  assert.deepEqual(result.defer.map((item) => item.finding.id), ['defer'])
  assert.deepEqual(result.unclassified, [])
  assert.deepEqual(
    [result.doFirst[0].impact, result.doFirst[0].effort],
    ['high', 'low'],
  )
  assert.deepEqual(
    [result.plan[0].impact, result.plan[0].effort],
    ['high', 'high'],
  )
  assert.deepEqual(
    [result.opportunistic[0].impact, result.opportunistic[0].effort],
    ['low', 'low'],
  )
  assert.deepEqual(
    [result.defer[0].impact, result.defer[0].effort],
    ['low', 'high'],
  )
  for (const list of [result.doFirst, result.plan, result.opportunistic, result.defer]) {
    assert.ok(list.every((item) => item.reasons.length >= 2))
  }
})

test('third-party-only evidence is high effort', () => {
  const thirdParty = finding('third-party', { impactTotal: 100 })
  thirdParty.evidence = [{ modules: [{ file: 'vue (node_modules)', share: 1, thirdParty: true }] }]

  const result = classifyPlaybook([thirdParty])

  assert.equal(result.plan.length, 1)
  assert.equal(result.plan[0].effort, 'high')
  assert.match(result.plan[0].reasons[1], /third-party code only/)
})

test('third-party-only evidence detects node_modules paths without explicit flags', () => {
  const modulePath = finding('module-path', { impactTotal: 100 })
  modulePath.evidence = [{ modules: [{ file: '/workspace/app/node_modules/pkg/index.js', share: 1 }] }]
  const sourcePath = finding('source-path', { impactTotal: 100 })
  sourcePath.evidence = [{ source: { file: 'node_modules/pkg/index.js', share: 1 } }]

  const result = classifyPlaybook([modulePath, sourcePath])

  assert.deepEqual(result.plan.map((item) => item.finding.id), ['module-path', 'source-path'])
  assert.deepEqual(result.doFirst, [])
  assert.ok(result.plan.every((item) => item.effort === 'high'))
})

test('unknown effort is unclassified', () => {
  const noSource = finding('no-source', { impactTotal: 100 })
  noSource.evidence = [{ label: 'legacy evidence without source metadata' }]

  const result = classifyPlaybook([noSource])

  assert.deepEqual(result.unclassified.map(({ finding: row }) => row.id), ['no-source'])
  assert.match(result.unclassified[0].reason, /effort evidence is unknown/)
  assert.equal(result.unclassified[0].impact, 'high')
  assert.equal(result.unclassified[0].effort, null)
})

test('non-performance findings stay outside performance quadrants', () => {
  const result = classifyPlaybook([
    finding('accessibility', { group: 'accessibility', impactTotal: 100 }),
  ])

  assert.deepEqual(result.doFirst, [])
  assert.deepEqual(result.plan, [])
  assert.deepEqual(result.opportunistic, [])
  assert.deepEqual(result.defer, [])
  assert.equal(result.unclassified[0].finding.id, 'accessibility')
  assert.equal(result.unclassified[0].impact, null)
})

test('impact thresholds use impactTotal, estimated byte savings, and non-zero savings', () => {
  const result = classifyPlaybook([
    finding('impact-total-boundary', { impactTotal: 100 }),
    finding('bytes-boundary', {
      savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 102400 },
    }),
    finding('below-bytes-boundary', {
      savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 102399 },
    }),
    finding('no-impact', { savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 } }),
  ])

  assert.deepEqual(
    result.doFirst.map((item) => [item.finding.id, item.impact]),
    [['impact-total-boundary', 'high'], ['bytes-boundary', 'high']],
  )
  assert.deepEqual(
    result.opportunistic.map((item) => [item.finding.id, item.impact]),
    [['below-bytes-boundary', 'low']],
  )
  assert.deepEqual(result.plan, [])
  assert.deepEqual(result.unclassified.map(({ finding: row }) => row.id), ['no-impact'])
})

test('each quadrant sorts by impact total, savings bytes, page count, then id', () => {
  const tied = { savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 102400 } }
  const result = classifyPlaybook([
    finding('impact-first', { ...tied, impactTotal: 101 }),
    finding('bytes-first', { ...tied, impactTotal: 100, savings: { ...tied.savings, bytes: 204800 } }),
    finding('pages-first', { ...tied, impactTotal: 100, pages: ['/a', '/b'] }),
    finding('id-b', { ...tied, impactTotal: 100 }),
    finding('id-a', { ...tied, impactTotal: 100 }),
  ])

  assert.deepEqual(result.doFirst.map((item) => item.finding.id), [
    'impact-first', 'bytes-first', 'pages-first', 'id-a', 'id-b',
  ])
})
