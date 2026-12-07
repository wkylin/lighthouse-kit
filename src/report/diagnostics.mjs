import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { classifyPlaybook } from '../analyze/playbook.mjs'
import { CATEGORY_LABELS } from '../analyze/rules.mjs'
import { diagnosticsClientScript, taskPackage } from './diagnostics-client.mjs'

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character])

const escapeJsonForHtml = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c')
  .replace(/>/g, '\\u003e')
  .replace(/&/g, '\\u0026')

function roundIdentity(round) {
  const identity = [round.origin, round.id, round.startedAt, round.git?.commit ?? null, round.pagesRequested ?? []]
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 16)
}

function playbookData(findings) {
  const result = classifyPlaybook(findings)
  const rows = []
  for (const quadrant of ['doFirst', 'plan', 'opportunistic', 'defer']) {
    for (const item of result[quadrant]) {
      rows.push({ findingId: item.finding.id, quadrant, impact: item.impact, effort: item.effort, reasons: item.reasons })
    }
  }
  for (const item of result.unclassified) {
    rows.push({ findingId: item.finding.id, quadrant: 'unclassified', impact: item.impact ?? null, effort: item.effort ?? null, reasons: [item.reason] })
  }
  return rows
}

function safeAiAdvice(ai) {
  if (!ai || typeof ai !== 'object') return null
  const result = {}
  for (const key of ['cause', 'fix', 'model', 'confidence']) if (typeof ai[key] === 'string') result[key] = ai[key]
  if (Array.isArray(ai.verification)) result.verification = ai.verification.filter((value) => typeof value === 'string')
  if (typeof ai.carried === 'boolean') result.carried = ai.carried
  return Object.keys(result).length ? result : null
}

function safeRound(round, roundKey) {
  const result = {
    id: String(round.id),
    name: typeof round.name === 'string' ? round.name : null,
    origin: typeof round.origin === 'string' ? round.origin : '',
    roundKey,
    startedAt: round.startedAt ?? null,
    finishedAt: round.finishedAt ?? null,
    lighthouseVersion: round.lighthouseVersion ?? null,
    visit: round.visit ?? null,
    runs: round.runs ?? null,
    partial: Boolean(round.partial),
    pagesRequested: Array.isArray(round.pagesRequested) ? [...round.pagesRequested] : [],
  }
  if (typeof round.formFactor === 'string') result.formFactor = round.formFactor
  if (typeof round.scanProfile === 'string') result.scanProfile = round.scanProfile
  if (Array.isArray(round.failedPages)) result.failedPages = [...round.failedPages]
  return result
}

function safePage(page) {
  const result = { page: String(page.page ?? ''), ok: Boolean(page.ok) }
  if (typeof page.slug === 'string') result.slug = page.slug
  if (typeof page.error === 'string') result.error = page.error
  if (Number.isInteger(page.representative)) result.representative = page.representative
  return result
}

function safeFinding(finding, round) {
  const result = taskPackage(finding, round).finding
  result.categoryLabel = CATEGORY_LABELS[finding.category] ?? finding.category
  if (typeof finding.impactTotal === 'number' && Number.isFinite(finding.impactTotal)) result.impactTotal = finding.impactTotal
  result.ai = safeAiAdvice(finding.ai)
  return result
}

const CSS = `
:root{color-scheme:light dark;--bg:#f4f6f8;--panel:#fff;--ink:#17212b;--muted:#596773;--line:#d8e0e6;--accent:#0b6b67;--accent-soft:#d9efeb;--danger:#a13c31;--shadow:0 14px 40px #20304012;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#11171c;--panel:#192229;--ink:#e8eef1;--muted:#aab8c1;--line:#34424b;--accent:#7cd2c5;--accent-soft:#203c3a;--danger:#ff9d8f;--shadow:0 14px 40px #0004}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink)}button,input,select,textarea{font:inherit;color:inherit}button,select,input,textarea{border:1px solid var(--line);border-radius:9px;background:var(--panel)}button{cursor:pointer}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #2aa99e80;outline-offset:2px}.shell{max-width:1440px;margin:auto;padding:28px clamp(16px,3vw,42px) 48px}.topbar{display:flex;justify-content:space-between;gap:20px;align-items:center;margin-bottom:20px}.topbar a{color:var(--accent);font-weight:650;text-decoration:none}.kicker{text-transform:uppercase;letter-spacing:.13em;font-size:11px;color:var(--muted);font-weight:750}.heading h1{margin:4px 0;font-size:clamp(25px,3.4vw,38px);line-height:1.15;letter-spacing:-.035em}.round-meta{color:var(--muted);margin:8px 0 0}.top-actions{display:flex;gap:8px;flex-wrap:wrap}.top-actions button{padding:9px 12px}.toolbar,.list-panel,.detail-panel{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow)}.toolbar{padding:14px 16px;margin-bottom:16px}.filter-grid{display:grid;grid-template-columns:repeat(6,minmax(110px,1fr));gap:10px}.filter-grid label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--muted);font-weight:650}.filter-grid select,.filter-grid input{width:100%;padding:9px 10px;min-height:40px;color:var(--ink)}.transfer-row{display:flex;gap:8px;align-items:center;margin-top:12px;flex-wrap:wrap}.transfer-row button{padding:8px 12px}.transfer-row textarea{width:100%;min-height:100px;padding:10px;font:12px/1.45 ui-monospace,SFMono-Regular,monospace}.notice{min-height:1.35em;margin:8px 0 0;color:var(--muted);font-size:13px}.notice.error{color:var(--danger)}.notice.success{color:var(--accent)}.workspace{display:grid;grid-template-columns:minmax(280px,380px) minmax(0,1fr);gap:16px;align-items:start}.list-panel,.detail-panel{min-height:420px}.list-panel{padding:14px;position:sticky;top:12px;max-height:calc(100vh - 24px);overflow:auto}.list-heading{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:3px 4px 12px}.list-heading h2,.detail-panel h2{margin:0;letter-spacing:-.02em}.list-heading p{margin:0;color:var(--muted);font-size:12px}.finding-list{list-style:none;padding:0;margin:0;display:grid;gap:6px}.finding-list li{margin:0}.finding-row{display:grid;width:100%;gap:3px;padding:11px 12px;text-align:left;border-color:transparent;background:transparent}.finding-row:hover{background:var(--bg)}.finding-row.selected{background:var(--accent-soft);border-color:color-mix(in srgb,var(--accent) 35%,var(--line))}.finding-title{font-weight:700}.finding-row-meta{font-size:12px;color:var(--muted)}.empty-list,.empty-detail{padding:18px;color:var(--muted)}.detail-panel{padding:clamp(18px,3vw,30px);min-width:0}.detail-panel h2{font-size:clamp(22px,2.5vw,30px);overflow-wrap:anywhere}.finding-meta{color:var(--muted);margin:8px 0 16px}.status-control{display:flex;align-items:center;gap:10px;color:var(--muted);font-weight:650;margin:0 0 20px}.status-control select{padding:7px 10px}.detail-section{border-top:1px solid var(--line);padding:17px 0 3px;margin-top:16px;overflow-wrap:anywhere}.detail-section h3{font-size:16px;margin:0 0 8px}.detail-section p{margin:7px 0}.detail-section ul{margin:7px 0;padding-left:22px;color:var(--muted)}.detail-section strong{font-weight:700}.detail-section code,.source-link{overflow-wrap:anywhere}.source-link{color:var(--accent);font-weight:650}.evidence details{border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0}.evidence summary{cursor:pointer;font-weight:650}.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:700;padding:10px 14px;margin-top:18px}.ai-advice{border-top:0;background:var(--bg);border-radius:12px;padding:14px}.caption{font-size:12px;color:var(--muted)}
@media(max-width:950px){.filter-grid{grid-template-columns:repeat(3,minmax(0,1fr))}.workspace{grid-template-columns:300px minmax(0,1fr)}}
@media(max-width:700px){.shell{padding:18px 12px 32px}.topbar{align-items:flex-start;flex-direction:column}.filter-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.workspace{grid-template-columns:1fr}.list-panel{position:static;max-height:300px;min-height:0}.detail-panel{min-height:320px}}
@media(max-width:420px){.filter-grid{grid-template-columns:1fr}.transfer-row{align-items:stretch;flex-direction:column}.transfer-row button{width:100%}}
`

/**
 * Write an offline, self-contained interactive diagnostics report.
 * @param {string} roundDir
 * @param {import('../types.mjs').Analysis} analysis
 * @param {import('../types.mjs').Config} config
 * @returns {string} diagnostics.html path
 */
export function writeDiagnostics(roundDir, analysis, config, { relativeToDir = roundDir } = {}) {
  const roundKey = roundIdentity(analysis.round)
  const round = safeRound(analysis.round, roundKey)
  const relativeRoot = path.relative(relativeToDir, config.root).split(path.sep).join('/') || '.'
  const payload = {
    round,
    projectRootRelativeToRound: relativeRoot,
    pages: analysis.pages.map(safePage),
    findings: analysis.findings.map((finding) => safeFinding(finding, round)),
    playbook: playbookData(analysis.findings),
  }
  const title = `交互式诊断 · ${round.name ?? round.id}`
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body>
<main class="shell">
  <nav class="topbar" aria-label="页面导航"><a href="index.html">← 返回扫描总览</a><div class="top-actions"><button id="export-status" type="button">导出状态 JSON</button><button id="import-status" type="button">导入并替换状态</button></div></nav>
  <header class="heading"><p class="kicker">Lighthouse Kit · Diagnostics</p><h1>${esc(round.name ?? round.id)}</h1><p class="round-meta" id="round-meta"></p></header>
  <section class="toolbar" aria-label="筛选和状态传输">
    <div class="filter-grid">
      <label for="filter-page">页面<select id="filter-page"></select></label>
      <label for="filter-category">类别<select id="filter-category"></select></label>
      <label for="filter-impact">影响<select id="filter-impact"><option value="">全部影响</option><option value="high">高</option><option value="low">低</option><option value="insufficient">证据不足</option></select></label>
      <label for="filter-quadrant">行动象限<select id="filter-quadrant"><option value="">全部象限</option><option value="doFirst">先处理</option><option value="plan">安排计划</option><option value="opportunistic">顺手处理</option><option value="defer">暂缓</option><option value="unclassified">未分类</option></select></label>
      <label for="filter-status">状态<select id="filter-status"><option value="">全部状态</option><option value="pending">待处理</option><option value="in-progress">处理中</option><option value="done">已完成</option><option value="deferred">暂缓</option></select></label>
      <label for="filter-search">搜索标题或源码<input id="filter-search" type="search" autocomplete="off" placeholder="例如 src/App.vue"></label>
    </div>
    <div class="transfer-row"><textarea id="status-transfer" hidden aria-label="状态 JSON 导入或导出"></textarea><p id="notice" class="notice" role="status" aria-live="polite"></p></div>
  </section>
  <div class="workspace">
    <section class="list-panel" aria-label="问题列表"><div class="list-heading"><h2>问题</h2><p id="finding-count"></p></div><ul id="finding-list" class="finding-list"></ul></section>
    <article id="finding-detail" class="detail-panel" aria-live="polite"><p class="empty-detail">正在载入问题…</p></article>
  </div>
  <p class="caption">保存状态仅写入此浏览器本地存储。证据中的收益是 Lighthouse 估算；任务包不会包含源码片段，也不会发起 API 请求。</p>
</main>
<script type="application/json" id="diagnostic-data">${escapeJsonForHtml(payload)}</script>
<script>${diagnosticsClientScript()}</script>
</body></html>`
  const file = path.join(roundDir, 'diagnostics.html')
  fs.writeFileSync(file, html)
  return file
}
