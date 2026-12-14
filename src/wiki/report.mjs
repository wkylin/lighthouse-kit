import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { wikiClientScript } from './report-client.mjs'

const sensitiveKey = /(?:^|[_-])(token|secret|password|passwd|authorization|cookie|session|state|nonce|code|phone|email|credential|api[_-]?key)(?:$|[_-])/i
const localPath = /(?:[A-Za-z]:[\\/]|(?<![:/A-Za-z0-9])\/(?:Users|home|private|tmp|var|workspace|opt|etc|root|mnt)\/)[^\s<>"']+/g
const queryKeys = new Set(['lang', 'locale', 'page', 'p', 'tab', 'view', 'category', 'sort', 'order'])
const provenanceTypes = new Set(['source', 'website', 'comparison'])
const toOpaqueId = (id) => `n-${crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 24)}`

function safeQuery(query) {
  const safe = new URLSearchParams()
  for (const [key, value] of query) {
    if (queryKeys.has(key) && /^[A-Za-z0-9._~-]{1,40}$/.test(value)) safe.append(key, value)
  }
  return safe.toString()
}

function safeHash(hash) {
  if (!/^#!?\//.test(hash)) return ''
  const bang = hash.startsWith('#!/')
  try {
    const route = new URL(hash.slice(bang ? 2 : 1), 'https://wiki.invalid')
    if (route.origin !== 'https://wiki.invalid' || route.hash) return ''
    const query = safeQuery(route.searchParams)
    return `${bang ? '#!' : '#'}${redactSegments(route.pathname)}${query ? `?${query}` : ''}`
  } catch { return '' }
}

/** Retain only http(s), safe navigation parameters, and hash routes. */
export function safePublicUrl(value) {
  if (typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return ''
    url.username = ''
    url.password = ''
    url.search = safeQuery(url.searchParams)
    url.hash = safeHash(url.hash)
    url.pathname = redactSegments(url.pathname)
    return url.href
  } catch { return '' }
}

function redactSegments(value) {
  return value.split('/').map((part) => /^[A-Za-z0-9_-]{32,}$/.test(part) ? '[redacted]' : part).join('/')
}

function plainText(value, limit = 280) {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/https?:\/\/[^\s<>"']+/gi, (url) => safePublicUrl(url) || '[链接已隐藏]')
    .replace(localPath, '[本机路径已隐藏]')
    .replace(/\b(?:token|secret|password|authorization|cookie|session|state|nonce|code|credential|api[_-]?key)\s*[:=]\s*[^\s,;&]+/gi, '[敏感信息已隐藏]')
    .replace(/\b[A-Za-z0-9_-]{32,}(?:\.[A-Za-z0-9_-]{16,})*\b/g, '[敏感信息已隐藏]')
    .replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function safeSourceFile(value) {
  if (typeof value !== 'string' || !value) return ''
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return ''
  if (path.isAbsolute(value) || path.win32.isAbsolute(value)) return ''
  const trimmed = value.split(/[?#]/, 1)[0].replace(/\\/g, '/')
  if (trimmed.split('/').includes('..')) return ''
  return plainText(redactSegments(trimmed), 500)
}

function safeRoutePattern(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[<>\u0000-\u001f\\]/.test(value)) return ''
  let result = ''
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '#') break
    if (char === '?') {
      if (/:[A-Za-z0-9_]+(?:\([^)]*\))?$/.test(result) && (i === value.length - 1 || value[i + 1] === '/')) { result += char; continue }
      break
    }
    result += char
  }
  if (result.split('/').includes('..')) return ''
  return redactSegments(result).slice(0, 500)
}

function safeWebsitePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[<>\u0000-\u001f\\]/.test(value)) return ''
  try {
    const url = new URL(value, 'https://wiki.invalid')
    const query = safeQuery(url.searchParams)
    return `${redactSegments(url.pathname)}${query ? `?${query}` : ''}${safeHash(url.hash)}`.slice(0, 500)
  } catch { return '' }
}

function safeValue(value, depth = 0) {
  if (depth > 6 || value == null) return value == null ? null : '[省略]'
  if (typeof value === 'string') return plainText(value, 500)
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.slice(0, 100).map((entry) => safeValue(entry, depth + 1))
  if (typeof value !== 'object') return null
  const result = Object.create(null)
  for (const [key, entry] of Object.entries(value).slice(0, 100)) {
    if (sensitiveKey.test(key) || ['__proto__', 'constructor', 'prototype', 'root'].includes(key) || key.length > 100) continue
    const safeKey = plainText(key, 100)
    if (safeKey) result[safeKey] = safeValue(entry, depth + 1)
  }
  return result
}

/** Restrict a graph to safe, portable report fields. */
export function safeWikiGraph(graph) {
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError('网站 Wiki 数据格式无效：需要 nodes 和 edges')
  }
  const ids = new Map()
  const nodes = []
  for (const node of graph.nodes) {
    if (!node || typeof node.id !== 'string' || !node.id || ids.has(node.id)) continue
    const id = toOpaqueId(node.id)
    ids.set(node.id, id)
    const safeNodePath = node.type === 'route' ? safeRoutePattern(node.path) : safeWebsitePath(node.path)
    const safeLabelPath = (node.type === 'route' || node.type === 'page') && typeof node.label === 'string' && node.label.startsWith('/')
      ? (node.type === 'route' ? safeRoutePattern(node.label) : safeWebsitePath(node.label)) : ''
    const item = {
      id,
      type: plainText(node.type, 32) || 'page',
      label: safeLabelPath || plainText(node.label, 200) || '未命名',
    }
    for (const key of ['description']) {
      const text = plainText(node[key], 600)
      if (text) item[key] = text
    }
    const url = safePublicUrl(node.url)
    if (url) item.url = url
    const file = safeSourceFile(node.file)
    if (file) item.file = file
    if (safeNodePath) item.path = safeNodePath
    if (provenanceTypes.has(node.provenance)) item.provenance = node.provenance
    if (node.type === 'route' && ['definition', 'alias', 'redirect-target'].includes(node.routeKind)) item.routeKind = node.routeKind
    if (Number.isSafeInteger(node.line) && node.line > 0) item.line = node.line
    for (const key of ['headings', 'controls']) {
      if (Array.isArray(node[key])) item[key] = node[key].slice(0, 100).map((entry) => safeValue(entry)).filter((entry) => entry != null && entry !== '')
    }
    nodes.push(item)
  }
  const edges = []
  for (const edge of graph.edges) {
    if (!edge || !ids.has(edge.source) || !ids.has(edge.target)) continue
    const item = { source: ids.get(edge.source), target: ids.get(edge.target), type: plainText(edge.type, 64) || 'related' }
    if (provenanceTypes.has(edge.provenance)) item.provenance = edge.provenance
    if (edge.evidence != null) item.evidence = safeValue(edge.evidence)
    edges.push(item)
  }
  const source = { mode: plainText(graph.source?.mode, 40) || 'unknown' }
  const origin = safePublicUrl(graph.source?.origin)
  if (origin) {
    const parsed = new URL(origin)
    source.origin = parsed.origin
  }
  return {
    version: 1,
    generatedAt: plainText(graph.generatedAt, 40),
    source,
    nodes,
    edges,
    coverage: safeValue(graph.coverage ?? {}),
  }
}

const escapeJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
const escapeMd = (value) => String(value ?? '').replace(/[\\`*_[\]<>|]/g, '\\$&').replace(/\r?\n/g, ' ')

function markdown(graph) {
  const lines = [
    '# 网站 Wiki', '',
    `- 生成时间：${escapeMd(graph.generatedAt || '未知')}`,
    `- 分析模式：${escapeMd(graph.source.mode)}`,
    `- 来源站点：${escapeMd(graph.source.origin || '本地源码')}`,
    `- 统计：${graph.nodes.length} 个节点、${graph.edges.length} 条关系`, '',
    '运行时抓取只覆盖本次实际访问的页面；源码路由和静态导入表示定义，不保证真实可达或执行。same-path 只表示路径字符串一致，尚需确认实际映射。请参考扫描覆盖范围与失败信息。', '',
    '## 覆盖范围', '', '```json', JSON.stringify(graph.coverage, null, 2).replace(/`/g, '\\u0060'), '```', '',
    '## 页面与功能', '', '| 类型 | 路由类别 | 名称 | 路径 | 来源 |', '| --- | --- | --- | --- | --- |',
  ]
  const routeKinds = { definition: '声明路由', alias: '别名', 'redirect-target': '重定向引用目标' }
  for (const node of graph.nodes) lines.push(`| ${escapeMd(node.type)} | ${escapeMd(routeKinds[node.routeKind] || '')} | ${escapeMd(node.label)} | ${escapeMd(node.path || node.url || '')} | ${escapeMd(node.file ? `${node.file}${node.line ? `:${node.line}` : ''}` : '')} |`)
  const provenance = { website: '运行时采集', source: '源码分析', comparison: '路径对照（待确认）' }
  lines.push('', '## 节点详情', '')
  for (const node of graph.nodes) {
    lines.push(`### ${escapeMd(node.label)}`, '')
    if (node.description) lines.push(`- 说明：${escapeMd(node.description)}`)
    if (node.path) lines.push(`- 路径：${escapeMd(node.path)}`)
    if (node.file) lines.push(`- 源码：${escapeMd(node.file)}${node.line ? `:${node.line}` : ''}`)
    if (node.routeKind) lines.push(`- 路由类别：${escapeMd(routeKinds[node.routeKind] || '')}`)
    if (node.provenance) lines.push(`- 证据来源：${escapeMd(provenance[node.provenance] || '')}`)
    for (const [key, label] of [['headings', '页面标题'], ['controls', '可见控件']]) {
      if (!node[key]?.length) continue
      lines.push(`- ${label}：`)
      for (const item of node[key]) {
        const value = typeof item === 'string' ? item : key === 'headings' ? `${item.level ? `H${item.level} · ` : ''}${item.text || ''}` : `${item.type ? `${item.type} · ` : ''}${item.label || ''}`
        lines.push(`  - ${escapeMd(value)}`)
      }
    }
    lines.push('')
  }
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  lines.push('', '## 关系', '', '| 起点 | 关系 | 终点 | 证据 |', '| --- | --- | --- | --- |')
  for (const edge of graph.edges) lines.push(`| ${escapeMd(byId.get(edge.source)?.label)} | ${escapeMd(edge.type)} | ${escapeMd(byId.get(edge.target)?.label)} | ${escapeMd(typeof edge.evidence === 'string' ? edge.evidence : JSON.stringify(edge.evidence ?? ''))} |`)
  return `${lines.join('\n')}\n`
}

const CSS = `
:root{color-scheme:light dark;--bg:#f4f6f8;--panel:#fff;--ink:#17212b;--muted:#596773;--line:#d8e0e6;--accent:#0b6b67;--accent-soft:#d9efeb;font:15px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#11171c;--panel:#192229;--ink:#e8eef1;--muted:#aab8c1;--line:#34424b;--accent:#7cd2c5;--accent-soft:#203c3a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink)}button,input,select{font:inherit;color:inherit}button,input,select{border:1px solid var(--line);border-radius:8px;background:var(--panel)}button{cursor:pointer}a{color:var(--accent)}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #2aa99e80;outline-offset:2px}.shell{max-width:1440px;margin:auto;padding:28px clamp(16px,3vw,42px) 48px}.topbar{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.topbar a{color:var(--accent);font-weight:650;text-decoration:none}.heading h1{margin:20px 0 6px;font-size:clamp(25px,3vw,36px);line-height:1.15}.muted{color:var(--muted)}.overview{margin:16px 0;padding:14px 16px;border:1px solid var(--line);background:var(--panel);border-radius:12px}.overview pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:200px;overflow:auto;font-size:12px}.toolbar{display:flex;gap:10px;align-items:end;flex-wrap:wrap;margin:16px 0}.toolbar label{display:grid;gap:4px;color:var(--muted);font-size:13px}.toolbar input,.toolbar select{padding:9px;min-height:42px}.toolbar input{width:min(420px,75vw)}.workspace{display:grid;grid-template-columns:minmax(230px,320px) minmax(0,1fr);gap:16px}.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;min-width:0}.list{max-height:74vh;overflow:auto;padding:12px}.list h2,.detail h2{margin:0 0 12px;font-size:18px}.node-list{display:grid;gap:5px}.node-list button{width:100%;text-align:left;padding:10px;border:1px solid transparent;background:transparent;overflow-wrap:anywhere}.node-list button:hover,.node-list button[aria-current=true]{background:var(--accent-soft);border-color:var(--line)}.node-list small{display:block;color:var(--muted)}.detail{padding:18px}.detail p,.detail li{overflow-wrap:anywhere}.detail h3{font-size:14px;margin:16px 0 4px}.detail ul{padding-left:20px}.graph-scroll{overflow:auto;max-height:510px;border:1px solid var(--line);border-radius:8px}.graph{display:block;min-width:680px;width:100%;background:var(--bg)}.graph text{font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;fill:var(--ink)}.graph .edge{fill:none;stroke:var(--muted);stroke-width:1.4}.graph .box{fill:var(--panel);stroke:var(--accent);stroke-width:1.5}.graph .node{cursor:pointer}.graph .node:focus{outline:none}.graph .node:focus .box{stroke-width:3}.edge-list button{border:0;background:transparent;color:var(--accent);padding:2px;text-decoration:underline;text-align:left}.evidence{display:block;color:var(--muted);font-size:12px;white-space:pre-wrap}.notice{font-size:12px;color:var(--muted)}
@media(max-width:760px){.shell{padding:18px 12px 32px}.workspace{grid-template-columns:1fr}.list{max-height:260px}.toolbar{align-items:stretch}.toolbar input{width:100%}}
`

function html(graph) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网站 Wiki · Lighthouse Kit</title><style>${CSS}</style></head><body>
<main class="shell"><nav class="topbar" aria-label="报告导航"><span>Lighthouse Kit · 离线报告</span><span><a href="wiki.md">Markdown</a> · <a href="wiki.json">JSON</a></span></nav>
<header class="heading"><h1>网站 Wiki 与知识图谱</h1><p id="summary" class="muted"></p></header>
<section class="overview" aria-label="分析范围"><strong>覆盖范围与限制</strong><p id="scope" class="muted"></p><p class="notice">“路径一致”仅表示源码路由与网站页面的路径字符串相同，需要进一步核实，不代表已验证渲染或调用。</p><pre id="coverage"></pre></section>
<section class="toolbar" aria-label="检索"><label>搜索路由、页面或模块<input id="search" type="search" autocomplete="off"></label><label>类型<select id="type"><option value="">全部类型</option></select></label><span id="count" class="muted" aria-live="polite"></span></section>
<div class="workspace"><aside class="panel list"><h2>页面与功能</h2><div id="node-list" class="node-list"></div></aside><article class="panel detail"><h2 id="node-title">选择节点</h2><p id="node-meta" class="muted"></p><div id="node-details"></div><h3>直接关系图</h3><p class="notice">只显示当前节点的直接关系；静态导入、运行时链接和用户实际操作是不同证据。</p><div class="graph-scroll"><svg id="graph" class="graph" role="img" aria-label="节点直接关系图"></svg></div><h3>关系与证据</h3><ul id="relations" class="edge-list"></ul></article></div>
</main><script type="application/json" id="wiki-data">${escapeJson(graph)}</script><script>${wikiClientScript()}</script></body></html>`
}

/** Write an offline portable Wiki; no network request or source/secret content is embedded. */
export async function writeWikiReport(outputDir, graph) {
  const safe = safeWikiGraph(graph)
  await fs.mkdir(outputDir, { recursive: true })
  const files = { html: path.join(outputDir, 'wiki.html'), markdown: path.join(outputDir, 'wiki.md'), json: path.join(outputDir, 'wiki.json') }
  await Promise.all([
    fs.writeFile(files.html, html(safe)),
    fs.writeFile(files.markdown, markdown(safe)),
    fs.writeFile(files.json, `${JSON.stringify(safe, null, 2)}\n`),
  ])
  return files
}
