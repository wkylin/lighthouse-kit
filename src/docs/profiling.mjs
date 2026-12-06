// 总览与两版报告共用的时间线和完整堆快照统计。
import { profilingForSummary, profileDetailsForSummary } from '../profiling/index.mjs'
import { redirectMark, shortUrl } from './format.mjs'

const finite = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
const amount = (n, unit = '', scale = 1) => finite(n) ? `${(n / scale).toFixed(1).replace(/\.0$/, '')}${unit}` : '–'
const ms = (n) => amount(n, ' ms')
const bytes = (n) => amount(n, ' KiB', 1024)
const text = (value, limit = 180) => String(value ?? '').replace(/\s+/g, ' ').slice(0, limit).replace(/([\\`*_{}\[\]()<>#!|])/g, '\\$1')
const rows = (value, limit = 10) => Array.isArray(value) ? value.slice(0, limit) : []
const successfulRuns = (page) => (page.runs ?? []).filter((run) => run.ok)
const coverage = (profile, page) => !profile ? '0' : `${amount(profile.runs)}${successfulRuns(page).length ? `/${successfulRuns(page).length}` : ''}`

function location(fn, origin) {
  let result = fn.url ? text(shortUrl(fn.url, origin)) : '脚本未知'
  if (Number.isInteger(fn.lineNumber) && fn.lineNumber >= 0) {
    result += `:${fn.lineNumber + 1}`
    if (Number.isInteger(fn.columnNumber) && fn.columnNumber >= 0) result += `:${fn.columnNumber + 1}`
  }
  return result
}

function sourceHint(fn) {
  if (!fn.source?.file) return '–'
  const location = fn.sourceLocation
    ? `:${fn.sourceLocation.line}:${fn.sourceLocation.column}${fn.sourceLocation.name ? `（${text(fn.sourceLocation.name)}）` : ''}`
    : ''
  const share = (!fn.sourceLocation || fn.sourceLocation.file === fn.source.file) && finite(fn.source.share) && fn.source.share < 1
    ? `（${amount(fn.source.share * 100, '%')}）`
    : ''
  return `${text(fn.sourceLocation?.file ?? fn.source.file)}${location}${share}`
}

function artifactLink(page, detail, kind, basePath) {
  const expected = kind === 'performance' ? 'performance.trace.json' : 'memory.heapsnapshot'
  if (detail?.profile?.artifact !== expected || !Number.isSafeInteger(detail.index) || detail.index < 1) return null
  const slug = String(page.slug).split('/').map(encodeURIComponent).join('/')
  return `[第 ${detail.index} 次 ${expected}](${basePath}/pages/${slug}/run-${detail.index}/${expected})`
}

function performanceDetails(detail, origin, lines) {
  if (!detail) return
  const p = detail.profile
  lines.push(`#### Performance 时间线：第 ${detail.index} 次运行`, '')
  lines.push(`脚本 ${ms(p.scriptingTime)} · 样式与布局 ${ms(p.renderingTime)} · 绘制 ${ms(p.paintingTime)} · 长任务合计 ${ms(p.longTaskTime)} · Layout ${amount(p.layoutCount)} 次 · Paint ${amount(p.paintCount)} 次。`, '')
  const timing = p.functionTiming === 'cpu-sampling' ? '函数采样热点' : p.functionTiming === 'trace-events' ? '函数事件热点' : '函数热点'
  lines.push(`**${timing}**`, '')
  const functions = rows(p.topFunctions, 20)
  if (functions.length) {
    lines.push('| 函数 | 生成文件位置 | 自身耗时 | 累计耗时 | 记录次数 | 源文件线索 |', '|---|---|---|---|---|---|')
    for (const fn of functions) lines.push(`| ${text(fn.functionName || '匿名函数')} | ${location(fn, origin)} | ${ms(fn.selfTime)} | ${ms(fn.totalTime)} | ${amount(fn.calls)} | ${sourceHint(fn)} |`)
    lines.push('', '行列是生成文件的一基位置；源文件关联仅为线索，不代表该源码的精确行号。自身耗时用于排序，累计耗时可能包含子调用；采样记录次数不等于实际函数调用次数。', '')
  } else lines.push('未获得可定位的函数热点；请加载原始 trace 检查采样数据和主线程活动。', '')
  for (const note of rows(p.notes, 4)) lines.push(`- ${text(note, 500)}`)
  if (p.notes?.length) lines.push('')
  const longTasks = rows(p.longTasks, 5)
  if (longTasks.length) {
    lines.push('**长任务明细**', '', '| 起始时间 | 耗时 | 超过 50 ms 的部分 | 脚本线索 |', '|---|---|---|---|')
    for (const task of longTasks) lines.push(`| ${ms(task.startTime)} | ${ms(task.duration)} | ${ms(task.blockingTime)} | ${task.url ? text(shortUrl(task.url, origin)) : '–'} |`)
    lines.push('')
  }
  const gcEvents = rows(p.gcEvents, 5)
  if (gcEvents.length) {
    lines.push('**GC 事件明细**', '', '| 事件 | 起始时间 | 耗时 |', '|---|---|---|')
    for (const event of gcEvents) lines.push(`| ${text(event.name)} | ${ms(event.startTime)} | ${ms(event.duration)} |`)
    lines.push('')
  }
}

function allocationDetails(detail, origin, lines) {
  const functions = rows(detail?.profile?.topFunctions)
  if (!functions.length) return
  lines.push(`#### 分配采样热点：第 ${detail.index} 次运行`, '')
  lines.push('此表来自 Lighthouse 结束后的独立分配采样窗口，与加载 trace 中的 CPU 热点属于不同观测。大小是样本归属的分配字节，不是对象保留大小。', '')
  lines.push('| 函数 | 生成文件位置 | 分配样本字节 | 样本数 | 源文件线索 |', '|---|---|---|---|---|')
  for (const fn of functions) lines.push(`| ${text(fn.functionName || '匿名函数')} | ${location(fn, origin)} | ${bytes(fn.size)} | ${amount(fn.sampleCount)} | ${sourceHint(fn)} |`)
  lines.push('')
}

export function retainingPath(object) {
  if (object.pathStatus === 'unreachable') return '未找到强引用路径；不能据此认定对象没有被保留'
  if (object.pathStatus === 'depth-limit') return '引用路径超过展示深度限制，请在原始堆快照中继续定位'
  const path = rows(object.retainingPath, 30)
  if (!path.length) return '未提供引用路径'
  return path.map((step, i) => `${i ? `— ${text(step.edgeName || step.edgeType || '引用', 80)} → ` : ''}${text(step.name || step.type || '对象', 80)} [${text(step.id, 30)}]`).join(' ')
}

function heapDetails(detail, lines) {
  if (!detail) return
  const p = detail.profile
  lines.push(`#### Memory 完整堆快照：第 ${detail.index} 次运行`, '')
  const types = rows(p.typeStats)
  if (types.length) {
    lines.push('**对象类型统计**', '', '| 类型 | 数量 | 浅大小合计 |', '|---|---|---|')
    for (const row of types) lines.push(`| ${text(row.type)} | ${amount(row.count)} | ${bytes(row.selfSize)} |`)
    lines.push('')
  }
  const constructors = rows(p.topConstructors)
  if (constructors.length) {
    lines.push('**构造器统计**', '', '| 名称 | 类型 | 数量 | 浅大小合计 |', '|---|---|---|---|')
    for (const row of constructors) lines.push(`| ${text(row.name)} | ${text(row.type)} | ${amount(row.count)} | ${bytes(row.selfSize)} |`)
    lines.push('')
  }
  for (const [title, objects] of [['较大对象与引用路径', rows(p.largestObjects, 5)], ['脱离对象与引用路径', rows(p.detachedNodes, 5)]]) {
    if (!objects.length) continue
    lines.push(`**${title}**`, '')
    for (const object of objects) lines.push(`- ${text(object.name || object.type)} [${text(object.id, 30)}] · ${text(object.type)} · 浅大小 ${bytes(object.selfSize)}；${retainingPath(object)}`)
    lines.push('')
  }
  lines.push('浅大小仅为对象自身的字节数，不是 retained size 或可释放收益。引用路径是排除弱引用后的一个可达路径，不是唯一保留原因；单个堆快照不能证明泄漏。', '')
}

/** 各页统计使用中位数，热点和路径保留实际代表运行的来源。 */
export function profilingSection(analysis, lines, { details = false, basePath = '..' } = {}) {
  const pages = analysis.pages.filter((page) => page.ok).map((page) => ({ page, summary: profilingForSummary(page), details: profileDetailsForSummary(page) }))
  const state = pages.some(({ page, summary, details: d }) => summary || d.allocationSampling?.profile?.topFunctions?.length ||
    Object.hasOwn(page, 'profiling') || Object.hasOwn(page.median ?? {}, 'profiling') || successfulRuns(page).some((run) => Object.hasOwn(run, 'profiling')))
  if (!state) return
  lines.push('## Performance 时间线与 Memory 堆快照', '')
  lines.push('表格取成功运行中有效统计值的中位数，缺失数据以“–”表示。函数热点、对象和引用路径来自下方注明的实际运行，不将多次运行拼成一条调用或引用链。', '')
  const performance = pages.some((row) => row.summary?.performance)
  if (performance) {
    lines.push('### 主线程统计', '', '| 页面 | 有效次数 | 录制时长 | 主线程耗时 | 长任务数 | 最长任务 | 阻塞合计 | GC 次数 | GC 耗时 |', '|---|---|---|---|---|---|---|---|---|')
    for (const { page, summary } of pages) {
      const p = summary?.performance
      lines.push(`| ${text(page.page + redirectMark(page, analysis.round.origin))} | ${coverage(p, page)} | ${ms(p?.duration)} | ${ms(p?.mainThreadTime)} | ${amount(p?.longTaskCount)} | ${ms(p?.maxTaskDuration)} | ${ms(p?.blockingTime)} | ${amount(p?.gcCount)} | ${ms(p?.gcTime)} |`)
    }
    lines.push('')
  } else {
    const requested = pages.some(({ page }) => successfulRuns(page).some((run) => run.profiling?.requested?.performance))
    lines.push(requested ? '已请求 Performance 时间线，但没有可用统计，请查看下方采集提示。' : 'Performance 时间线未采集；可通过 profiling.performance 开启。', '')
  }
  lines.push('时间线记录加载阶段实际采集的主线程活动；阻塞合计为该观测区间长任务超过 50 ms 的部分之和，不等于 Lighthouse 模拟 TBT 或真实 INP，也不覆盖任意业务交互。', '')
  const heaps = pages.some((row) => row.summary?.heapSnapshot)
  if (heaps) {
    lines.push('### 完整堆快照统计', '', '| 页面 | 有效次数 | 对象数 | 引用边数 | 浅大小合计 | 脱离节点 |', '|---|---|---|---|---|---|')
    for (const { page, summary } of pages) {
      const p = summary?.heapSnapshot
      lines.push(`| ${text(page.page + redirectMark(page, analysis.round.origin))} | ${coverage(p, page)} | ${amount(p?.nodeCount)} | ${amount(p?.edgeCount)} | ${amount(p?.totalSelfSize, ' MiB', 1024 ** 2)} | ${amount(p?.detachedNodeCount)} |`)
    }
    lines.push('', '完整堆快照统计的是 GC 后的对象图；浅大小不是对象保留大小，脱离节点仍需结合生命周期和重复快照确认。', '')
  } else {
    const requested = pages.some(({ page }) => successfulRuns(page).some((run) => run.profiling?.requested?.heapSnapshot))
    lines.push(requested ? '已请求完整堆快照，但没有可用统计，请查看下方采集提示。' : '完整堆快照未采集；可通过 profiling.heapSnapshot 开启，采集会增加耗时和文件体积。', '')
  }
  for (const { page } of pages) {
    const errors = successfulRuns(page).flatMap((run) => rows(run.profiling?.errors, 5).map((error) => `第 ${run.index} 次：${text(error, 500)}`)).slice(0, 5)
    if (errors.length) lines.push(`- ${text(page.page)} 采集提示：${errors.join('；')}`)
  }
  lines.push('')
  if (!details) return
  for (const { page, details: d } of pages) {
    if (!d.performance && !d.heapSnapshot && !d.allocationSampling?.profile?.topFunctions?.length) continue
    lines.push(`### ${text(page.page)}：运行诊断明细`, '')
    const links = [artifactLink(page, d.performance, 'performance', basePath), artifactLink(page, d.heapSnapshot, 'heapSnapshot', basePath)].filter(Boolean)
    if (links.length) lines.push(`原始文件：${links.join('、')}`, '')
    performanceDetails(d.performance, analysis.round.origin, lines)
    allocationDetails(d.allocationSampling, analysis.round.origin, lines)
    heapDetails(d.heapSnapshot, lines)
  }
  lines.push('原始 trace 可在 DevTools Performance 中加载；memory.heapsnapshot 可在 Memory 中加载，使用 Comparison / Retainers 继续比较对象和保留路径。明细列表仅展示排名靠前的有限项。', '')
}
