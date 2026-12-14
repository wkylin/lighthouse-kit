import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { adviceFor } from '../src/analyze/rules.mjs'
import { CATEGORY_ORDER, RULES, findingsForPage, impactOf, pageFacts } from '../src/analyze/normalize.mjs'

const home = JSON.parse(fs.readFileSync(new URL('./fixtures/home.json', import.meta.url), 'utf8'))

test('evidence-aware advice includes measured values without claiming outcomes', () => {
  const lcp = adviceFor('lcp-discovery-insight', {
    evidence: [{ label: '元素渲染延迟', ms: 1877, selector: 'div.hero > img', generatedPosition: { line: 11, column: 4 } }],
    savings: { lcp: 450, tbt: 0, fcp: 0, cls: 0, bytes: 0 },
  })
  assert.match(lcp, /1877 ms/)
  assert.match(lcp, /元素渲染延迟/)
  assert.match(lcp, /div\.hero > img/)
  assert.match(lcp, /12:5/)
  assert.doesNotMatch(lcp, /已(优化|改善|解决)/)

  const javascript = adviceFor('unused-javascript', {
    evidence: [{ url: 'https://example.test/app.js', bytes: 45126 }],
    savings: { lcp: 450, tbt: 0, fcp: 0, cls: 0, bytes: 95834 },
  })
  assert.match(javascript, /95834 bytes|95834 B|93\.6 KB/)
  assert.match(javascript, /45126 bytes|45126 B|44\.1 KB/)
  assert.match(javascript, /Lighthouse 估计/)
  assert.doesNotMatch(javascript, /本页测得/)
  assert.doesNotMatch(javascript, /已(优化|改善|解决)/)

  const image = adviceFor('image-delivery-insight', {
    evidence: [{ selector: 'img.hero', bytes: 7412 }],
    savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 7412 },
  })
  assert.match(image, /Lighthouse 估计.*可减少/)
  assert.doesNotMatch(image, /可测得/)
})

test('advice falls back when parameter evidence is absent', () => {
  for (const args of [
    { evidence: [], savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 } },
    { evidence: [{ ms: undefined, bytes: undefined }], savings: {} },
  ]) {
    const lcp = adviceFor('lcp-discovery-insight', args)
    const javascript = adviceFor('unused-javascript', args)
    assert.equal(lcp, RULES['lcp-discovery-insight'].advice)
    assert.equal(javascript, RULES['unused-javascript'].advice)
    assert.doesNotMatch(lcp, /undefined|NaN/)
    assert.doesNotMatch(javascript, /undefined|NaN/)
  }
})

test('rules map Lighthouse 13 audit ids to categories', () => {
  const expected = {
    'bootup-time': 'main-thread', 'mainthread-work-breakdown': 'main-thread', 'long-tasks': 'main-thread', 'forced-reflow-insight': 'main-thread',
    'unused-javascript': 'javascript', 'legacy-javascript-insight': 'javascript', 'duplicated-javascript-insight': 'javascript', 'unused-css-rules': 'css',
    'lcp-breakdown-insight': 'lcp', 'lcp-discovery-insight': 'lcp', 'render-blocking-insight': 'render-blocking', 'network-dependency-tree-insight': 'network',
    'document-latency-insight': 'network', 'modern-http-insight': 'network', redirects: 'network', 'image-delivery-insight': 'images', 'cache-insight': 'cache',
    'third-parties-insight': 'third-party', 'non-composited-animations': 'animation', 'cls-culprits-insight': 'layout-shift', 'dom-size-insight': 'dom',
    'font-display-insight': 'fonts', 'bf-cache': 'bfcache', 'viewport-insight': 'viewport',
  }
  for (const [id, cat] of Object.entries(expected)) assert.equal(RULES[id]?.category, cat, id)
  for (const rule of Object.values(RULES)) {
    assert.ok(rule.title && rule.advice, 'every rule has a title and advice')
    assert.ok(CATEGORY_ORDER.includes(rule.category), rule.category)
  }
})

test('home fixture findings', () => {
  const f = findingsForPage(home)
  const ids = f.map((x) => x.id)
  for (const id of ['bootup-time', 'mainthread-work-breakdown', 'unused-javascript', 'render-blocking-insight', 'cache-insight', 'image-delivery-insight', 'bf-cache'])
    assert.ok(ids.includes(id), id)
  for (const id of ['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'speed-index', 'interactive', 'max-potential-fid'])
    assert.ok(!ids.includes(id), `metric ${id} is not a finding`)
  const bootup = f.find((x) => x.id === 'bootup-time')
  assert.equal(bootup.savings.tbt, home.audits['bootup-time'].metricSavings.TBT)
  assert.equal(bootup.group, 'performance')
  assert.equal(bootup.category, 'main-thread')
  assert.equal(bootup.title, RULES['bootup-time'].title)
  assert.equal(bootup.evidence[0].url, home.audits['bootup-time'].details.items[0].url)
  assert.equal(bootup.evidence[0].ms, Math.round(home.audits['bootup-time'].details.items[0].total))
  const unused = f.find((x) => x.id === 'unused-javascript')
  assert.equal(unused.savings.bytes, home.audits['unused-javascript'].details.overallSavingsBytes)
  assert.ok(f.every((x) => x.evidence.length <= 10))
  assert.ok(f.filter((x) => x.group !== 'performance').every((x) => ['accessibility', 'best-practices', 'seo', 'agentic-browsing'].includes(x.group)))
  assert.ok(f.some((x) => x.group === 'agentic-browsing'), 'the failing agentic checks are findings')
})

test('impact weights LCP 25%, TBT 30%, FCP 10% and CLS 25% (CLS counted per 0.001)', () => {
  assert.equal(impactOf({ lcp: 400, tbt: 1000, fcp: 100, cls: 0.1, bytes: 5000 }), 435)
  assert.equal(impactOf({ lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 }), 0)
})

test('audits not in RULES keep the Lighthouse title and fall into category "other"', () => {
  const lhr = {
    categories: { performance: { auditRefs: [{ id: 'made-up-audit', weight: 0, group: 'diagnostics' }] } },
    audits: { 'made-up-audit': { id: 'made-up-audit', title: 'Made up', description: 'Do [this](https://x.test). More text.', score: 0, scoreDisplayMode: 'binary' } },
  }
  const [f] = findingsForPage(lhr)
  assert.equal(f.category, 'other')
  assert.equal(f.title, 'Made up')
  assert.equal(f.advice, 'Do this. More text.')
  assert.deepEqual(f.evidence, [])
})

test('passing, informative and not-applicable audits are not findings', () => {
  const lhr = {
    categories: { performance: { auditRefs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] } },
    audits: {
      a: { id: 'a', title: 'A', score: 0.9, scoreDisplayMode: 'metricSavings' },
      b: { id: 'b', title: 'B', score: 1, scoreDisplayMode: 'informative' },
      c: { id: 'c', title: 'C', score: null, scoreDisplayMode: 'notApplicable' },
      d: { id: 'd', title: 'D', score: 0.89, scoreDisplayMode: 'numeric' },
    },
  }
  assert.deepEqual(findingsForPage(lhr).map((f) => f.id), ['d'])
})

test('findingsForPage preserves generated line and column when present', () => {
  const lhr = {
    categories: { performance: { auditRefs: [{ id: 'audit', group: 'diagnostics' }] } },
    audits: { audit: { id: 'audit', score: 0, scoreDisplayMode: 'numeric', details: { type: 'table', items: [
      { url: 'https://example.test/app.js', lineNumber: 2, columnNumber: 5, label: 'script' },
    ] } } },
  }
  assert.deepEqual(findingsForPage(lhr)[0].evidence[0].generatedPosition, { line: 2, column: 5 })
})

test('source-only line and column evidence is retained and used by advice', () => {
  const lhr = {
    categories: { performance: { auditRefs: [{ id: 'forced-reflow-insight', group: 'diagnostics' }] } },
    audits: { 'forced-reflow-insight': { id: 'forced-reflow-insight', score: 0, scoreDisplayMode: 'numeric', details: { type: 'table', items: [
      { lineNumber: 11, columnNumber: 4 },
    ] } } },
  }
  const [finding] = findingsForPage(lhr)
  assert.deepEqual(finding.evidence, [{ generatedPosition: { line: 11, column: 4 } }])
  assert.match(finding.advice, /生成文件位置 12:5/)
})

test('findingsForPage normalizes sourceLocation evidence', () => {
  const lhr = {
    categories: { performance: { auditRefs: [{ id: 'forced-reflow-insight', group: 'diagnostics' }] } },
    audits: { 'forced-reflow-insight': { id: 'forced-reflow-insight', score: 0, scoreDisplayMode: 'numeric', details: { type: 'table', items: [
      { sourceLocation: { file: 'src/app.js', line: 12, column: 3, name: 'renderList' } },
    ] } } },
  }
  const [finding] = findingsForPage(lhr)
  assert.deepEqual(finding.evidence[0].sourceLocation, { file: 'src/app.js', line: 12, column: 3, name: 'renderList' })
  assert.match(finding.advice, /src\/app\.js:12:3/)
})

test('source evidence without a valid generated position remains file-only', () => {
  const rows = [
    { url: 'https://example.test/app.js', label: 'missing' },
    { url: 'https://example.test/app.js', lineNumber: -1, columnNumber: 0, label: 'negative line' },
    { url: 'https://example.test/app.js', lineNumber: 1.5, columnNumber: 0, label: 'fractional line' },
    { url: 'https://example.test/app.js', lineNumber: 1, columnNumber: -1, label: 'negative column' },
    { url: 'https://example.test/app.js', lineNumber: 1, label: 'missing column' },
  ]
  for (const row of rows) {
    const lhr = {
      categories: { performance: { auditRefs: [{ id: 'audit', group: 'diagnostics' }] } },
      audits: { audit: { id: 'audit', score: 0, scoreDisplayMode: 'numeric', details: { type: 'table', items: [row] } } },
    }
    const evidence = findingsForPage(lhr)[0].evidence[0]
    assert.equal(evidence.url, row.url)
    assert.equal(evidence.generatedPosition, undefined, row.label)
  }
})

test('page facts: LCP element selector and phases from lcp-breakdown-insight, top 5 scripts from bootup-time', () => {
  const p = pageFacts(home)
  assert.equal(p.lcpElement.selector, 'div#bsp > p.bsp__line > span')
  assert.deepEqual(p.lcpPhases.map((x) => x.phase), ['timeToFirstByte', 'elementRenderDelay'])
  assert.equal(p.lcpPhases[1].ms, Math.round(home.audits['lcp-breakdown-insight'].details.items[0].items[1].duration))
  assert.equal(p.topScripts.length, 5)
  assert.ok(p.topScripts[0].ms >= p.topScripts[4].ms)
  assert.equal(p.topScripts[0].source, null)
})

test('page facts are empty, not broken, when the report lacks those audits', () => {
  assert.deepEqual(pageFacts({ audits: {} }), { lcpElement: null, lcpPhases: [], topScripts: [] })
})

test('placeholder LCP matching requires a complete configured ID or class token', async () => {
  const { isPlaceholderLcp } = await import('../src/analyze/normalize.mjs')
  assert.equal(isPlaceholderLcp('div#bsp > p.bsp__line > span', ['#bsp']), true)
  assert.equal(isPlaceholderLcp('div#bsp2 > span', ['#bsp']), false)
  assert.equal(isPlaceholderLcp('div.hero > p', ['#bsp']), false)
  assert.equal(isPlaceholderLcp('', ['#bsp']), null)
  assert.equal(isPlaceholderLcp('div#bsp', []), null)
  assert.equal(isPlaceholderLcp('div.loading > span', ['.loading']), true)
})
