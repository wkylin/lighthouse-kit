const SECTION_LABELS = { overview: '总览', pages: '页面', playbook: '行动 Playbook' }
const QUADRANT_LABELS = {
  doFirst: '先处理',
  plan: '安排计划',
  opportunistic: '顺手处理',
  defer: '暂缓',
  unclassified: '未分类',
}
const QUADRANT_REASONS = {
  doFirst: '高影响 × 低改动',
  plan: '高影响 × 高改动',
  opportunistic: '低影响 × 低改动',
  defer: '低影响 × 高改动',
  unclassified: '非性能问题或证据不足',
}

function displayWidth(character) {
  return /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u.test(character) ? 2 : 1
}

function truncate(value, width) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (width <= 1) return text ? '…' : ''
  const characters = Array.from(text)
  const totalWidth = characters.reduce((sum, character) => sum + displayWidth(character), 0)
  if (totalWidth <= width) return text
  let result = ''
  let used = 0
  for (const character of characters) {
    const size = displayWidth(character)
    if (used + size > width - 1) return `${result}…`
    result += character
    used += size
  }
  return result
}

function playbookRows(playbook) {
  const rows = []
  for (const key of ['doFirst', 'plan', 'opportunistic', 'defer', 'unclassified']) {
    for (const item of Array.isArray(playbook?.[key]) ? playbook[key] : []) {
      rows.push({ ...item, finding: item.finding, quadrant: key })
    }
  }
  return rows
}

function pageLabel(page) {
  if (!page.ok || !page.median) return `✕ ${page.page}：${page.error ?? '扫描失败'}`
  const score = page.median.scores?.perf == null ? '性能 –' : `性能 ${Math.round(page.median.scores.perf)}`
  const lcp = page.median.metrics?.lcp == null ? 'LCP –' : `LCP ${(page.median.metrics.lcp / 1000).toFixed(1)} s`
  return `✓ ${page.page} · ${score} · ${lcp}`
}

/**
 * Render a plain-text TUI screen. This function never emits ANSI control sequences.
 * @param {import('../types.mjs').Analysis} analysis
 * @param {import('../types.mjs').PlaybookClassification} playbook
 * @param {{selectedIndex?:number,section?:'overview'|'pages'|'playbook',width?:number}} [options]
 */
export function renderTui(analysis, playbook, { selectedIndex = 0, section = 'overview', width = process.stdout.columns ?? 88 } = {}) {
  const selectedSection = Object.hasOwn(SECTION_LABELS, section) ? section : 'overview'
  const columns = Math.max(48, Math.min(160, Number.isInteger(width) ? width : 88))
  const round = analysis?.round ?? {}
  const pages = Array.isArray(analysis?.pages) ? analysis.pages : []
  const findings = Array.isArray(analysis?.findings) ? analysis.findings : []
  const successful = pages.filter((page) => page.ok).length
  const failed = pages.length - successful
  const rows = playbookRows(playbook)
  const pageSelection = Math.max(0, Math.min(selectedIndex, Math.max(0, pages.length - 1)))
  const playbookSelection = Math.max(0, Math.min(selectedIndex, Math.max(0, rows.length - 1)))
  const lines = [
    `lhkit · ${round.name ?? round.id ?? '诊断摘要'}`,
    `${round.origin ?? '目标地址未记录'} · ${round.formFactor ?? '设备未记录'} · ${round.scanProfile ?? 'default'} 扫描 · 每页 ${round.runs ?? '–'} 次`,
    `页面 ${pages.length} · 成功 ${successful} · 失败 ${failed} · 问题 ${findings.length}`,
    '',
    Object.keys(SECTION_LABELS).map((key) => key === selectedSection ? `[${SECTION_LABELS[key]}]` : ` ${SECTION_LABELS[key]} `).join('  '),
    '─'.repeat(columns),
  ]

  if (selectedSection === 'overview') {
    lines.push('扫描健康', `  页面：${successful}/${pages.length} 成功${failed ? `，${failed} 个失败` : ''}`)
    if (failed) for (const page of pages.filter((item) => !item.ok)) lines.push(`  ! ${page.page}：${page.error ?? '扫描失败'}`)
    lines.push('', '行动 Playbook（估算影响 × 改动难度）')
    for (const quadrant of ['doFirst', 'plan', 'opportunistic', 'defer'])
      lines.push(`  ${QUADRANT_LABELS[quadrant]} · ${QUADRANT_REASONS[quadrant]}：${playbook?.[quadrant]?.length ?? 0} 项`)
    lines.push(`  ${QUADRANT_LABELS.unclassified} · ${QUADRANT_REASONS.unclassified}：${playbook?.unclassified?.length ?? 0} 项`)
    lines.push('', pages.length ? `当前选中页面：${pageLabel(pages[pageSelection])}` : '没有可打开的页面。')
    lines.push('', '按 ↑/↓ 或 k/j 选择打开目标；Enter/o 打开报告；Tab 浏览页面和 Playbook；q 退出。')
  } else if (selectedSection === 'pages') {
    lines.push(`页面结果（${pages.length}）`)
    if (!pages.length) lines.push('  没有页面记录。')
    else pages.forEach((page, index) => lines.push(`${index === pageSelection ? '> ' : '  '}${truncate(pageLabel(page), columns - 3)}`))
    lines.push('', '按 ↑/↓ 或 k/j 选择页面；Enter/o 打开 Lighthouse 报告；Tab 切换分区。')
  } else {
    lines.push(`行动 Playbook（${rows.length} 项）`)
    if (!rows.length) lines.push('  没有 Playbook 项目。')
    rows.forEach((item, index) => {
      const finding = item.finding ?? {}
      lines.push(`${index === playbookSelection ? '> ' : '  '}[${QUADRANT_LABELS[item.quadrant] ?? item.quadrant}] ${truncate(`${finding.title ?? finding.id ?? '未命名问题'} · ${finding.pages?.join('、') ?? ''}`, columns - 5)}`)
      for (const reason of item.reasons ?? []) lines.push(`    ${truncate(`依据：${reason}`, columns - 4)}`)
    })
    lines.push('', '影响值是 Lighthouse 估算；未分类项不会被当作性能收益。按 ↑/↓ 或 k/j 选择；Enter/o 打开报告；Tab 切换分区。')
  }
  if (!findings.length) lines.push('', '本轮没有问题。')
  return lines.map((line) => truncate(line, columns)).join('\n')
}
