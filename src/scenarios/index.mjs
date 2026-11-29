// 默认键盘焦点探测或自定义业务场景：加载、交互与连续堆快照各自保留证据。
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { startTimespan } from 'lighthouse'
import { Responsiveness } from 'lighthouse/core/computed/metrics/responsiveness.js'
import { writeLighthouseHtml } from '../report/lighthouse-html.mjs'
import { savePerformanceTrace } from '../profiling/performance.mjs'
import { captureFullHeapSnapshot, compareHeapObjects, heapObjectIndex } from '../profiling/heap.mjs'
import { PROFILING_DEFAULTS } from '../profiling/index.mjs'

const json = (value) => `${JSON.stringify(value, null, 2)}\n`
const valid = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const numericAudit = (lhr, id) => {
  const audit = lhr.audits?.[id]
  return !audit || ['error', 'notApplicable'].includes(audit.scoreDisplayMode) || !valid(audit.numericValue) ? null : audit.numericValue
}

/** 与 Lighthouse 选中的同一 EventTiming 对齐；不能用回调墙钟时长替代 INP。 */
export function timingBreakdown(data, related = []) {
  if (!data || !['timeStamp', 'processingStart', 'processingEnd', 'duration'].every((key) => valid(data[key])) ||
    data.processingStart < data.timeStamp || data.processingEnd < data.processingStart || data.processingStart > data.timeStamp + data.duration) return null
  // 一次点击常有 pointerup 与 click 等多个事件。Lighthouse 可选中较早事件，
  // 其自身 processingEnd 不包含随后同次交互的 click handler。
  const paintTime = data.timeStamp + data.duration
  const processingEnd = Math.min(paintTime, related.reduce((end, event) =>
    data.interactionId > 0 && event?.interactionId === data.interactionId && event.frame === data.frame &&
    valid(event.processingStart) && valid(event.processingEnd) && event.processingStart >= data.processingStart &&
    event.processingStart <= paintTime && event.processingEnd >= event.processingStart
      ? Math.max(end, event.processingEnd) : end, data.processingEnd))
  return {
    inputDelay: data.processingStart - data.timeStamp,
    processingDuration: Math.max(0, processingEnd - data.processingStart),
    presentationDelay: Math.max(0, paintTime - processingEnd),
  }
}

async function waitForPaint(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function cycles({ page, scenario, url, phase, first = 1, count, token, signal }) {
  for (let iteration = first; iteration < first + count; iteration++) {
    signal.throwIfAborted()
    await scenario.run({ page, url, phase, iteration, signal })
    signal.throwIfAborted()
    const sameDocument = await page.evaluate((key) => globalThis[key] === key, token)
    if (!sameDocument) throw new Error('场景替换了页面文档，无法比较交互或堆对象身份；请使用同一文档内可重复的业务操作')
    await waitForPaint(page)
  }
}

// 每个阶段独立存储上下文，关闭页面可终止 CDP 等待；超时回调不能继续发布结果。
async function withScenarioPage({ browser, config, url, settings, scenario, signal }, work) {
  signal?.throwIfAborted()
  const timeout = new AbortController()
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  const timer = setTimeout(() => timeout.abort(new Error(`场景阶段超时（${scenario.timeoutMs} ms）`)), scenario.timeoutMs)
  let context
  let closing
  const close = () => context ? (closing ??= context.close().catch(() => {})) : Promise.resolve()
  let rejectAbort
  const aborted = new Promise((_, reject) => { rejectAbort = reject })
  const onAbort = () => { void close(); rejectAbort(combined.reason) }
  combined.addEventListener('abort', onAbort, { once: true })
  const operation = async () => {
    context = await browser.createBrowserContext()
    if (combined.aborted) { void close(); combined.throwIfAborted() }
    const page = await context.newPage()
    const screen = settings.screenEmulation
    if (screen && !screen.disabled) await page.setViewport({ width: screen.width, height: screen.height,
      deviceScaleFactor: screen.deviceScaleFactor, isMobile: screen.mobile, hasTouch: screen.mobile })
    if (typeof settings.emulatedUserAgent === 'string') await page.setUserAgent(settings.emulatedUserAgent)
    page.setDefaultTimeout(scenario.timeoutMs)
    if (config.beforePage) await config.beforePage({ page, url, warmup: false })
    combined.throwIfAborted()
    await page.goto(url, { waitUntil: 'networkidle2', timeout: scenario.timeoutMs })
    const token = `__lhkit_${randomUUID()}`
    await page.evaluate((key) => { globalThis[key] = key }, token)
    const result = await work({ page, scenario, url, token, signal: combined })
    combined.throwIfAborted()
    return result
  }
  try {
    return await Promise.race([operation(), aborted])
  } finally {
    clearTimeout(timer)
    combined.removeEventListener('abort', onAbort)
    let cleanupTimer
    await Promise.race([close(), new Promise((resolve) => { cleanupTimer = setTimeout(resolve, 1000) })])
    clearTimeout(cleanupTimer)
  }
}

async function interactionProfile(ctx, dir) {
  await fs.mkdir(dir, { recursive: true })
  const timespan = await startTimespan(ctx.page, { flags: {
    output: 'json', logLevel: 'error', formFactor: 'mobile', throttlingMethod: 'devtools',
    onlyAudits: ['interaction-to-next-paint', 'total-blocking-time', 'cumulative-layout-shift'],
  } })
  await cycles({ ...ctx, phase: 'interaction', count: ctx.scenario.repeat })
  const result = await timespan.endTimespan()
  ctx.signal.throwIfAborted()
  if (!result || result.lhr.runtimeError) throw new Error(result?.lhr.runtimeError?.message ?? 'Lighthouse timespan 没有返回结果')
  const { lhr, artifacts } = result
  await fs.writeFile(path.join(dir, 'lighthouse.json'), json(lhr))
  writeLighthouseHtml(path.join(dir, 'lighthouse.json'), lhr)
  await savePerformanceTrace(artifacts.Trace, path.join(dir, 'performance.trace.json'))
  const inp = numericAudit(lhr, 'interaction-to-next-paint')
  let breakdown = null
  const warnings = [...(lhr.runWarnings ?? [])]
  if (inp != null) {
    try {
      const event = await Responsiveness.request({ trace: artifacts.Trace, settings: lhr.configSettings }, { computedCache: new Map() })
      const related = artifacts.Trace.traceEvents.filter((event) => event.name === 'EventTiming' && event.ph !== 'e').map((event) => event.args?.data)
      breakdown = timingBreakdown(event?.args?.data, related)
    } catch (error) { warnings.push(`INP 分段无法解析：${error.message}`) }
  }
  const { formFactor, throttlingMethod, throttling, screenEmulation, emulatedUserAgent } = lhr.configSettings
  return { inp, tbt: numericAudit(lhr, 'total-blocking-time'), cls: numericAudit(lhr, 'cumulative-layout-shift'), breakdown, warnings,
    settings: { formFactor, throttlingMethod, throttling, screenEmulation, emulatedUserAgent } }
}

async function lifecycleProfile(ctx, dir, profiling) {
  const client = await ctx.page.target().createCDPSession()
  const checkpoints = []
  const indexes = []
  let finalHeap
  try {
    await client.send('HeapProfiler.enable')
    await cycles({ ...ctx, phase: 'warmup', first: 0, count: 1 })
    for (const [stage, name] of ['A', 'B', 'C'].entries()) {
      if (stage) await cycles({ ...ctx, phase: 'memory', first: (stage - 1) * ctx.scenario.repeat + 1, count: ctx.scenario.repeat })
      ctx.signal.throwIfAborted()
      const file = path.join(dir, `${name}.heapsnapshot`)
      finalHeap = await captureFullHeapSnapshot(ctx.page, { ...profiling, file, session: client, signal: ctx.signal })
      // 每次只解析一个原始文件，索引不再引用完整图；身份始终来自同一会话/文档。
      const snapshot = JSON.parse(await fs.readFile(file, 'utf8'))
      indexes.push(heapObjectIndex(snapshot))
      checkpoints.push({ name, nodeCount: finalHeap.nodeCount, totalSelfSize: finalHeap.totalSelfSize, detachedNodeCount: finalHeap.detachedNodeCount })
    }
    ctx.signal.throwIfAborted()
    return { checkpoints, comparison: compareHeapObjects(...indexes), finalHeap }
  } finally {
    await client.detach().catch(() => {})
  }
}

/** 场景失败仅留下诊断错误；加载结果和其他场景继续保留。 */
export async function collectScenarios({ browser, config, url, pagePath, dir, settings, signal }) {
  const scenarios = (config.scenarios ?? []).filter((scenario) => !scenario.pages || scenario.pages.includes(pagePath))
  if (!scenarios.length) return null
  const results = []
  const profiling = { ...PROFILING_DEFAULTS, ...config.profiling }
  for (const scenario of scenarios) {
    if (signal?.aborted) break
    const result = { name: scenario.name, scope: scenario.scope ?? 'business', repeat: scenario.repeat, memoryRequested: scenario.memory,
      definitionHash: createHash('sha256').update(scenario.run.toString()).update(config.beforePage?.toString() ?? '').digest('hex'),
      interaction: null, memory: null, errors: [] }
    const opts = { browser, config, url, settings, scenario, signal }
    const scenarioDir = path.join(dir, 'scenarios', scenario.name)
    try {
      result.interaction = await withScenarioPage(opts, (ctx) => interactionProfile(ctx, path.join(scenarioDir, 'interaction')))
    } catch (error) { result.errors.push(`交互测量：${String(error?.message ?? error)}`) }
    if (scenario.memory && !signal?.aborted) {
      try {
        result.memory = await withScenarioPage(opts, (ctx) => lifecycleProfile(ctx, path.join(scenarioDir, 'memory'), profiling))
      } catch (error) { result.errors.push(`生命周期内存：${String(error?.message ?? error)}`) }
    }
    results.push(result)
  }
  try { await fs.writeFile(path.join(dir, 'scenarios.json'), json(results)) }
  catch (error) { for (const result of results) result.errors.push(`场景摘要写入失败：${error.message}`) }
  return results
}
