import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { analyzeRound } from '../src/analyze/index.mjs'
import { classifyPlaybook } from '../src/analyze/playbook.mjs'
import { buildStatusState, filterDiagnosticFindings, parseStatusImport, taskPackage, vscodeUri } from '../src/report/diagnostics-client.mjs'
import { writeDiagnostics } from '../src/report/diagnostics.mjs'
import { config, makeRound } from './helpers.mjs'

const finding = (id, overrides = {}) => ({
  id,
  title: id,
  category: 'performance',
  group: 'performance',
  pages: ['/'],
  impactTotal: 0,
  savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 },
  advice: 'Check the evidence.',
  evidence: [{ source: { file: 'src/app.js', share: 1 } }],
  ...overrides,
})

test('writeDiagnostics creates a self-contained single-file report', async () => {
  const dir = await makeRound()
  const analysis = await analyzeRound(dir, config)
  const file = writeDiagnostics(dir, analysis, config)
  const html = await fs.readFile(file, 'utf8')

  assert.equal(file, path.join(dir, 'diagnostics.html'))
  assert.match(html, /<style>[\s\S]*<\/style>/)
  assert.match(html, /<script type="application\/json" id="diagnostic-data">/)
  assert.match(html, /<script>[\s\S]*<\/script>/)
  assert.doesNotMatch(html, /<script[^>]+src=/i)
  assert.doesNotMatch(html, /<link[^>]+(?:stylesheet|preload)[^>]+href="https?:/i)
  assert.doesNotMatch(html, /(?:src|href)="https?:\/\//i)
  const runtime = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.doesNotThrow(() => new Function(runtime), 'the embedded browser client parses as JavaScript')
})

test('diagnostic report escapes serialized strings and excludes absolute project paths and source snippets', async () => {
  const dir = await makeRound()
  const analysis = await analyzeRound(dir, config)
  analysis.findings[0].title = '</script><script>window.injected = true</script>'
  analysis.findings[0].evidence[0].snippet = 'SOURCE_SENTINEL_SHOULD_NOT_APPEAR'
  const file = writeDiagnostics(dir, analysis, { ...config, root: '/private/workspace/project', apiKey: 'DO_NOT_SERIALIZE' })
  const html = await fs.readFile(file, 'utf8')
  const serialized = html.match(/<script type="application\/json" id="diagnostic-data">([\s\S]*?)<\/script>/)?.[1]
  const payload = JSON.parse(serialized)

  assert.match(html, /\\u003c\/script\\u003e/)
  assert.equal((html.match(/<script\b/gi) ?? []).length, 2)
  assert.doesNotMatch(html, /<script>window\.injected/)
  assert.ok(!path.isAbsolute(payload.projectRootRelativeToRound), 'workspace navigation is relative to the report')
  assert.notEqual(payload.projectRootRelativeToRound, '/private/workspace/project')
  assert.doesNotMatch(html, /DO_NOT_SERIALIZE/)
  assert.doesNotMatch(html, /SOURCE_SENTINEL_SHOULD_NOT_APPEAR/)
})

test('diagnostic filters combine page, category, impact, quadrant, status and search', () => {
  const findings = [
    finding('do-first', { impactTotal: 100, pages: ['/home'], category: 'performance' }),
    finding('opportunistic', { savings: { lcp: 20, tbt: 0, fcp: 0, cls: 0, bytes: 0 }, pages: ['/shop'], category: 'performance' }),
    finding('a11y', { group: 'accessibility', category: 'accessibility', pages: ['/home'], evidence: [] }),
  ]
  const playbook = classifyPlaybook(findings)
  const statuses = { 'do-first': 'done', opportunistic: 'in-progress' }
  const filters = { page: '/home', category: 'performance', impact: 'high', quadrant: 'doFirst', status: 'done', search: 'src/app.js' }

  assert.deepEqual(filterDiagnosticFindings(findings, filters, statuses, playbook).map((row) => row.id), ['do-first'])
  assert.deepEqual(filterDiagnosticFindings(findings, { impact: 'insufficient' }, {}, playbook).map((row) => row.id), ['a11y'])
})

test('status imports validate schema, round identity, and explicit replacement', () => {
  const round = { id: 'round-a', roundKey: 'abc123' }
  const state = buildStatusState(round, { finding: 'done' })

  assert.deepEqual(parseStatusImport(JSON.stringify(state), round, { replace: true }), state)
  assert.throws(() => parseStatusImport(JSON.stringify(state), round), /确认替换/)
  assert.throws(() => parseStatusImport(JSON.stringify(state), { id: 'round-b', roundKey: 'abc123' }, { replace: true }), /轮次身份/)
  assert.throws(() => buildStatusState(round, { finding: 'unknown' }), /状态/)
})

test('VS Code URIs encode local paths and omit unknown positions', () => {
  const reportUrl = 'file:///Users/example/project/.lhkit/runs/r1/diagnostics.html'
  const uri = vscodeUri({ file: 'src/目录 view.vue', line: 12, column: 3 }, reportUrl, '../../../../')

  assert.match(uri, /^vscode:\/\/file\//)
  assert.match(uri, /%20/)
  assert.match(uri, /%E7%9B%AE%E5%BD%95/)
  assert.match(uri, /:12:3$/)
  assert.doesNotMatch(vscodeUri({ file: 'src/view.vue' }, reportUrl, '../../../../'), /:undefined/)
  assert.equal(vscodeUri({ file: 'src/view.vue' }, 'https://example.test/diagnostics.html', '../../../../'), null)
})

test('copied task package contains evidence and advice but never source contents', () => {
  const row = finding('unsafe-copy', {
    title: 'Trim the unused bundle',
    advice: 'Measure the route bundle and remove unused imports.',
    evidence: [{
      label: 'unused bundle evidence',
      source: { file: 'src/app.js', share: 0.8 },
      sourceLocation: { file: 'src/app.js', line: 4, column: 2 },
      modules: [{ file: 'src/app.js', share: 0.8, thirdParty: false }],
      snippet: 'SOURCE_SENTINEL_SHOULD_NOT_APPEAR',
    }],
  })
  const payload = taskPackage(row, { id: 'r1', origin: 'http://localhost:4173', formFactor: 'desktop', scanProfile: 'deep' })
  const json = JSON.stringify(payload)

  assert.equal(payload.finding.id, 'unsafe-copy')
  assert.equal(payload.finding.advice, row.advice)
  assert.equal(payload.round.formFactor, 'desktop')
  assert.equal(payload.round.scanProfile, 'deep')
  assert.match(json, /src\/app\.js/)
  assert.match(json, /inspect the workspace/i)
  assert.doesNotMatch(json, /SOURCE_SENTINEL_SHOULD_NOT_APPEAR/)
})
