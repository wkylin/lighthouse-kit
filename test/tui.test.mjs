import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { classifyPlaybook } from '../src/analyze/playbook.mjs'
import { ConfigError } from '../src/config.mjs'
import { renderTui } from '../src/tui/render.mjs'
import { runTui } from '../src/tui/index.mjs'

const finding = (id, impactTotal, page = '/home', file = 'src/app.js') => ({
  id, title: id, category: 'main-thread', group: 'performance', pages: [page], impactTotal,
  savings: { lcp: 0, tbt: impactTotal, fcp: 0, cls: 0, bytes: 0 },
  evidence: [{ source: { file } }], advice: `Advice for ${id}.`,
})

function analysisFixture() {
  const findings = [finding('first', 120), finding('second', 110, '/about', 'src/other.js')]
  return {
    round: { id: 'round-1', name: 'review', origin: 'https://example.test', formFactor: 'desktop', scanProfile: 'deep', runs: 2 },
    pages: [
      { page: '/home', ok: true, slug: 'home', representative: 1, median: { scores: { perf: 70 }, metrics: { lcp: 2500 } } },
      { page: '/about', ok: true, slug: 'about', representative: 1, median: { scores: { perf: 60 }, metrics: { lcp: 3000 } } },
      { page: '/failed', ok: false, slug: 'failed', error: 'navigation timeout', representative: null },
    ],
    findings,
  }
}

function terminal() {
  const input = new PassThrough()
  const output = new PassThrough()
  input.isTTY = true
  output.isTTY = true
  input.rawModes = []
  input.setRawMode = (enabled) => { input.rawModes.push(enabled) }
  const writes = []
  output.on('data', (chunk) => writes.push(chunk.toString()))
  return { input, output, writes }
}

test('renderTui shows round profile, pages, shared quadrants and classifier reasons', () => {
  const analysis = analysisFixture()
  const playbook = classifyPlaybook(analysis.findings)
  const rendered = renderTui(analysis, playbook)
  const playbookView = renderTui(analysis, playbook, { section: 'playbook' })

  for (const value of ['review', 'https://example.test', 'desktop', 'deep', '/failed', '先处理', '安排计划', '顺手处理', '暂缓'])
    assert.ok(rendered.includes(value), value)
  assert.ok(rendered.includes('当前选中页面：✓ /home'))
  assert.ok(playbookView.includes('impactTotal 120 >= 100'))
  assert.ok(playbookView.includes('distinct first-party source file'))
})

test('renderTui handles no findings and failed pages', () => {
  const analysis = analysisFixture()
  analysis.findings = []
  const rendered = renderTui(analysis, classifyPlaybook([]), { section: 'pages' })

  assert.ok(rendered.includes('/failed'))
  assert.ok(rendered.includes('navigation timeout'))
  assert.ok(rendered.includes('没有问题'))
})

test('tui navigation clamps at list boundaries', async () => {
  const { input, output, writes } = terminal()
  const analysis = analysisFixture()
  const done = runTui({ analysis, playbook: classifyPlaybook(analysis.findings), roundDir: '/tmp/round', input, output, open: async () => {} })
  input.write('\t\tjjjjjjq')
  await done
  const finalFrame = writes.join('').split('\x1b[2J\x1b[H').at(-1).split('\x1b[?25h')[0]

  assert.match(finalFrame, /> \[先处理\] second/)
  assert.doesNotMatch(finalFrame, /> \[未分类\]/)
  assert.deepEqual(input.rawModes, [true, false])
})

test('tui opens selected finding report or developer fallback', async (t) => {
  const roundDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-tui-'))
  t.after(() => fs.rm(roundDir, { recursive: true, force: true }))
  const analysis = analysisFixture()
  const playbook = classifyPlaybook(analysis.findings)
  const report = path.join(roundDir, 'pages/home/run-1/lighthouse.html')
  await fs.mkdir(path.dirname(report), { recursive: true })
  await fs.writeFile(report, '<html></html>')
  await fs.mkdir(path.join(roundDir, 'docs'), { recursive: true })
  await fs.writeFile(path.join(roundDir, 'docs/dev.html'), '<html></html>')
  const first = terminal()
  const opened = []
  const done = runTui({ analysis, playbook, roundDir, input: first.input, output: first.output, open: async (file) => opened.push(file) })
  first.input.write('\t\toq')
  await done
  assert.deepEqual(opened, [report])

  await fs.rm(report)
  const second = terminal()
  const fallback = []
  const secondDone = runTui({ analysis, playbook, roundDir, input: second.input, output: second.output, open: async (file) => fallback.push(file) })
  second.input.write('\t\toq')
  await secondDone
  assert.deepEqual(fallback, [path.join(roundDir, 'docs/dev.html')])
})

test('tui overview shows the selected page and Enter opens its report', async (t) => {
  const roundDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-tui-overview-'))
  t.after(() => fs.rm(roundDir, { recursive: true, force: true }))
  const report = path.join(roundDir, 'pages/about/run-1/lighthouse.html')
  await fs.mkdir(path.dirname(report), { recursive: true })
  await fs.writeFile(report, '<html></html>')
  const { input, output, writes } = terminal()
  const opened = []
  const done = runTui({ analysis: analysisFixture(), playbook: classifyPlaybook(analysisFixture().findings), roundDir, input, output, open: async (file) => opened.push(file) })
  input.write('j\rq')
  await done

  assert.deepEqual(opened, [report])
  assert.ok(writes.some((frame) => frame.includes('当前选中页面：✓ /about')))
})

test('tui rejects non-tty input cleanly', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  await assert.rejects(runTui({ analysis: analysisFixture(), playbook: classifyPlaybook(analysisFixture().findings), roundDir: '/tmp/round', input, output }),
    (error) => error instanceof ConfigError && /TTY|preview/.test(error.message))
  assert.equal(output.read()?.toString() ?? '', '')
})

test('tui restores terminal state on EOF and when opening a report fails', async (t) => {
  const { input, output, writes } = terminal()
  const analysis = analysisFixture()
  const done = runTui({ analysis, playbook: classifyPlaybook(analysis.findings), roundDir: '/tmp/round', input, output,
    open: async () => { throw new Error('open failed') } })
  input.write('\t\to')
  input.end()
  await done
  assert.match(writes.join(''), /\x1b\[\?25l/)
  assert.match(writes.at(-1), /\x1b\[\?25h/)
  assert.deepEqual(input.rawModes, [true, false])
})

test('tui restores terminal state on Ctrl+C', async () => {
  const { input, output, writes } = terminal()
  const done = runTui({ analysis: analysisFixture(), playbook: classifyPlaybook(analysisFixture().findings), roundDir: '/tmp/round', input, output })
  input.write('\u0003')
  await done

  assert.deepEqual(input.rawModes, [true, false])
  assert.match(writes.at(-1), /\x1b\[\?25h/)
})
