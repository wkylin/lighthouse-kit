// Build a bounded, same-origin link graph from the existing rendered-page discovery.
// This collector observes pages only: it never clicks controls or reads input values.
import { discoverPages, pageCandidate } from '../discover.mjs'

const MAX_HEADINGS = 40
const MAX_CONTROLS = 80
const MAX_LABEL = 100
const MAX_EDGES = 20000
const MAX_EXAMINED_ELEMENTS = 2000
// Only low-risk navigation filters are retained. Other query keys may carry
// user data or credentials, so the entire URL is excluded rather than logged.
const SAFE_QUERY_KEYS = new Set(['lang', 'locale', 'page', 'p', 'tab', 'view', 'category', 'sort', 'order'])
const PRIVATE_PATH = /(?:^|\/)(?:account|accounts|profile|settings|wallet|transactions?|payments?|checkout|orders?|users?|auth|login|register)(?:\/|$)/i
const SECRET_TEXT = /(?:bearer\s+|access[_-]?token|refresh[_-]?token|password|passwd|client[_-]?secret|authorization|cookie|session[_-]?id|api[_-]?key)/i
const EMAIL = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i
const PHONE_PATH = /(?:^|\/)\+?(?:\d[().\s-]*){7,}(?:\/|$)/

/** Return false rather than writing sensitive or ambiguous URL data to the wiki. */
export function isSafeWikiUrl(value) {
  let url
  try { url = new URL(value) } catch { return false }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
  let pathname
  try { pathname = decodeURIComponent(url.pathname) } catch { return false }
  if (EMAIL.test(pathname) || SECRET_TEXT.test(pathname) || PHONE_PATH.test(pathname)) return false
  if (pathname.split('/').some(part => /^[a-z\d_-]{32,}$/i.test(part))) return false
  const searches = [url.searchParams]
  if (url.hash.startsWith('#/') || url.hash.startsWith('#!/')) {
    try {
      const hashUrl = new URL(url.hash.replace(/^#!/, '').replace(/^#/, ''), url.origin)
      let hashPath
      try { hashPath = decodeURIComponent(hashUrl.pathname) } catch { return false }
      if (EMAIL.test(hashPath) || SECRET_TEXT.test(hashPath) || PHONE_PATH.test(hashPath)) return false
      if (hashPath.split('/').some(part => /^[a-z\d_-]{32,}$/i.test(part))) return false
      searches.push(hashUrl.searchParams)
    } catch { return false }
  }
  for (const params of searches) for (const [key, value] of params) {
    if (!SAFE_QUERY_KEYS.has(key.toLowerCase()) || !/^[a-z\d_-]{1,24}$/i.test(value) || /\d{7,}/.test(value) || SECRET_TEXT.test(value)) return false
  }
  return true
}

/** Keep brief structural labels only; never collect arbitrary body or field values. */
export function safeWikiLabel(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text || text.length > MAX_LABEL || EMAIL.test(text) || SECRET_TEXT.test(text)) return ''
  if ((text.match(/\d/g) ?? []).length >= 7 || /[€£¥$]/.test(text)) return ''
  return text
}

function privateLocation(value) {
  try {
    const url = new URL(value)
    const hash = url.hash.replace(/^#!/, '').replace(/^#/, '')
    return PRIVATE_PATH.test(decodeURIComponent(url.pathname)) || PRIVATE_PATH.test(decodeURIComponent(hash))
  } catch { return true }
}

/** Collect the visible structural labels of a rendered page, with hard limits. */
export async function sampleWikiPage(page, { privatePage = false } = {}) {
  if (privatePage) return { title: '', headings: [], controls: [], truncated: false, privatePage: true }
  const snapshot = await page.evaluate(({ headingLimit, controlLimit, examinedLimit }) => {
    const visible = element => {
      if (element.closest('[hidden], [aria-hidden="true"], [data-private], [data-sensitive], [contenteditable="true"]')) return false
      const style = getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
    }
    const label = element => element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || ''
    const takeVisible = (selector, limit) => {
      const found = []
      let examined = 0
      let truncated = false
      for (const element of document.querySelectorAll(selector)) {
        if (++examined > examinedLimit) { truncated = true; break }
        if (!visible(element)) continue
        if (found.length >= limit) { truncated = true; break }
        found.push(element)
      }
      return { found, truncated }
    }
    const headings = takeVisible('h1,h2,h3,h4,h5,h6', headingLimit)
    const controls = takeVisible('button,[role="button"],input[type="button"],input[type="submit"],select', controlLimit)
    return {
      title: document.title,
      headings: headings.found.map(element => ({ level: Number(element.tagName.slice(1)), text: label(element) })),
      // Never read input.value, select.value, textarea contents or arbitrary page text.
      controls: controls.found.map(element => ({
        type: element.tagName.toLowerCase(),
        label: element.tagName.toLowerCase() === 'input' || element.tagName.toLowerCase() === 'select'
          ? (element.getAttribute('aria-label') || element.getAttribute('title') || '') : label(element),
      })),
      truncated: headings.truncated || controls.truncated,
    }
  }, { headingLimit: MAX_HEADINGS, controlLimit: MAX_CONTROLS, examinedLimit: MAX_EXAMINED_ELEMENTS })
  return {
    title: safeWikiLabel(snapshot.title),
    headings: (snapshot.headings ?? []).map(item => ({ level: item.level, text: safeWikiLabel(item.text) })).filter(item => item.text),
    controls: (snapshot.controls ?? []).map(item => ({ type: item.type, label: safeWikiLabel(item.label) })).filter(item => item.label),
    truncated: Boolean(snapshot.truncated),
    privatePage: false,
  }
}

/**
 * Discover reachable routes and their observed same-origin links. DOM snapshots are
 * deliberately narrow and do not establish source-code or backend relationships.
 * `discover` exists solely as an injection seam for network-free tests.
 * @returns {Promise<{nodes:object[],edges:object[],coverage:object}>}
 */
export async function crawlWebsite({ config, origin, chromePath, signal, log, startPages, discover = discoverPages }) {
  let requestedOrigin
  try {
    const requested = new URL(origin)
    if (!['http:', 'https:'].includes(requested.protocol) || requested.username || requested.password) throw new Error('invalid')
    requestedOrigin = requested.origin
  } catch { throw new Error('网站入口必须是无凭据的 HTTP/HTTPS 地址') }
  const samples = new Map()
  const redirectTargets = new Map()
  const pending = new Map()
  let privacySkipped = 0
  let observationsTruncated = false
  let unresolvedLinks = 0
  let crossOriginBlocked = 0
  const filteredCandidates = new Set()
  const markFiltered = url => {
    // The value is used only in-memory to avoid counting repeated references.
    if (!filteredCandidates.has(url)) { filteredCandidates.add(url); privacySkipped++ }
    return false
  }
  const allowNavigationUrl = url => {
    let target
    try { target = new URL(url) } catch { return markFiltered(url) }
    if (target.origin !== requestedOrigin) { crossOriginBlocked++; return false }
    return isSafeWikiUrl(url) || markFiltered(url)
  }
  const acceptCandidate = candidate => candidate.url.origin === requestedOrigin &&
    (isSafeWikiUrl(candidate.url.href) || markFiltered(candidate.url.href))
  const beforePage = config.beforePage
  const safeConfig = {
    ...config,
    beforePage: async context => {
      if (!isSafeWikiUrl(context.url)) { markFiltered(context.url); throw new Error('页面地址被隐私规则过滤') }
      if (beforePage) await beforePage(context)
    },
  }
  // Original discovery messages can include full URLs. Never forward them to logs.
  let discoveryWarnings = 0
  const safeLog = { info() {}, warn() { discoveryWarnings++ } }
  const visit = async ({ page, entry, links, finalUrl }) => {
    if (!isSafeWikiUrl(finalUrl)) { markFiltered(finalUrl); return }
    const originOfPage = new URL(finalUrl).origin
    if (originOfPage !== requestedOrigin) { crossOriginBlocked++; return }
    const identity = pageCandidate(entry.url.href, finalUrl, requestedOrigin)
    const actual = pageCandidate(finalUrl, finalUrl, requestedOrigin)
    if (!identity || !actual || !isSafeWikiUrl(identity.key) || !isSafeWikiUrl(actual.key)) return
    // A session hook can expose account-specific content on any path, so omit
    // textual metadata entirely whenever one is configured.
    const privatePage = Boolean(beforePage) || privateLocation(identity.url.href) || privateLocation(finalUrl)
    const sample = await sampleWikiPage(page, { privatePage })
    if (sample.truncated) observationsTruncated = true
    const requestedId = `url:${identity.key}`
    const id = `url:${actual.key}`
    samples.set(id, {
      id, type: 'page', label: sample.title || actual.page || '/',
      url: actual.key, path: actual.page, headings: sample.headings, controls: sample.controls,
    })
    if (id !== requestedId) {
      samples.set(requestedId, {
        id: requestedId, type: 'page', label: identity.page || '/', url: identity.key, path: identity.page,
        description: `访问后重定向至 ${actual.page}；页面内容和链接记录在目标节点。`, headings: [], controls: [],
      })
      redirectTargets.set(requestedId, id)
      pending.set(`${requestedId}\0${id}\0redirects`, {
        source: requestedId, target: id, type: 'redirects', evidence: '请求在同源导航中重定向',
      })
    }
    for (const link of links) {
      const target = pageCandidate(link, finalUrl, requestedOrigin)
      if (!target) continue
      if (!isSafeWikiUrl(target.key)) { markFiltered(target.key); continue }
      const targetId = `url:${target.key}`
      if (targetId === id) continue
      const key = `${id}\0${targetId}\0links`
      if (pending.has(key)) continue
      if (pending.size >= MAX_EDGES) { observationsTruncated = true; continue }
      pending.set(key, { source: id, target: targetId, type: 'links', evidence: '渲染页面中的同源链接' })
    }
  }
  signal?.throwIfAborted()
  log?.info?.('正在发现可访问页面并采集公开结构信息')
  let result
  try {
    result = await discover({
      config: safeConfig, origin: requestedOrigin, chromePath, signal, log: safeLog, startPages,
      acceptCandidate, allowNavigationUrl, onPage: visit,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.name === 'AbortError') throw new DOMException('Wiki 采集已中断', 'AbortError')
    if (crossOriginBlocked) throw new Error('网站入口发生跨源跳转，已停止采集')
    if (privacySkipped) throw new Error('网站入口不可访问或被隐私规则过滤')
    throw new Error('网站页面发现失败，请检查入口、浏览器及网络')
  }
  signal?.throwIfAborted()
  if (result.origin !== requestedOrigin) throw new Error('网站入口发生跨源跳转，已停止采集')
  const permitted = new Set(result.pages.map(pagePath => {
    const candidate = pageCandidate(pagePath, result.origin, result.origin)
    return candidate && isSafeWikiUrl(candidate.key) ? `url:${candidate.key}` : null
  }).filter(Boolean))
  const observedActual = new Set()
  for (const id of permitted) if (samples.has(id)) {
    const actual = redirectTargets.get(id) ?? id
    if (samples.has(actual)) observedActual.add(actual)
  }
  const included = new Set([...permitted, ...observedActual])
  const nodes = [...samples.values()].filter(node => included.has(node.id))
  const ids = new Set(nodes.map(node => node.id))
  const edges = [...pending.values()].filter(edge => {
    const keep = ids.has(edge.source) && ids.has(edge.target)
    if (!keep) unresolvedLinks++
    return keep
  })
  const limitReasons = [...new Set([
    ...(result.limitReasons ?? []),
    ...(privacySkipped ? ['部分网址被隐私规则过滤'] : []),
    ...(crossOriginBlocked ? ['部分跨源跳转被阻止'] : []),
    ...(observationsTruncated ? ['页面结构或关系数量达到上限'] : []),
  ])]
  const errors = Number.isSafeInteger(result.errors) ? result.errors : discoveryWarnings
  return {
    nodes, edges,
    coverage: {
      visited: observedActual.size, discovered: result.visited,
      limited: Boolean(result.limited || privacySkipped || crossOriginBlocked || observationsTruncated),
      limitReasons, errors,
      skipped: [
        ...(privacySkipped ? [{ reason: '隐私规则过滤', count: privacySkipped }] : []),
        ...(crossOriginBlocked ? [{ reason: '跨源跳转被阻止', count: crossOriginBlocked }] : []),
        ...(errors ? [{ reason: '页面或 sitemap 访问/采集失败', count: errors }] : []),
      ],
      unresolvedLinks,
    },
  }
}
