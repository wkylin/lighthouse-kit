import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { analyzeRound } from '../src/analyze/index.mjs'
import { renderDevDoc } from '../src/docs/dev.mjs'
import { renderLeadDoc } from '../src/docs/lead.mjs'
import { markdownToHtmlPage } from '../src/docs/html.mjs'
import { writeIndex } from '../src/report/index-page.mjs'
import { makeRound, config } from './helpers.mjs'

test('all reports distinguish unmeasured interactions from navigation scores', async () => {
  const dir = await makeRound()
  try {
    const analysis = await analyzeRound(dir, config)
    const reports = [renderDevDoc(analysis), renderLeadDoc(analysis, { baseline: null, trend: [] }), await fs.readFile(writeIndex(dir, analysis), 'utf8')]
    for (const report of reports) {
      assert.ok(report.includes('不能证明加载后的点击变快'))
      assert.ok(report.includes('本轮未执行适用的业务场景'))
      assert.ok(report.includes('CrUX'))
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('scenario details show one actual run, unknown INP, retention candidates and safe raw evidence links', async () => {
  const dir = await makeRound()
  try {
    const analysis = await analyzeRound(dir, config)
    analysis.pages[0].runs[0].scenarios = [{ name: 'preview', repeat: 3, definitionHash: 'abc', memoryRequested: true, errors: ['fixture <script>alert(1)</script>'],
      interaction: { inp: null, tbt: 0, breakdown: null, warnings: [], settings: { throttlingMethod: 'devtools', throttling: { cpuSlowdownMultiplier: 4 } } },
      memory: { checkpoints: ['A', 'B', 'C'].map((name, i) => ({ name, nodeCount: 100 + i * 3, totalSelfSize: 1024, detachedNodeCount: i * 3 })),
        comparison: { growingCount: 1, survivorCount: 3, growing: [{ name: '<file-preview>', type: 'native', counts: [0, 3, 6], survivorCount: 3, survivorIds: [21, 23, 25] }] },
        finalHeap: { detachedNodes: [] } },
    }]
    const md = renderDevDoc(analysis)
    assert.ok(md.includes('0/1 | – | 0 ms'))
    assert.ok(md.includes('没有可用 INP'))
    assert.ok(md.includes('0 → 3 → 6'))
    assert.ok(md.includes('21、23、25'))
    assert.ok(md.includes('../pages/m/home/run-1/scenarios/preview/memory/C.heapsnapshot'))
    assert.ok(md.includes('第 1 次运行'))
    const html = markdownToHtmlPage(md, 'Scenario report')
    assert.ok(!html.includes('<script>alert(1)</script>'))
    const index = await fs.readFile(writeIndex(dir, analysis), 'utf8')
    assert.ok(index.includes('./pages/m/home/run-1/scenarios/preview/memory/C.heapsnapshot'))
    const lead = renderLeadDoc(analysis, { baseline: null, trend: [] })
    assert.ok(lead.includes('持续保留候选'))
    assert.ok(!lead.includes('C.heapsnapshot'))
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
