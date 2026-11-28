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

test('real navigation trace and full heap snapshot reach analysis and every report', async () => {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Profiling fixture</title></head><body><h1>Profiling fixture</h1><script src="/app.js"></script></body></html>'
  const script = `function burnCpu() { const end=performance.now()+180;let sum=0;while(performance.now()<end){sum+=Math.sqrt(sum+1)}return sum; }
window.profilingFixture={ values:Array.from({length:10000},(_,i)=>({i})), detachedNodes:Array.from({length:12},()=>{const node=document.createElement('div');node.textContent='retained';document.body.append(node);node.remove();return node}) }; window.profilingFixture.sum=burnCpu();`
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': req.url === '/app.js' ? 'text/javascript' : 'text/html' })
    res.end(req.url === '/app.js' ? script : html)
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-profiling-e2e-'))
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const config = normalizeConfig({ serve: { url: origin }, pages: ['/'], categories: ['performance'], profiling: { heapSnapshot: true } }, root, null)
    const round = await createRound(config.outDir, { name: 'profiling', partial: false, pagesRequested: ['/'] })
    const result = await scanRound({ config, origin, roundDir: round.dir, meta: round.meta, pages: ['/'], log: { info() {} } })
    const page = result.pages[0]
    assert.ok(page.ok, page.error)
    const profile = page.runs[0].profiling
    assert.deepEqual(profile.errors, [])
    assert.ok(profile.performance.mainThreadTime > 0)
    assert.ok(profile.performance.longTaskCount > 0)
    assert.equal(profile.performance.functionTiming, 'cpu-sampling')
    assert.ok(profile.performance.topFunctions.some(fn => fn.url.endsWith('/app.js')))
    assert.ok(profile.heapSnapshot.nodeCount > 0)
    assert.ok(profile.heapSnapshot.detachedNodeCount >= 12)
    assert.ok(profile.heapSnapshot.detachedNodes.some(node => node.pathStatus === 'found'))
    const dir = path.join(round.dir, 'pages', page.slug, 'run-1')
    for (const name of ['performance.trace.json', 'performance.json', 'memory.heapsnapshot', 'heap-summary.json']) assert.ok((await fs.stat(path.join(dir, name))).size > 0, name)
    const trace = JSON.parse(await fs.readFile(path.join(dir, 'performance.trace.json'), 'utf8'))
    assert.ok(trace.traceEvents.length > 0)
    assert.ok(trace.traceEvents.some(event => event.name === 'ProfileChunk'))
    const heap = JSON.parse(await fs.readFile(path.join(dir, 'memory.heapsnapshot'), 'utf8'))
    assert.equal(heap.snapshot.node_count, profile.heapSnapshot.nodeCount)
    const analysis = await analyzeRound(round.dir, config)
    await writeDocs(round.dir, analysis, config, { baseline: null, trend: [] })
    writeIndex(round.dir, analysis)
    assert.equal(analysis.pages[0].median.profiling.heapSnapshot.nodeCount, profile.heapSnapshot.nodeCount)
    for (const name of ['index.html', 'docs/dev.html', 'docs/lead.html']) {
      const output = await fs.readFile(path.join(round.dir, name), 'utf8')
      assert.ok(output.includes('Performance 时间线与 Memory 堆快照'), name)
      if (name !== 'docs/lead.html') assert.ok(output.includes('performance.trace.json') && output.includes('memory.heapsnapshot'), name)
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})
