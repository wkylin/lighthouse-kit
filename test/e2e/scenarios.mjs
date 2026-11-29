import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { normalizeConfig } from '../../src/config.mjs'
import { createRound } from '../../src/round.mjs'
import { scanRound } from '../../src/scan.mjs'
import { analyzeRound } from '../../src/analyze/index.mjs'
import { writeDocs } from '../../src/docs/index.mjs'
import { writeIndex } from '../../src/report/index-page.mjs'

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scenario fixture</title></head>
<body><h1>File previews</h1><button id="open">Open preview</button><output id="count">0</output><script>
const mode = location.pathname.slice(1); let cachedPreview; let opens=0;
class FilePreview extends HTMLElement {
  handleKeydown = (event) => { if(event.key === 'Escape') this.remove(); };
  connectedCallback() { window.addEventListener('keydown', this.handleKeydown); }
  disconnectedCallback() { if(mode !== 'leak') window.removeEventListener('keydown', this.handleKeydown); }
}
customElements.define('file-preview', FilePreview);
document.querySelector('#open').addEventListener('click', () => {
  const preview = mode === 'cache' ? (cachedPreview ??= document.createElement('file-preview')) : document.createElement('file-preview');
  preview.textContent='Preview'; document.body.append(preview);
  if(mode === 'leak') { const end=performance.now()+180; while(performance.now()<end){} }
  document.querySelector('#count').textContent=++opens;
});</script></body></html>`

test('real timespans and A/B/C heaps distinguish slow clicks, listener leaks, cleanup and stable caches', async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html) })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-scenarios-e2e-'))
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const config = normalizeConfig({ serve: { url: origin }, pages: ['/leak', '/clean', '/cache'], categories: ['performance'],
      profiling: { performance: false, heapSnapshot: false }, scenarios: [{ name: 'preview', repeat: 2,
        run: async ({ page }) => {
          await page.click('#open')
          await (await page.waitForSelector('file-preview')).dispose()
          await page.keyboard.press('Escape')
          await page.waitForSelector('file-preview', { hidden: true })
        } }, { name: 'no-input', pages: ['/clean'], repeat: 1, memory: false, run: async () => {} },
        { name: 'reload', pages: ['/clean'], repeat: 1, memory: false, run: async ({ page }) => { await page.reload() } },
        { name: 'broken', pages: ['/clean'], repeat: 1, memory: false, run: async () => { throw new Error('fixture callback failed') } }],
    }, root, null)
    const round = await createRound(config.outDir, { name: 'scenarios', partial: false, pagesRequested: config.pages })
    const scan = await scanRound({ config, origin, roundDir: round.dir, meta: round.meta, pages: config.pages, log: { info() {} } })
    assert.equal(scan.meta.status, 'complete')
    const observations = []
    for (const page of scan.pages) {
      assert.ok(page.ok, page.error)
      const [scenario] = page.runs[0].scenarios
      assert.deepEqual(scenario.errors, [], page.page)
      assert.equal(scenario.interaction.settings.throttlingMethod, 'devtools')
      assert.equal(scenario.interaction.settings.throttling.cpuSlowdownMultiplier, 4)
      assert.equal(scenario.memory.checkpoints.length, 3)
      const growing = scenario.memory.comparison.growing.filter(row => row.name === '<file-preview>' && row.type === 'native')
      if (page.page === '/leak') {
        assert.ok(scenario.interaction.inp >= 150, JSON.stringify(scenario.interaction))
        assert.ok(scenario.interaction.breakdown.processingDuration >= 150)
        assert.equal(growing.length, 1, JSON.stringify(scenario.memory.comparison))
        assert.equal(scenario.memory.comparison.growing[0].name, '<file-preview>')
        assert.deepEqual(growing[0].counts, [1, 3, 5])
        assert.equal(growing[0].survivorCount, 2)
        assert.ok(scenario.memory.finalHeap.detachedNodes.some(node => node.retainingPath.some(step => step.name === 'V8EventListener')))
      } else {
        assert.equal(growing.length, 0, page.page)
        assert.deepEqual(scenario.memory.checkpoints.map(point => point.detachedNodeCount), page.page === '/clean' ? [0, 0, 0] : [1, 1, 1])
      }
      observations.push({ page: page.page, inp: scenario.interaction.inp, previewGrowth: growing.map(row => row.counts),
        detached: scenario.memory.checkpoints.map(point => point.detachedNodeCount) })
      const dir = path.join(round.dir, 'pages', page.slug, 'run-1')
      for (const file of ['scenarios.json', 'scenarios/preview/interaction/lighthouse.html', 'scenarios/preview/interaction/performance.trace.json',
        ...['A', 'B', 'C'].map(name => `scenarios/preview/memory/${name}.heapsnapshot`)]) assert.ok((await fs.stat(path.join(dir, file))).size > 0, file)
      // 缺少内联字段时 analyze 必须能恢复原始场景摘要。
      delete page.runs[0].scenarios
      await fs.writeFile(path.join(round.dir, 'pages', page.slug, 'summary.json'), JSON.stringify(page))
    }
    const analysis = await analyzeRound(round.dir, config)
    const clean = analysis.pages.find(page => page.page === '/clean').runs[0].scenarios
    assert.equal(clean.find(scenario => scenario.name === 'no-input').interaction.inp, null)
    assert.match(clean.find(scenario => scenario.name === 'reload').errors[0], /替换了页面文档/)
    assert.match(clean.find(scenario => scenario.name === 'broken').errors[0], /fixture callback failed/)
    await writeDocs(round.dir, analysis, config, { baseline: null, trend: [] })
    writeIndex(round.dir, analysis)
    for (const file of ['index.html', 'docs/dev.html', 'docs/lead.html']) {
      const report = await fs.readFile(path.join(round.dir, file), 'utf8')
      for (const text of ['业务交互与生命周期', '实验室 INP', '持续保留候选', '没有可用 INP', 'fixture callback failed'])
        assert.ok(report.includes(text), `${file}: ${text}`)
    }
    console.log('Scenario observations:', JSON.stringify(observations))
  } finally {
    await new Promise(resolve => server.close(resolve))
    if (process.env.LHKIT_KEEP_SCENARIO_FIXTURE) console.log('Scenario fixture retained:', root)
    else await fs.rm(root, { recursive: true, force: true })
  }
})

test('scanning without scenario config records trusted keyboard input and A/B/C heaps by default', async () => {
  let clicks = 0
  let keydowns = 0
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Default probe</title></head>
<body><h1>Default probe</h1><button onclick="fetch('/mutate')">Submit order</button><input aria-label="Name">
<script>document.addEventListener('keydown', event => { if(event.key==='Tab') { fetch('/key'); const end=performance.now()+80; while(performance.now()<end){} } });</script></body></html>`
  const server = http.createServer((req, res) => {
    if (req.url === '/mutate') { clicks++; return res.end('ok') }
    if (req.url === '/key') { keydowns++; return res.end('ok') }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page)
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-default-scenarios-e2e-'))
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const config = normalizeConfig({ serve: { url: origin }, pages: ['/'], categories: ['performance'],
      profiling: { performance: false, heapSnapshot: false } }, root, null)
    const round = await createRound(config.outDir, { name: 'defaults', partial: false, pagesRequested: ['/'] })
    const scan = await scanRound({ config, origin, roundDir: round.dir, meta: round.meta, pages: ['/'], log: { info() {} } })
    assert.ok(scan.pages[0].ok, scan.pages[0].error)
    const [scenario] = scan.pages[0].runs[0].scenarios
    assert.equal(scenario.name, 'keyboard-focus')
    assert.equal(scenario.scope, 'keyboard-focus')
    assert.equal(scenario.memoryRequested, true)
    assert.deepEqual(scenario.errors, [])
    assert.ok(scenario.interaction.inp >= 60, JSON.stringify(scenario.interaction))
    assert.deepEqual(scenario.memory.checkpoints.map(point => point.name), ['A', 'B', 'C'])
    assert.equal(keydowns, 20, '3 interaction cycles plus warmup and two memory rounds each perform forward/backward Tab')
    assert.equal(clicks, 0, 'default focus probe does not activate business buttons')
    const analysis = await analyzeRound(round.dir, config)
    await writeDocs(round.dir, analysis, config, { baseline: null, trend: [] })
    writeIndex(round.dir, analysis)
    for (const file of ['index.html', 'docs/dev.html', 'docs/lead.html']) {
      const report = await fs.readFile(path.join(round.dir, file), 'utf8')
      assert.ok(report.includes('默认场景：自动执行 Tab'))
      assert.ok(report.includes('通用交互后的内存证据'))
    }
    console.log('Default scenario observations:', JSON.stringify({ inp: scenario.interaction.inp, keydowns, clicks, memory: scenario.memory.checkpoints.map(point => point.name) }))
  } finally {
    await new Promise(resolve => server.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})
