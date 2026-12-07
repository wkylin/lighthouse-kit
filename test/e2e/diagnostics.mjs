import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import test from 'node:test'
import { findChrome } from '../../src/chrome.mjs'
import { analyzeRound } from '../../src/analyze/index.mjs'
import { writeDiagnostics } from '../../src/report/diagnostics.mjs'
import puppeteer from 'puppeteer-core'
import { config, makeRound } from '../helpers.mjs'

const select = (page, selector, value) => page.$eval(selector, (element, selected) => {
  element.value = selected
  element.dispatchEvent(new Event('change', { bubbles: true }))
}, value)
const fill = (page, selector, value, event = 'input') => page.$eval(selector, (element, nextValue, eventName) => {
  element.value = nextValue
  element.dispatchEvent(new Event(eventName, { bubbles: true }))
}, value, event)
const textOf = (page, selector) => page.$eval(selector, element => element.innerText)
const valueOf = (page, selector) => page.$eval(selector, element => element.value)
const countOf = (page, selector) => page.$$eval(selector, elements => elements.length)
const click = (page, selector) => page.click(selector)

test('diagnostic report filters findings, persists portable status, and provides denied-storage fallbacks', async (t) => {
  const roundDir = await makeRound()
  const analysis = await analyzeRound(roundDir, config)
  analysis.findings = [
    {
      id: 'first-party-bundle', title: 'Reduce the first party bundle', category: 'main-thread', group: 'performance',
      pages: ['/m/home'], impactTotal: 120, savings: { lcp: 0, tbt: 120, fcp: 0, cls: 0, bytes: 0 },
      advice: 'Inspect the route bundle and verify which modules are used.',
      evidence: [{ source: { file: 'src/目录 view.vue', share: 1 }, sourceLocation: { file: 'src/目录 view.vue', line: 5, column: 3 },
        modules: [{ file: 'src/目录 view.vue', share: 1, thirdParty: false }], snippet: 'SOURCE_SENTINEL_SHOULD_NOT_APPEAR' }],
    },
    {
      id: 'a11y-label', title: 'Add an accessible label', category: 'accessibility', group: 'accessibility',
      pages: ['/m/me/about-us'], impactTotal: 0, savings: { lcp: 0, tbt: 0, fcp: 0, cls: 0, bytes: 0 },
      advice: 'Give the control a descriptive accessible name.', evidence: [],
    },
    {
      id: 'small-css', title: 'Remove unused CSS', category: 'unused-css', group: 'performance',
      pages: ['/m/home'], impactTotal: 0, savings: { lcp: 10, tbt: 0, fcp: 0, cls: 0, bytes: 0 },
      advice: 'Remove CSS that is not used by the route.', evidence: [{ source: { file: 'src/app.css', share: 1 } }],
    },
  ]
  const diagnostics = writeDiagnostics(roundDir, analysis, config)
  const requests = []
  const server = http.createServer(async (request, response) => {
    requests.push(request.url)
    if (request.url === '/favicon.ico') { response.writeHead(204); return response.end() }
    if (request.url === '/diagnostics.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(await fs.readFile(diagnostics))
    } else {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  let browser
  t.after(async () => {
    await browser?.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await fs.rm(roundDir, { recursive: true, force: true })
  })

  browser = await puppeteer.launch({ executablePath: findChrome(config), headless: true, args: ['--no-first-run', '--no-default-browser-check'] })
  const url = `http://127.0.0.1:${server.address().port}/diagnostics.html`
  const page = await browser.newPage()
  await page.goto(url, { waitUntil: 'domcontentloaded' })

  await select(page, '#filter-page', '/m/home')
  await select(page, '#filter-category', 'main-thread')
  await select(page, '#filter-impact', 'high')
  await select(page, '#filter-quadrant', 'doFirst')
  await select(page, '#filter-status', 'pending')
  await fill(page, '#filter-search', 'src/目录 view.vue')
  assert.equal(await countOf(page, '#finding-list .finding-row'), 1)
  assert.match(await textOf(page, '#finding-list'), /Reduce the first party bundle/)
  assert.equal(await countOf(page, '#finding-detail details'), 1)
  assert.equal(await page.$eval('#finding-detail details', node => node.open), false)
  await click(page, '#finding-detail details summary')
  assert.equal(await page.$eval('#finding-detail details', node => node.open), true)

  await select(page, '#finding-detail select', 'done')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await fill(page, '#filter-search', 'src/目录 view.vue')
  assert.equal(await valueOf(page, '#finding-detail select'), 'done')
  await click(page, '#export-status')
  const exported = JSON.parse(await valueOf(page, '#status-transfer'))
  assert.equal(exported.statuses['first-party-bundle'], 'done')

  exported.statuses['first-party-bundle'] = 'deferred'
  await fill(page, '#status-transfer', JSON.stringify(exported), 'input')
  await page.evaluate(() => { window.confirm = () => true })
  await click(page, '#import-status')
  assert.equal(await valueOf(page, '#finding-detail select'), 'deferred')

  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }) })
  await click(page, '#finding-detail button.primary')
  const task = await valueOf(page, '#status-transfer')
  assert.match(task, /Inspect the workspace/)
  assert.doesNotMatch(task, /SOURCE_SENTINEL_SHOULD_NOT_APPEAR/)

  await fill(page, '#filter-search', '')
  await select(page, '#filter-page', '')
  await select(page, '#filter-category', '')
  await select(page, '#filter-impact', 'insufficient')
  await select(page, '#filter-quadrant', 'unclassified')
  assert.match(await textOf(page, '#finding-list'), /Add an accessible label/)
  assert.ok(requests.every((request) => request === '/diagnostics.html' || request === '/favicon.ico'), `unexpected report network requests: ${requests}`)
})

test('diagnostic status and task export stay usable when browser storage is denied', async (t) => {
  const roundDir = await makeRound()
  const analysis = await analyzeRound(roundDir, config)
  const diagnostics = writeDiagnostics(roundDir, analysis, config)
  const server = http.createServer(async (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(await fs.readFile(diagnostics))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  let browser
  t.after(async () => {
    await browser?.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await fs.rm(roundDir, { recursive: true, force: true })
  })

  browser = await puppeteer.launch({ executablePath: findChrome(config), headless: true, args: ['--no-first-run', '--no-default-browser-check'] })
  const page = await browser.newPage()
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new Error('storage denied') } })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' })
  assert.match(await textOf(page, '#notice'), /本地存储不可用/)
  await select(page, '#finding-detail select', 'in-progress')
  assert.match(await textOf(page, '#notice'), /只保存在本页/)
  await click(page, '#export-status')
  const exported = JSON.parse(await valueOf(page, '#status-transfer'))
  assert.equal(exported.statuses[analysis.findings[0].id], 'in-progress')
  await click(page, '#finding-detail button.primary')
  assert.match(await textOf(page, '#notice'), /剪贴板不可用/)
  assert.match(await valueOf(page, '#status-transfer'), /Inspect the workspace/)
})
