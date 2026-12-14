import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { findChrome } from '../../src/chrome.mjs'
import { runCli } from '../../src/cli.mjs'
import { normalizeConfig } from '../../src/config.mjs'
import { crawlWebsite } from '../../src/wiki/crawl.mjs'

async function server(t) {
  const routes = new Map()
  const requests = []
  const instance = http.createServer((request, response) => {
    requests.push(request.url)
    const handler = routes.get(new URL(request.url, 'http://localhost').pathname)
    if (!handler) { response.writeHead(404); response.end('Not found'); return }
    if (typeof handler === 'function') return handler(request, response)
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Example</title>${handler}`)
  })
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    instance.closeAllConnections()
    await new Promise(resolve => instance.close(resolve))
  })
  return { origin: `http://127.0.0.1:${instance.address().port}`, routes, requests, listening: () => instance.listening }
}

test('wiki crawler uses actual rendered pages, excludes private URLs and preserves redirects', async t => {
  const site = await server(t)
  const foreign = await server(t)
  const secret = 'do-not-store-private-token'
  site.routes.set('/', `<h1>Home</h1><button>Explore</button>
    <input aria-label="Search" value="private-input-value">
    <a href="/about">About</a><a href="/old">Old</a><a href="/account">Account</a>
    <a href="/private?token=${secret}">Private</a><a href="/logout">Logout</a>
    <a href="${foreign.origin}/away">External</a>`)
  site.routes.set('/about', '<h1>About</h1>')
  site.routes.set('/old', (_request, response) => { response.writeHead(302, { location: '/new' }); response.end() })
  site.routes.set('/new', '<h1>New</h1><a href="/about">About</a>')
  site.routes.set('/account', '<h1>Account private information</h1><button>Private details</button>')
  foreign.routes.set('/away', '<h1>Foreign</h1>')
  const config = normalizeConfig({ serve: { url: site.origin }, crawl: { maxPages: 10, maxDepth: 2, timeoutMs: 5000 } }, process.cwd(), null)
  const logs = []
  const graph = await crawlWebsite({ config, origin: site.origin, chromePath: findChrome(config),
    log: { info: text => logs.push(text), warn: text => logs.push(text) } })
  const paths = graph.nodes.map(node => node.path)
  for (const pathname of ['/', '/about', '/old', '/new', '/account']) assert.ok(paths.includes(pathname), pathname)
  assert.ok(graph.edges.some(edge => edge.type === 'redirects' && edge.source === `url:${site.origin}/old` && edge.target === `url:${site.origin}/new`))
  assert.ok(graph.edges.some(edge => edge.type === 'links' && edge.source === `url:${site.origin}/new` && edge.target === `url:${site.origin}/about`))
  assert.ok(!graph.edges.some(edge => edge.type === 'links' && edge.source === `url:${site.origin}/old`))
  assert.deepEqual(graph.nodes.find(node => node.path === '/account').headings, [])
  assert.ok(graph.nodes.find(node => node.path === '/').headings.some(heading => heading.text === 'Home'))
  assert.ok(graph.nodes.find(node => node.path === '/').controls.some(control => control.label === 'Explore'))
  assert.equal(graph.coverage.limited, true)
  assert.ok(graph.coverage.skipped.some(item => item.reason === '隐私规则过滤'))
  assert.ok(!JSON.stringify(graph).includes(secret))
  assert.ok(!JSON.stringify(graph).includes('private-input-value'))
  assert.ok(!JSON.stringify(graph).includes('Account private information'))
  assert.ok(!JSON.stringify(logs).includes(secret))
  assert.ok(!site.requests.some(request => request.includes(secret) || request.startsWith('/logout')))
  assert.deepEqual(foreign.requests, [])
})

test('combined CLI links a source route to its observed page and leaves the target service running', async t => {
  const site = await server(t)
  site.routes.set('/', '<h1>Public home</h1><a href="/about">About</a>')
  site.routes.set('/about', '<h1>About</h1>')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-wiki-combined-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'src/router'), { recursive: true })
  await fs.mkdir(path.join(root, 'src/pages'), { recursive: true })
  await fs.writeFile(path.join(root, 'src/router/index.js'), "export const routes = [{ path: '/', component: () => import('../pages/Home.vue') }]\n")
  await fs.writeFile(path.join(root, 'src/pages/Home.vue'), '<template><h1>Home</h1></template>')
  const output = path.join(root, 'report')
  const messages = []
  const log = { info: message => messages.push(message), warn: message => messages.push(message), error: message => messages.push(message) }
  const result = await runCli(['wiki', '--source', root, '--url', site.origin, '--output', output, '--max-pages', '5', '--max-depth', '1'],
    { cwd: root, env: { ...process.env, LHKIT_NO_OPEN: '1' }, log })
  assert.equal(result, 0)
  assert.equal(site.listening(), true, 'Wiki must not stop an existing target service')
  const [dir] = await fs.readdir(output)
  for (const file of ['wiki.html', 'wiki.md', 'wiki.json']) await fs.access(path.join(output, dir, file))
  const graph = JSON.parse(await fs.readFile(path.join(output, dir, 'wiki.json'), 'utf8'))
  assert.equal(graph.source.mode, 'combined')
  const route = graph.nodes.find(node => node.provenance === 'source' && node.type === 'route' && node.path === '/')
  const page = graph.nodes.find(node => node.provenance === 'website' && node.type === 'page' && node.path === '/')
  assert.ok(route)
  assert.ok(page)
  assert.ok(graph.edges.some(edge => edge.type === 'same-path' && edge.source === route.id && edge.target === page.id),
    JSON.stringify({ route: route.id, page: page.id, comparisons: graph.edges.filter(edge => edge.type === 'same-path') }))
  assert.ok(messages.some(message => message.includes('Wiki：')))
  assert.ok(!JSON.stringify(graph).includes(root), 'absolute source path is not serialized')
})
