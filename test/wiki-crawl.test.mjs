import assert from 'node:assert/strict'
import test from 'node:test'
import { crawlWebsite, isSafeWikiUrl, safeWikiLabel, sampleWikiPage } from '../src/wiki/crawl.mjs'
import { pageCandidate } from '../src/discover.mjs'

test('wiki URL policy retains ordinary navigation while rejecting sensitive or ambiguous values', () => {
  for (const value of ['https://example.test/', 'https://example.test/about', 'https://example.test/list?page=2&lang=en', 'https://example.test/#/settings']) {
    assert.equal(isSafeWikiUrl(value), true, value)
  }
  for (const value of [
    'javascript:alert(1)', 'https://user:secret@example.test/',
    'https://example.test/auth/callback?code=sensitive', 'https://example.test/?token=sensitive',
    'https://example.test/?q=private', 'https://example.test/?page=123456789',
    'https://example.test/#/callback?state=sensitive', 'https://example.test/users/alice%40example.com',
    'https://example.test/phone/254712345678', 'https://example.test/phone/254-712-345-678',
    'https://example.test/?tab=access_token', 'https://example.test/' + 'a'.repeat(40),
  ]) assert.equal(isSafeWikiUrl(value), false, value)
})

test('page sampling reads only visible structural labels and never input values', async () => {
  const element = (tag, text, attributes = {}, hidden = false) => ({
    tagName: tag.toUpperCase(), textContent: text,
    getAttribute(name) { return attributes[name] ?? null },
    closest() { return hidden ? {} : null },
    getClientRects() { return [{}] },
    get value() { throw new Error('input values must never be read') },
  })
  const headings = [element('h1', 'Public heading'), element('h2', 'Private 254712345678'), element('h3', 'Hidden', {}, true)]
  const controls = [element('button', 'Continue'), element('input', '', { 'aria-label': 'Search' }),
    element('button', 'contact alice@example.test'), element('button', 'Hidden', {}, true)]
  let evaluations = 0
  const page = { async evaluate(fn, opts) {
    evaluations++
    const oldDocument = globalThis.document
    const oldComputed = globalThis.getComputedStyle
    globalThis.document = { title: 'Website', querySelectorAll: selector => selector.startsWith('h1') ? headings : controls }
    globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' })
    try { return fn(opts) } finally { globalThis.document = oldDocument; globalThis.getComputedStyle = oldComputed }
  } }
  const sample = await sampleWikiPage(page)
  assert.deepEqual(sample, {
    title: 'Website', headings: [{ level: 1, text: 'Public heading' }],
    controls: [{ type: 'button', label: 'Continue' }, { type: 'input', label: 'Search' }],
    truncated: false, privatePage: false,
  })
  assert.equal(safeWikiLabel('Bearer secret'), '')
  assert.deepEqual(await sampleWikiPage(page, { privatePage: true }), {
    title: '', headings: [], controls: [], truncated: false, privatePage: true,
  })
  assert.equal(evaluations, 1, 'private pages do not read DOM metadata')
})

test('crawl builds links only between observed same-origin pages and suppresses sensitive data', async () => {
  const origin = 'https://example.test'
  const logs = []
  const config = { pages: ['/'], crawl: { maxPages: 10, maxDepth: 2, timeoutMs: 1000 }, beforePage: null }
  let capturedOptions
  const snapshots = {
    '/': { title: 'Home', headings: [{ level: 1, text: 'Welcome' }], controls: [{ type: 'button', label: 'Continue' }], truncated: false },
    '/about': { title: 'About', headings: [], controls: [], truncated: false },
  }
  const page = pagePath => ({ evaluate: async () => snapshots[pagePath] })
  const discover = async opts => {
    capturedOptions = opts
    opts.log.info('do-not-log token=private')
    opts.log.warn('do-not-log token=private')
    for (const value of ['/?token=private', '/login?code=private']) {
      const candidate = pageCandidate(value, origin, origin)
      assert.equal(opts.acceptCandidate(candidate), false)
    }
    assert.equal(opts.allowNavigationUrl(`${origin}/?state=private`), false)
    for (const p of ['/', '/about']) {
      const entry = pageCandidate(p, origin, origin)
      assert.equal(opts.acceptCandidate(entry), true)
      await opts.onPage({
        page: page(p), entry, finalUrl: `${origin}${p}`,
        links: p === '/' ? [`${origin}/about`, `${origin}/too-deep`, `${origin}/?token=private`, 'https://other.test/foreign'] : [`${origin}/`],
      })
    }
    return { origin, pages: ['/', '/about'], visited: 2, limited: true, limitReasons: ['链接深度超过 2'], errors: 1,
      skipped: [{ url: `${origin}/?token=private`, reason: 'sensitive details' }] }
  }
  const result = await crawlWebsite({ config, origin, chromePath: '/unused', discover, log: { info: text => logs.push(text), warn: text => logs.push(text) } })
  assert.deepEqual(result.nodes.map(node => node.id), [`url:${origin}/`, `url:${origin}/about`])
  assert.deepEqual(result.edges.map(edge => [edge.source, edge.target]), [
    [`url:${origin}/`, `url:${origin}/about`], [`url:${origin}/about`, `url:${origin}/`],
  ])
  assert.equal(result.coverage.visited, 2)
  assert.equal(result.coverage.limited, true)
  assert.equal(result.coverage.unresolvedLinks, 1)
  assert.ok(result.coverage.skipped.some(item => item.reason === '隐私规则过滤'))
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.ok(!JSON.stringify(logs).includes('private'))
  assert.equal(typeof capturedOptions.config.beforePage, 'function')
})

test('authenticated or account pages do not expose labels and the original beforePage still runs', async () => {
  const origin = 'https://example.test'
  let hooks = 0
  let evaluated = false
  const config = { pages: ['/account'], crawl: { maxPages: 1, maxDepth: 0, timeoutMs: 1000 },
    beforePage: async () => { hooks++ } }
  const discover = async opts => {
    const url = `${origin}/account`
    await opts.config.beforePage({ page: {}, url, warmup: false })
    const entry = pageCandidate(url, origin, origin)
    await opts.onPage({ page: { evaluate: async () => { evaluated = true; throw new Error('private DOM must not be read') } }, entry, links: [], finalUrl: url })
    return { origin, pages: ['/account'], visited: 1, limited: false, limitReasons: [], errors: 0 }
  }
  const result = await crawlWebsite({ config, origin, discover })
  assert.equal(hooks, 1)
  assert.equal(evaluated, false)
  assert.equal(result.nodes[0].label, '/account')
  assert.deepEqual(result.nodes[0].headings, [])
  assert.deepEqual(result.nodes[0].controls, [])
})

test('same-origin redirects are distinct from links observed on the final page', async () => {
  const origin = 'https://example.test'
  const config = { pages: ['/old'], crawl: { maxPages: 2, maxDepth: 1, timeoutMs: 1000 }, beforePage: null }
  const discover = async opts => {
    const fakePage = { evaluate: async () => ({ title: 'Final page', headings: [], controls: [], truncated: false }) }
    for (const [requested, finalUrl, links] of [
      ['/old', `${origin}/new`, [`${origin}/other`]],
      ['/other', `${origin}/other`, []],
    ]) {
      await opts.onPage({ page: fakePage, entry: pageCandidate(requested, origin, origin), finalUrl, links })
    }
    return { origin, pages: ['/old', '/other'], visited: 2, limited: false, limitReasons: [], errors: 0 }
  }
  const { nodes, edges, coverage } = await crawlWebsite({ config, origin, discover })
  assert.equal(coverage.visited, 2, 'redirect aliases do not count as additional observed pages')
  const old = nodes.find(node => node.path === '/old')
  const target = nodes.find(node => node.path === '/new')
  assert.ok(old.description.includes('/new'))
  assert.deepEqual(old.headings, [])
  assert.equal(target.label, 'Final page')
  assert.ok(edges.some(edge => edge.type === 'redirects' && edge.source === `url:${origin}/old` && edge.target === `url:${origin}/new`))
  assert.ok(edges.some(edge => edge.type === 'links' && edge.source === `url:${origin}/new` && edge.target === `url:${origin}/other`))
  assert.ok(!edges.some(edge => edge.type === 'links' && edge.source === `url:${origin}/old`))
})

test('an aborted wiki crawl never starts discovery', async () => {
  const controller = new AbortController()
  controller.abort()
  let called = false
  await assert.rejects(crawlWebsite({ config: {}, origin: 'https://example.test', signal: controller.signal,
    discover: async () => { called = true } }), { name: 'AbortError' })
  assert.equal(called, false)
})

test('an entry redirect to another origin is rejected without exposing its URL', async () => {
  const origin = 'https://example.test'
  const config = { pages: ['/'], crawl: { maxPages: 1, maxDepth: 0, timeoutMs: 1000 }, beforePage: null }
  const discover = async opts => {
    assert.equal(opts.allowNavigationUrl(`${origin}/`), true)
    assert.equal(opts.allowNavigationUrl('https://outside.test/private?token=secret'), false)
    throw new Error('https://outside.test/private?token=secret')
  }
  await assert.rejects(crawlWebsite({ config, origin, discover }), error => {
    assert.match(error.message, /跨源跳转/)
    assert.ok(!error.message.includes('secret'))
    return true
  })
})
