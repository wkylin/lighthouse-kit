import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { safePublicUrl, safeWikiGraph, writeWikiReport } from '../src/wiki/report.mjs'

function fixture() {
  return {
    version: 1,
    generatedAt: '2026-12-11T12:00:00Z',
    source: { mode: 'website-and-source', origin: 'https://example.test', root: '/private/workspace/project' },
    nodes: [
      { id: 'page:/', type: 'page', label: '首页', url: 'https://example.test/', headings: [{ level: 1, text: '欢迎' }], controls: [{ type: 'button', label: '查看' }] },
      { id: 'route:/login', type: 'route', label: '登录', path: '/login', file: 'src/router/index.ts', line: 42 },
      { id: 'page:/about', type: 'page', label: '关于', url: 'https://example.test/about' },
    ],
    edges: [
      { source: 'page:/', target: 'page:/about', type: 'links', evidence: { label: '关于', file: 'src/App.vue', line: 7 } },
      { source: 'route:/login', target: 'page:/', type: 'renders', evidence: 'src/router/index.ts:42' },
    ],
    coverage: { website: { visited: 2, discovered: 5, limited: true, limitReasons: ['页面上限'] }, source: { routes: 1 }, warnings: ['未登录'] },
  }
}

test('writes independent HTML, Markdown and JSON with all graph relationships', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-wiki-report-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const files = await writeWikiReport(dir, fixture())
  assert.deepEqual(Object.keys(files).sort(), ['html', 'json', 'markdown'])
  const [html, md, json] = await Promise.all([fs.readFile(files.html, 'utf8'), fs.readFile(files.markdown, 'utf8'), fs.readFile(files.json, 'utf8')])
  const result = JSON.parse(json)
  assert.equal(result.nodes.length, 3)
  assert.equal(result.edges.length, 2)
  const ids = new Set(result.nodes.map((node) => node.id))
  assert.ok(result.edges.every((edge) => ids.has(edge.source) && ids.has(edge.target)))
  assert.deepEqual(result.nodes[0].headings, [{ level: 1, text: '欢迎' }])
  assert.deepEqual(result.nodes[0].controls, [{ type: 'button', label: '查看' }])
  assert.equal(result.coverage.website.visited, 2)
  assert.equal(result.coverage.website.limited, true)
  assert.match(md, /页面与功能/)
  assert.match(md, /首页/)
  assert.match(md, /H1 · 欢迎/)
  assert.match(md, /button · 查看/)
  assert.match(md, /src\/router\/index\.ts:42/)
  assert.match(md, /页面上限/)
  assert.match(html, /网站 Wiki 与知识图谱/)
  assert.match(html, /id="wiki-data"/)
  assert.doesNotMatch(html, /href="index\.html"/)
  assert.doesNotMatch(html, /<script[^>]+src=/i)
  const browserJs = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.ok(browserJs)
  assert.doesNotThrow(() => new Function(browserJs))
})

test('escapes hostile page content and omits sensitive values and absolute paths', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-wiki-safety-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const graph = fixture()
  graph.nodes[0].label = '</script><script>window.injected=true</script><img src=x onerror=alert(1)>安全标题'
  graph.nodes[0].description = '/Users/alice/private-project/src/App.vue token=TOKEN_SENTINEL'
  graph.nodes[0].url = 'https://user:password@example.test/dashboard?token=TOKEN_SENTINEL#state=STATE_SENTINEL'
  graph.nodes[0].headings = [{ level: 1, text: '<script>LEAKED</script> 可见标题' }]
  graph.nodes[1].file = '/opt/private/project/src/App.vue'
  graph.nodes[2].url = 'javascript:alert(1)'
  graph.coverage.website.skipped = [{ url: 'https://example.test/login?code=CODE_SENTINEL', reason: '<img src=x onerror=alert(1)>access denied' }]
  graph.coverage.secret = 'SECRET_SENTINEL'
  graph.coverage.source = { root: 'HIDDEN_ROOT', token: 'SECRET_SENTINEL', files: 4 }
  graph.edges[0].evidence = { file: '/Users/alice/private-project/app.vue', text: 'state=STATE_SENTINEL' }

  const files = await writeWikiReport(dir, graph)
  for (const file of Object.values(files)) {
    const text = await fs.readFile(file, 'utf8')
    for (const forbidden of ['TOKEN_SENTINEL', 'STATE_SENTINEL', 'CODE_SENTINEL', 'SECRET_SENTINEL', 'HIDDEN_ROOT', '/private/workspace', '/Users/alice', '/opt/private', 'window.injected', 'onerror=alert', 'javascript:alert']) assert.ok(!text.includes(forbidden), `${path.basename(file)} leaked ${forbidden}`)
  }
  const data = JSON.parse(await fs.readFile(files.json, 'utf8'))
  assert.equal(data.nodes[0].url, 'https://example.test/dashboard')
  assert.equal(data.nodes[1].file, undefined)
  assert.equal(data.nodes[2].url, undefined)
  assert.deepEqual(data.coverage.source, { files: 4 })
  const html = await fs.readFile(files.html, 'utf8')
  assert.equal((html.match(/<script\b/gi) ?? []).length, 2)
})

test('accepts only HTTP destinations and fails closed on invalid graph shapes', () => {
  assert.equal(safePublicUrl('javascript:alert(1)'), '')
  assert.equal(safePublicUrl('file:///Users/person/key'), '')
  assert.equal(safePublicUrl('https://name:pass@example.test/path?state=secret#code=x'), 'https://example.test/path')
  assert.throws(() => safeWikiGraph({ nodes: [], edges: null }), /数据格式/)
  const result = safeWikiGraph({ nodes: [{ id: 'x', type: 'page', label: 'A' }, { id: 'x', type: 'page', label: 'duplicate' }], edges: [{ source: 'x', target: 'missing' }] })
  assert.equal(result.nodes.length, 1)
  assert.equal(result.edges.length, 0)
})

test('preserves safe distinct website routes, optional route parameters, and evidence provenance', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-wiki-routes-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const graph = {
    source: { mode: 'website-and-source' },
    nodes: [
      { id: 'a', type: 'page', label: '/home/list?page=1&token=TOKEN_SENTINEL', path: '/home/list?page=1&token=TOKEN_SENTINEL', url: 'https://example.test/home/list?page=1&token=TOKEN_SENTINEL', provenance: 'website' },
      { id: 'b', type: 'page', label: '/home/list?page=2', path: '/home/list?page=2', url: 'https://example.test/home/list?page=2', provenance: 'website' },
      { id: 'c', type: 'route', label: '/blog/:locale?', path: '/blog/:locale?', file: 'src/router.ts', provenance: 'source', routeKind: 'definition' },
      { id: 'd', type: 'route', label: 'optional nested', path: '/:locale?/posts/:id?', provenance: 'untrusted', routeKind: 'alias' },
      { id: 'e', type: 'route', label: '/target', path: '/target', routeKind: 'redirect-target' },
      { id: 'f', type: 'route', label: '/bad', path: '/bad', routeKind: 'other' },
    ],
    edges: [{ source: 'a', target: 'c', type: 'same-path', provenance: 'comparison', evidence: '路径字符串一致' }],
    coverage: { website: { visited: 2 }, source: { routes: 2 } },
  }
  const files = await writeWikiReport(dir, graph)
  const json = JSON.parse(await fs.readFile(files.json, 'utf8'))
  assert.equal(json.nodes[0].path, '/home/list?page=1')
  assert.equal(json.nodes[0].label, '/home/list?page=1')
  assert.equal(json.nodes[0].url, 'https://example.test/home/list?page=1')
  assert.equal(json.nodes[1].path, '/home/list?page=2')
  assert.equal(json.nodes[2].path, '/blog/:locale?')
  assert.equal(json.nodes[2].label, '/blog/:locale?')
  assert.equal(json.nodes[3].path, '/:locale?/posts/:id?')
  assert.equal(json.nodes[0].provenance, 'website')
  assert.equal(json.nodes[2].provenance, 'source')
  assert.equal(json.nodes[3].provenance, undefined)
  assert.deepEqual(json.nodes.slice(2).map((node) => node.routeKind), ['definition', 'alias', 'redirect-target', undefined])
  assert.equal(json.edges[0].provenance, 'comparison')
  assert.equal(json.edges[0].type, 'same-path')
  const html = await fs.readFile(files.html, 'utf8')
  const md = await fs.readFile(files.markdown, 'utf8')
  assert.match(md, /声明路由/)
  assert.match(md, /别名/)
  assert.match(md, /重定向引用目标/)
  assert.match(html, /路径一致.*需要进一步核实/)
  assert.ok(!html.includes('TOKEN_SENTINEL'))
  assert.equal(safePublicUrl('https://example.test/#/search?page=2&token=TOKEN_SENTINEL'), 'https://example.test/#/search?page=2')
  assert.equal(safePublicUrl('https://example.test/#!/search?tab=all&state=secret'), 'https://example.test/#!/search?tab=all')
  assert.equal(safePublicUrl('https://example.test/#//evil.test/path'), 'https://example.test/')
})
