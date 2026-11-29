import { scenarioSummariesForPage } from '../scenarios/summary.mjs'
import { fmtMs } from './format.mjs'
import { retainingPath } from './profiling.mjs'

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').slice(0, 500).replace(/([\\`*_{}\[\]()<>#!|])/g, '\\$1')
const mib = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? `${(value / 1024 ** 2).toFixed(2)} MiB` : '–'
export const NAVIGATION_SCOPE = 'Lighthouse 性能分和加载 TBT 衡量导航加载，不能证明加载后的点击变快。实验室场景 INP 只覆盖本次操作和设备条件，不能替代 CrUX 最近 28 天真实访问的第 75 百分位；没有交互观测时 INP 为未知。'

function artifact(page, row, detail, file, basePath, label) {
  if (!detail || !Number.isSafeInteger(detail.index) || detail.index < 1) return ''
  const slug = String(page.slug).split('/').map(encodeURIComponent).join('/')
  return `[${label}](${basePath}/pages/${slug}/run-${detail.index}/scenarios/${encodeURIComponent(row.name)}/${file})`
}

/** 场景标量取中位数；事件分段、身份与引用链来自明确标注的实际运行。 */
export function scenariosSection(analysis, lines, { details = false, basePath = '..' } = {}) {
  lines.push('## 业务交互与生命周期', '', NAVIGATION_SCOPE, '')
  const rows = analysis.pages.flatMap((page) => scenarioSummariesForPage(page).map((row) => ({ page, row })))
  if (!rows.length) {
    lines.push('本轮未执行适用的业务场景或默认探测，交互响应与重复生命周期内存尚未测量。新扫描默认启用键盘焦点探测和 A/B/C 堆快照；请检查是否显式关闭或页面不在自定义场景范围内。', '')
    return
  }
  lines.push('交互阶段使用 Lighthouse timespan、手机视口和 DevTools 实际节流。各指标取成功运行中有效数值的中位数，INP 有效次数不包含没有可测输入的运行；采集失败保留“–”。', '')
  lines.push('| 页面 | 场景 | INP 有效次数 | 实验室 INP | 时段 TBT | 内存有效次数 |', '|---|---|---|---|---|---|')
  for (const { page, row } of rows) lines.push(`| ${text(page.page)} | ${text(row.name)} | ${row.inpRuns}/${row.attempts} | ${fmtMs(row.inp)} | ${fmtMs(row.tbt)} | ${row.memoryRequested ? `${row.memoryRuns}/${row.attempts}` : '未启用'} |`)
  lines.push('')
  for (const { page, row } of rows) {
    lines.push(`### ${text(page.page)} · ${text(row.name)}`, '')
    const builtin = row.scope === 'keyboard-focus'
    if (builtin) lines.push('默认场景：自动执行 Tab 与 Shift+Tab 焦点往返，并比较其前后的 A/B/C 堆快照。测量范围为键盘焦点交互；按钮点击、表单提交和组件打开／关闭需由自定义业务回调覆盖。', '')
    if (!row.compatible) lines.push('场景定义或测量设置不一致，未聚合数值；请保持相同场景和设备条件重新测量。', '')
    if (!row.inpRuns) lines.push('没有可用 INP，无法判断交互响应。请使用 page.click、page.keyboard 等真实输入并等待页面更新；evaluate 中的 element.click() 不产生可信用户输入。', '')
    for (const error of row.errors) lines.push(`- ${text(error)}`)
    if (row.errors.length) lines.push('')
    const interaction = row.interactionDetail
    if (details && interaction) {
      const p = interaction.result.interaction
      const throttle = p.settings?.throttling
      lines.push(`交互证据：第 ${interaction.index} 次运行，每窗口 ${row.repeat} 次操作，${text(p.settings?.throttlingMethod ?? '未知')} 节流，CPU 倍率 ${text(throttle?.cpuSlowdownMultiplier ?? '未知')}。`, '')
      const b = p.breakdown
      if (b) lines.push(`该次运行实验室 INP ${fmtMs(p.inp)}：输入等待 ${fmtMs(b.inputDelay)}，处理 ${fmtMs(b.processingDuration)}，呈现等待 ${fmtMs(b.presentationDelay)}。分段围绕 Lighthouse 选中的输入事件，并覆盖同次交互后续事件的处理边界，未对多次运行的分段分别取中位数。`, '')
      lines.push(`原始交互证据：${artifact(page, row, interaction, 'interaction/lighthouse.html', basePath, 'timespan 报告')}、${artifact(page, row, interaction, 'interaction/performance.trace.json', basePath, '交互 trace')}`, '')
      for (const warning of (Array.isArray(p.warnings) ? p.warnings : []).slice(0, 5)) lines.push(`- ${text(warning)}`)
      if (p.warnings?.length) lines.push('')
    }
    if (!row.memoryRequested) continue
    const memory = row.memoryDetail
    if (!memory) {
      lines.push('生命周期内存采集未完成，无法判断持续保留；请处理采集错误后重试。', '')
      continue
    }
    const m = memory.result.memory
    lines.push(`${builtin ? '通用交互后的内存证据' : '生命周期证据'}：第 ${memory.index} 次运行，在独立页面先预热 1 次，再比较同一文档的 A（基线）、B（${row.repeat} 次操作后）、C（再 ${row.repeat} 次后）三份 GC 后快照。`, '')
    lines.push('| 快照 | 对象数 | 浅大小合计 | 脱离节点 |', '|---|---|---|---|')
    for (const point of m.checkpoints) lines.push(`| ${text(point.name)} | ${text(point.nodeCount)} | ${mib(point.totalSelfSize)} | ${text(point.detachedNodeCount)} |`)
    lines.push('')
    const candidates = m.comparison.growing.filter((row) => row && Array.isArray(row.counts) && row.counts.length === 3 && Array.isArray(row.survivorIds)).slice(0, 20)
    if (candidates.length) {
      lines.push(`发现 ${text(m.comparison.growingCount)} 类持续保留候选：数量连续满足 A < B < C，且 A/B 间新对象在 C 仍存活。优先展示包含脱离节点的构造器。这是进一步检查的线索，尚不能证明内存泄漏。`, '')
      lines.push('| 构造器 | 类型 | A → B → C | A/B 新增且存活至 C |', '|---|---|---|---|')
      for (const candidate of candidates) lines.push(`| ${text(candidate.name)} | ${text(candidate.type)} | ${text(candidate.counts?.join(' → '))} | ${text(candidate.survivorCount)} |`)
      lines.push('')
      if (details) {
        for (const candidate of candidates.slice(0, 5)) lines.push(`- ${text(candidate.name)}：在 C 快照搜索对象 ID ${text(candidate.survivorIds?.join('、'))}，再检查 Retainers。`)
        lines.push('')
      }
    } else lines.push('未发现同时满足连续数量增长和对象跨轮存活的候选；稳定缓存不会仅因存活被判为持续增长。这不代表已经排除泄漏。', '')
    lines.push('检查指向组件的长寿命引用：window 或共享事件总线监听器、定时器、外部节点观察器、连接、订阅、请求和缓存。清理监听器需使用原函数或 AbortController；每次重新连接需新建 controller，两次 bind() 无法相互移除。', '')
    lines.push('浏览器性能条目与引擎缓存也可能增长。按目标组件核实原始快照，并释放测试回调的 ElementHandle／JSHandle；Console 输出与调试句柄自身可能保留节点。', '')
    if (!details) continue
    lines.push(`原始堆快照：${['A', 'B', 'C'].map((name) => artifact(page, row, memory, `memory/${name}.heapsnapshot`, basePath, name)).join('、')}`, '')
    for (const object of (Array.isArray(m.finalHeap?.detachedNodes) ? m.finalHeap.detachedNodes : []).slice(0, 5))
      lines.push(`- C 快照脱离对象 ${text(object.name)} [${text(object.id)}]：${retainingPath(object)}`)
    lines.push('', '浅大小不是 retained size 或可释放收益。A/B/C 的对象 ID 只在该场景的同一会话内比较，不跨页面、扫描次数或轮次比较；明细为有限项。请在 DevTools Memory 的 Comparison / Retainers 中核实保留原因。', '')
  }
}
