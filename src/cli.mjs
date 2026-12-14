// 命令的编排：init、run、build、scan、analyze、preview、compare。返回退出码。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { analyzeRound, readAnalysis, writeAnalysis } from './analyze/index.mjs'
import { classifyPlaybook } from './analyze/playbook.mjs'
import { carryForwardAi, enrichWithAi } from './ai/index.mjs'
import { exportAiRequest, importAiReply, readAiJson } from './ai/exchange.mjs'
import { stageImportOutputs, withImportLock } from './ai/import-output.mjs'
import { runBuild } from './build.mjs'
import { compareRounds } from './compare.mjs'
import { findChrome } from './chrome.mjs'
import { ConfigError, checkPages, loadConfig } from './config.mjs'
import { writeDocs } from './docs/index.mjs'
import { discoverPages } from './discover.mjs'
import { BuildError, NotReadyError, PortInUseError } from './errors.mjs'
import { gitInfo } from './git.mjs'
import { appendHistory, comparableBaseline, historyEntryFromRound, readHistory, trend } from './history.mjs'
import { installHint, writeConfigTemplate } from './init.mjs'
import { createLogger, withFile } from './log.mjs'
import { openInBrowser } from './preview.mjs'
import { writeIndex } from './report/index-page.mjs'
import { writeDiagnostics } from './report/diagnostics.mjs'
import { runTui } from './tui/index.mjs'
import { createRound, pruneRounds, readRoundMeta, resolveRound, staleRoundsHint, writeRoundMeta } from './round.mjs'
import { scanRound } from './scan.mjs'
import { startTarget } from './serve/index.mjs'
import { pagesForPreset } from './scan-profile.mjs'

/** 每个命令接受的参数；给了用不上的参数直接报错，而不是悄悄忽略。 */
const ALLOWED = {
  init: ['force', 'config'],
  build: ['config'],
  run: ['runs', 'name', 'url', 'max-pages', 'max-depth', 'preset', 'form-factor', 'ai-dry-run', 'config'],
  scan: ['runs', 'name', 'url', 'max-pages', 'max-depth', 'preset', 'form-factor', 'ai-dry-run', 'config'],
  analyze: ['ai-dry-run', 'config'],
  preview: ['config'],
  tui: ['config'],
  compare: ['config'],
  wiki: ['config', 'source', 'url', 'output', 'max-pages', 'max-depth'],
  'ai-export': ['config'],
  'ai-import': ['config'],
}

const OPTIONS = {
  config: { type: 'string' },
  source: { type: 'string' },
  output: { type: 'string' },
  runs: { type: 'string' },
  name: { type: 'string' },
  url: { type: 'string' },
  'max-pages': { type: 'string' },
  'max-depth': { type: 'string' },
  preset: { type: 'string' },
  'form-factor': { type: 'string' },
  'ai-dry-run': { type: 'boolean' },
  force: { type: 'boolean' },
}

/** 错误 → 退出码：配置 2；端口/未就绪 3；其他 1。 */
export function exitCodeFor(error) {
  if (error instanceof ConfigError) return 2
  if (error instanceof PortInUseError || error instanceof NotReadyError) return 3
  return 1
}

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

/** Ctrl+C、kill、终端关闭都走同一条中止路径：停构建、停服务、关浏览器、标记轮次。返回解除函数。 */
function onStop(ac, log) {
  const handler = (sig) => {
    if (!ac.signal.aborted) log.info(`收到 ${sig}，正在停止……`)
    ac.abort()
  }
  for (const sig of STOP_SIGNALS) process.on(sig, handler)
  return () => {
    for (const sig of STOP_SIGNALS) process.off(sig, handler)
  }
}

function buildFingerprint(config) {
  const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
  try {
    if (config.sourceMap.manifest && fs.existsSync(config.sourceMap.manifest)) return sha(fs.readFileSync(config.sourceMap.manifest))
    if (config.serve.mode === 'static' && fs.existsSync(config.serve.static))
      return sha(fs.readdirSync(config.serve.static, { recursive: true }).map(String).sort().join('\n'))
  } catch {}
  return null
}

function gitignoreHint(config, log) {
  const rel = path.relative(config.root, config.outDir)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return
  const posix = rel.split(path.sep).join('/')
  let lines = []
  try {
    lines = fs.readFileSync(path.join(config.root, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim())
  } catch {}
  const ok = [posix, `${posix}/`, `/${posix}`, `/${posix}/`]
  if (!lines.some((l) => ok.includes(l))) log.info(`提示：建议把 ${posix}/ 加入 .gitignore，扫描结果不需要提交`)
}

function parsePages(positionals) {
  checkPages(positionals)
  return positionals
}

function parseRuns(value) {
  if (value == null) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) throw new ConfigError('配置错误：--runs 必须是 ≥ 1 的整数')
  return n
}

function parseLimit(value, name, minimum) {
  if (value == null) return undefined
  const n = Number(value)
  if (!value.trim() || !Number.isSafeInteger(n) || n < minimum) throw new ConfigError(`配置错误：--${name} 必须是 ≥ ${minimum} 的整数`)
  return n
}

function parsePreset(value) {
  if (value == null) return 'default'
  if (value !== 'quick' && value !== 'deep') throw new ConfigError("配置错误：--preset 只能是 'quick' 或 'deep'")
  return value
}

function parseFormFactor(value) {
  if (value == null) return undefined
  if (value !== 'mobile' && value !== 'desktop') throw new ConfigError("配置错误：--form-factor 只能是 'mobile' 或 'desktop'")
  return value
}

async function docsContext(outDir, meta, pages) {
  const entry = historyEntryFromRound(meta, pages)
  const entries = await readHistory(outDir)
  return { entry, ctx: { baseline: comparableBaseline(entries, entry), trend: trend(entries, entry) } }
}

async function writeOutputs(roundDir, config, meta, log, { dryRun }) {
  // 重新分析同一轮时，先读出上一次的结果：本次没拿到 AI 建议的问题沿用之前的建议。
  const previous = await readAnalysis(roundDir).catch(() => null)
  let analysis = await analyzeRound(roundDir, config)
  analysis = await enrichWithAi(analysis, config, { dryRun, warn: log.warn, info: log.info })
  analysis = carryForwardAi(analysis, previous)
  if (dryRun && config.ai.enabled) {
    const planned = analysis.aiPlanned ?? []
    const chars = planned.reduce((n, s) => n + s.chars, 0)
    log.info(`AI 试运行：本会发送 ${planned.length} 个源文件片段，共 ${chars} 个字符（未发送）`)
    for (const s of planned) log.info(`  ${s.file}  ${s.chars} 字符（问题 ${s.finding}）`)
  }
  return renderOutputs(roundDir, analysis, config, meta)
}

async function renderOutputs(roundDir, analysis, config, meta, { targetRoundDir = roundDir } = {}) {
  await writeAnalysis(roundDir, analysis)
  const { entry, ctx } = await docsContext(config.outDir, meta, analysis.pages)
  const docs = await writeDocs(roundDir, analysis, config, ctx)
  const diagnostics = writeDiagnostics(roundDir, analysis, config, { relativeToDir: targetRoundDir })
  const index = writeIndex(roundDir, analysis, config.docs.audiences)
  return { analysis, entry, docs, index, diagnostics }
}

async function runOrScan(command, values, positionals, ctx) {
  const { configDir } = ctx
  const scanProfile = parsePreset(values.preset)
  const config = await loadConfig(configDir, {
    url: values.url, runs: parseRuns(values.runs),
    maxPages: parseLimit(values['max-pages'], 'max-pages', 1), maxDepth: parseLimit(values['max-depth'], 'max-depth', 0),
    formFactor: parseFormFactor(values['form-factor']),
  })
  const requested = parsePages(positionals)
  const selection = pagesForPreset({ preset: scanProfile, requestedPages: requested, config })
  let pages = selection.pages
  // 先找 Chrome：找不到就是一条配置错误，不用等构建和起服务。
  const chromePath = findChrome(config)
  gitignoreHint(config, ctx.log)
  const round = await createRound(config.outDir, {
    name: values.name ?? null,
    partial: requested.length > 0 && !selection.discover,
    pagesRequested: pages,
    meta: { git: gitInfo(config.root), visit: config.visit, formFactor: config.formFactor, runs: config.runs, scanProfile },
  })
  let meta = round.meta
  const logDir = path.join(round.dir, 'logs')
  // 这一轮命令行上的输出同时记进 logs/scan.log
  const log = withFile(ctx.log, path.join(logDir, 'scan.log'))
  log.info(`轮次：${round.dir}`)
  const ac = new AbortController()
  const offStop = onStop(ac, log)
  let target
  try {
    if (command === 'run') await runBuild(config, { log, logDir, signal: ac.signal })
    meta = { ...meta, buildFingerprint: buildFingerprint(config) }
    if (ac.signal.aborted) throw new BuildError('已中断', null)
    target = await startTarget(config, { log, logDir, signal: ac.signal })
    let origin = target.origin
    if (selection.discover) {
      log.info(`自动发现页面：最多 ${config.crawl.maxPages} 页，链接深度 ${config.crawl.maxDepth}`)
      const discovered = await discoverPages({
        config, origin, chromePath, signal: ac.signal, log,
        startPages: selection.seeds,
      })
      origin = discovered.origin
      pages = discovered.pages
      meta = {
        ...meta, origin, pagesRequested: pages, partial: discovered.limited || discovered.errors > 0,
        discovery: {
          maxPages: config.crawl.maxPages, maxDepth: config.crawl.maxDepth,
          visited: discovered.visited, limited: discovered.limited, limitReasons: discovered.limitReasons,
          errors: discovered.errors, skipped: discovered.skipped,
        },
      }
      await writeRoundMeta(round.dir, meta)
      log.info(`自动发现完成：${pages.length} 个页面，开始 Lighthouse 扫描`)
    }
    const scanned = await scanRound({ config, origin, roundDir: round.dir, meta, pages, log, signal: ac.signal, chromePath })
    meta = scanned.meta
  } catch (error) {
    meta = { ...meta, status: 'aborted', finishedAt: new Date().toISOString() }
    await writeRoundMeta(round.dir, meta)
    if (ac.signal.aborted) {
      log.info('本轮已中断，结果未完成')
      return 1
    }
    log.fileOnly(`错误：${error?.message ?? error}`)
    throw error
  } finally {
    await target?.stop()
    offStop()
  }
  if (meta.status === 'aborted') {
    log.info('本轮已中断，结果未完成')
    return 1
  }
  const out = await writeOutputs(round.dir, config, meta, log, { dryRun: values['ai-dry-run'] === true })
  await appendHistory(config.outDir, out.entry)
  if (meta.status === 'complete') {
    const removed = await pruneRounds(config.outDir, config.keep, meta)
    if (removed.length) log.info(`已清理 ${removed.length} 个旧轮次`)
  }
  for (const f of out.docs.filter((d) => d.endsWith('.md'))) log.info(`文档：${f}`)
  log.info(`诊断：${out.diagnostics}`)
  log.info(`总览：${out.index}`)
  const stale = await staleRoundsHint(config.outDir, meta.id)
  if (stale) log.info(stale)
  if (command === 'run') openInBrowser(out.diagnostics, ctx.env)
  if (meta.status === 'failed-pages') {
    const allFailed = out.analysis.pages.every((p) => !p.ok)
    log.warn(`${meta.failedPages.length} 个页面扫描失败：${meta.failedPages.join('、')}`)
    return allFailed ? 1 : 4
  }
  return 0
}

/**
 * @param {string[]} argv
 * @param {{cwd?: string, env?: Record<string, string|undefined>, log?: ReturnType<typeof createLogger>}} [ctx]
 * @returns {Promise<number>} 退出码
 */
export async function runCli(argv, { cwd = process.cwd(), env = process.env, log = createLogger() } = {}) {
  const [command, ...rest] = argv
  const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true, strict: true })
  if (command in ALLOWED) {
    const extra = Object.keys(values).filter((k) => !ALLOWED[command].includes(k))
    if (extra.length) throw new ConfigError(`配置错误：${command} 不支持参数 ${extra.map((k) => `--${k}`).join('、')}`)
  }

  // 确定配置目录：优先用 --config，否则用 cwd
  const configDir = values.config ? path.resolve(cwd, values.config) : cwd

  const ctx = { cwd, env, log }
  switch (command) {
    case 'wiki': {
      if (positionals.length > 1 || (positionals.length && values.source))
        throw new ConfigError('配置错误：用法 lhkit wiki [源码目录] [--source 目录] [--url 网址] [--output 目录]')
      for (const key of ['source', 'url', 'output']) {
        if (values[key] != null && !values[key].trim()) throw new ConfigError(`配置错误：--${key} 不能为空`)
      }
      const requestedSource = values.source ?? positionals[0] ?? (values.url ? null : cwd)
      const sourceRoot = requestedSource == null ? null : path.resolve(cwd, requestedSource)
      if (sourceRoot && (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()))
        throw new ConfigError('配置错误：源码目录不存在或不是目录')
      if (!values.url && (values['max-pages'] != null || values['max-depth'] != null || values.config != null))
        throw new ConfigError('配置错误：--max-pages、--max-depth 和 --config 需要配合 --url 使用')
      let website = null
      if (values.url) {
        let entry
        try { entry = new URL(values.url) } catch { throw new ConfigError('配置错误：--url 必须是 HTTP/HTTPS 网址') }
        if (!['http:', 'https:'].includes(entry.protocol) || entry.username || entry.password)
          throw new ConfigError('配置错误：--url 必须是不含用户凭据的 HTTP/HTTPS 网址')
        const config = await loadConfig(configDir, {
          url: values.url,
          maxPages: parseLimit(values['max-pages'], 'max-pages', 1),
          maxDepth: parseLimit(values['max-depth'], 'max-depth', 0),
        })
        website = { config, origin: entry.origin, chromePath: findChrome(config, env), startPages: [`${entry.pathname}${entry.search}${entry.hash}`] }
      }
      const outputBase = path.resolve(cwd, values.output ?? '.lhkit/wiki')
      const ac = new AbortController()
      const offStop = onStop(ac, log)
      try {
        const { generateWiki } = await import('./wiki/index.mjs')
        const out = await generateWiki({ sourceRoot, website, outputBase, signal: ac.signal, log })
        log.info(`Wiki：${out.html}`)
        log.info(`Markdown：${out.markdown}`)
        log.info(`图谱数据：${out.json}`)
        log.info(`结果：${out.nodes} 个节点、${out.edges} 条关系；覆盖范围见报告`)
        return 0
      } catch (error) {
        if (ac.signal.aborted) { log.info('Wiki 分析已中断'); return 1 }
        throw error
      } finally { offStop() }
    }
    case 'init': {
      const root = path.resolve(configDir)
      const file = writeConfigTemplate(root, { force: values.force === true })
      log.info(`已生成 ${file}，按项目情况修改后运行 npx lhkit run`)
      const hint = installHint(root)
      if (hint) log.info(`建议把 lhkit 加进项目依赖（锁定版本，也让配置文件有类型提示）：${hint}`)
      return 0
    }
    case 'build': {
      const config = await loadConfig(configDir)
      if (!config.build) {
        log.info('配置里没有 build 命令（或 serve 为网址模式），无需构建')
        return 0
      }
      const logDir = path.join(config.outDir, 'logs')
      fs.mkdirSync(logDir, { recursive: true })
      const ac = new AbortController()
      const offStop = onStop(ac, log)
      try {
        await runBuild(config, { log, logDir, signal: ac.signal })
      } catch (error) {
        if (ac.signal.aborted) {
          log.info('构建已中断')
          return 1
        }
        throw error
      } finally {
        offStop()
      }
      log.info('构建完成')
      return 0
    }
    case 'run':
    case 'scan':
      return runOrScan(command, values, positionals, { ...ctx, configDir })
    case 'analyze': {
      const config = await loadConfig(configDir)
      const dir = await resolveRound(config.outDir, positionals[0])
      const meta = await readRoundMeta(dir)
      const out = await writeOutputs(dir, config, meta, log, { dryRun: values['ai-dry-run'] === true })
      for (const f of out.docs.filter((d) => d.endsWith('.md'))) log.info(`文档：${f}`)
      log.info(`诊断：${out.diagnostics}`)
      log.info(`总览：${out.index}`)
      return 0
    }
    case 'preview': {
      const config = await loadConfig(configDir)
      const roundDir = await resolveRound(config.outDir, positionals[0])
      const diagnostics = path.join(roundDir, 'diagnostics.html')
      const index = path.join(roundDir, 'index.html')
      const preview = fs.existsSync(diagnostics) ? diagnostics : index
      if (!fs.existsSync(preview)) throw new ConfigError(`配置错误：${index} 不存在，请先运行 lhkit analyze`)
      log.info(`报告：${preview}`)
      openInBrowser(preview, env)
      return 0
    }
    case 'tui': {
      if (positionals.length > 1) throw new ConfigError('配置错误：用法 lhkit tui [轮次]')
      const config = await loadConfig(configDir)
      const roundDir = await resolveRound(config.outDir, positionals[0])
      const analysisFile = path.join(roundDir, 'analysis.json')
      if (!fs.existsSync(analysisFile)) throw new ConfigError(`配置错误：${analysisFile} 不存在，请先运行 lhkit analyze`)
      const analysis = await readAnalysis(roundDir)
      const playbook = classifyPlaybook(analysis.findings ?? [])
      await runTui({ analysis, playbook, roundDir, open: (file) => openInBrowser(file, env) })
      return 0
    }
    case 'ai-export': {
      if (positionals.length > 1) throw new ConfigError('配置错误：用法 lhkit ai-export [轮次]')
      const config = await loadConfig(configDir)
      const dir = await resolveRound(config.outDir, positionals[0])
      const analysis = await readAiJson(path.join(dir, 'analysis.json'))
      const { file, request } = await exportAiRequest(dir, analysis, config)
      log.info(`AI 任务：${file}（${request.tasks.length} 条，未调用模型 API）`)
      if (!request.tasks.length) log.warn('没有能关联到允许源码的问题，请检查 source map、ai.sourceRoot 和排除规则')
      return 0
    }
    case 'ai-import': {
      if (positionals.length < 1 || positionals.length > 2) throw new ConfigError('配置错误：用法 lhkit ai-import <回答文件> [轮次]')
      const config = await loadConfig(configDir)
      const dir = await resolveRound(config.outDir, positionals[1])
      const out = await withImportLock(dir, async () => {
        const previous = await readAiJson(path.join(dir, 'analysis.json'))
        const reply = await readAiJson(path.resolve(cwd, positionals[0]))
        const analysis = await importAiReply(dir, previous, config, reply)
        const meta = await readRoundMeta(dir)
        return stageImportOutputs(dir, config, (stage) => renderOutputs(stage, analysis, config, meta, { targetRoundDir: dir }))
      })
      for (const f of out.docs.filter((d) => d.endsWith('.md'))) log.info(`文档：${f}`)
      log.info(`诊断：${out.diagnostics}`)
      log.info(`总览：${out.index}`)
      return 0
    }
    case 'compare': {
      if (positionals.length !== 2) throw new ConfigError('配置错误：用法 lhkit compare <A> <B>')
      const config = await loadConfig(configDir)
      const result = await compareRounds(config.outDir, positionals[0], positionals[1])
      log.info(`对比：${result.mdPath}`)
      openInBrowser(result.htmlPath, env)
      return 0
    }
    default:
      throw new ConfigError(`配置错误：未知命令 ${command}`)
  }
}
