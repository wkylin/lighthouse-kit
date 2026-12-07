const STATUS_VALUES = ['pending', 'in-progress', 'done', 'deferred']

function isDiagnosticStatus(value) {
  return STATUS_VALUES.includes(value)
}

function normalizeStatuses(statuses) {
  if (statuses == null) return {}
  if (typeof statuses !== 'object' || Array.isArray(statuses)) throw new TypeError('状态必须是对象')
  const normalized = {}
  for (const [id, status] of Object.entries(statuses)) {
    if (!id || !isDiagnosticStatus(status)) throw new TypeError(`问题 ${id || '(空 ID)'} 的状态无效`)
    Object.defineProperty(normalized, id, { value: status, enumerable: true, configurable: true, writable: true })
  }
  return normalized
}

export function buildStatusState(round, statuses = {}) {
  if (!round || typeof round.id !== 'string' || typeof round.roundKey !== 'string') throw new TypeError('轮次身份无效')
  return { version: 1, roundId: round.id, roundKey: round.roundKey, statuses: normalizeStatuses(statuses) }
}

export function validateStatusState(value, round) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('状态 JSON 结构无效')
  if (value.version !== 1) throw new TypeError('状态版本不受支持')
  if (!round || value.roundId !== round.id || value.roundKey !== round.roundKey) throw new TypeError('状态轮次身份不匹配')
  return buildStatusState(round, value.statuses)
}

export function parseStatusImport(text, round, { replace = false } = {}) {
  let parsed
  try {
    parsed = JSON.parse(String(text))
  } catch {
    throw new TypeError('状态 JSON 格式无效')
  }
  const state = validateStatusState(parsed, round)
  if (!replace) throw new TypeError('导入会替换本轮状态，请先确认替换')
  return state
}

export function statusStorageKey(roundKey) {
  return `lhkit:diagnostics:v1:${String(roundKey)}`
}

function playbookRows(playbook) {
  if (Array.isArray(playbook)) return playbook
  if (!playbook || typeof playbook !== 'object') return []
  const rows = []
  for (const quadrant of ['doFirst', 'plan', 'opportunistic', 'defer']) {
    for (const item of Array.isArray(playbook[quadrant]) ? playbook[quadrant] : []) {
      rows.push({
        findingId: item.finding?.id,
        quadrant,
        impact: item.impact,
        effort: item.effort,
        reasons: item.reasons ?? [],
      })
    }
  }
  for (const item of Array.isArray(playbook.unclassified) ? playbook.unclassified : []) {
    rows.push({ findingId: item.finding?.id, quadrant: 'unclassified', impact: item.impact, effort: item.effort, reasons: [item.reason].filter(Boolean) })
  }
  return rows
}

function searchCorpus(finding) {
  const files = (finding.evidence ?? []).flatMap((evidence) => [
    evidence.source?.file,
    evidence.sourceLocation?.file,
    ...(evidence.modules ?? []).map((module) => module.file),
  ])
  return [finding.title, ...files].filter((value) => typeof value === 'string').join('\n').toLocaleLowerCase()
}

export function filterDiagnosticFindings(findings, filters = {}, statuses = {}, playbook = []) {
  const rows = playbookRows(playbook)
  return (Array.isArray(findings) ? findings : []).filter((finding) => {
    if (filters.page && !(finding.pages ?? []).includes(filters.page)) return false
    if (filters.category && finding.category !== filters.category) return false
    const classification = rows.find((item) => item.findingId === finding.id || item.finding?.id === finding.id)
    const impact = classification?.impact ?? 'insufficient'
    const quadrant = classification?.quadrant ?? 'unclassified'
    const status = statuses[finding.id] ?? 'pending'
    if (filters.impact && impact !== filters.impact) return false
    if (filters.quadrant && quadrant !== filters.quadrant) return false
    if (filters.status && status !== filters.status) return false
    if (filters.search && !searchCorpus(finding).includes(String(filters.search).toLocaleLowerCase())) return false
    return true
  })
}

function portableEvidence(evidence) {
  const result = {}
  for (const key of ['url', 'selector', 'label']) if (typeof evidence?.[key] === 'string') result[key] = evidence[key]
  for (const key of ['ms', 'bytes']) if (typeof evidence?.[key] === 'number' && Number.isFinite(evidence[key])) result[key] = evidence[key]
  if (evidence?.source && typeof evidence.source.file === 'string') {
    result.source = {
      file: evidence.source.file,
      ...(typeof evidence.source.share === 'number' ? { share: evidence.source.share } : {}),
    }
  }
  if (evidence?.sourceLocation && typeof evidence.sourceLocation.file === 'string') {
    result.sourceLocation = {
      file: evidence.sourceLocation.file,
      ...(Number.isInteger(evidence.sourceLocation.line) && evidence.sourceLocation.line > 0 ? { line: evidence.sourceLocation.line } : {}),
      ...(Number.isInteger(evidence.sourceLocation.column) && evidence.sourceLocation.column > 0 ? { column: evidence.sourceLocation.column } : {}),
      ...(typeof evidence.sourceLocation.name === 'string' ? { name: evidence.sourceLocation.name } : {}),
    }
  }
  if (Array.isArray(evidence?.modules)) {
    result.modules = evidence.modules.flatMap((module) => typeof module?.file === 'string' ? [{
      file: module.file,
      ...(typeof module.share === 'number' ? { share: module.share } : {}),
      ...(typeof module.thirdParty === 'boolean' ? { thirdParty: module.thirdParty } : {}),
    }] : [])
  }
  return result
}

export function taskPackage(finding, round) {
  const roundData = { id: round?.id, origin: round?.origin }
  if (typeof round?.formFactor === 'string') roundData.formFactor = round.formFactor
  if (typeof round?.scanProfile === 'string') roundData.scanProfile = round.scanProfile
  const savings = {}
  for (const key of ['lcp', 'tbt', 'fcp', 'cls', 'bytes']) {
    if (typeof finding?.savings?.[key] === 'number' && Number.isFinite(finding.savings[key])) savings[key] = finding.savings[key]
  }
  return {
    version: 1,
    round: roundData,
    finding: {
      id: finding?.id,
      title: finding?.title,
      category: finding?.category,
      group: finding?.group,
      pages: Array.isArray(finding?.pages) ? [...finding.pages] : [],
      savings,
      evidence: (finding?.evidence ?? []).map(portableEvidence),
      advice: finding?.advice ?? '',
    },
    instructions: 'Inspect the workspace and verify this issue before changing code. Use the observed evidence and rule advice below; do not assume the estimated savings are measured improvements.',
  }
}

export function vscodeUri(sourceLocation, reportUrl, projectRootRelativeToRound) {
  const rawFile = sourceLocation?.file
  if (typeof rawFile !== 'string' || !rawFile || rawFile.includes('(node_modules)')) return null
  const normalizedFile = rawFile.replace(/\\/g, '/')
  if (normalizedFile.startsWith('/') || /^[A-Za-z]:/.test(normalizedFile) || normalizedFile.split('/').some((part) => part === '..')) return null

  let report
  try { report = new URL(reportUrl) } catch { return null }
  if (report.protocol !== 'file:') return null
  const relativeRoot = typeof projectRootRelativeToRound === 'string' && projectRootRelativeToRound ? projectRootRelativeToRound.replace(/\\/g, '/') : '.'
  const rootPart = relativeRoot.endsWith('/') ? relativeRoot : `${relativeRoot}/`
  let root
  try { root = new URL(rootPart, new URL('.', report)) } catch { return null }
  if (root.protocol !== 'file:') return null
  const encodedFile = normalizedFile.split('/').filter(Boolean).map((part) => encodeURIComponent(part)).join('/')
  let target
  try { target = new URL(encodedFile, root) } catch { return null }
  if (target.protocol !== 'file:' || !target.pathname.startsWith(root.pathname)) return null
  let position = ''
  if (Number.isInteger(sourceLocation.line) && sourceLocation.line > 0) {
    position = `:${sourceLocation.line}`
    if (Number.isInteger(sourceLocation.column) && sourceLocation.column > 0) position += `:${sourceLocation.column}`
  }
  return `vscode://file${target.pathname}${position}`
}

function diagnosticsBrowserMain() {
  const dataElement = document.getElementById('diagnostic-data')
  if (!dataElement) return
  const data = JSON.parse(dataElement.textContent)
  const byId = new Map(data.findings.map((finding) => [finding.id, finding]))
  const labels = {
    status: { pending: '待处理', 'in-progress': '处理中', done: '已完成', deferred: '暂缓' },
    quadrant: { doFirst: '先处理', plan: '安排计划', opportunistic: '顺手处理', defer: '暂缓', unclassified: '未分类' },
    impact: { high: '高', low: '低', insufficient: '证据不足' },
    group: { performance: '性能', accessibility: '无障碍', 'best-practices': '最佳实践', seo: 'SEO', 'agentic-browsing': 'Agentic Browsing', memory: '内存' },
  }
  const id = (name) => document.getElementById(name)
  const list = id('finding-list')
  const count = id('finding-count')
  const detail = id('finding-detail')
  const transfer = id('status-transfer')
  const notice = id('notice')
  const statusLabels = labels.status
  const round = data.round
  const successCount = data.pages.filter((page) => page.ok).length
  const device = round.formFactor === 'desktop' ? '桌面模式' : round.formFactor === 'mobile' ? '手机模式' : '设备未记录'
  const profile = round.scanProfile ? `${round.scanProfile} 扫描` : '扫描范围未记录'
  id('round-meta').textContent = `${round.origin} · ${device} · ${profile} · ${data.pages.length} 个页面（成功 ${successCount}） · Lighthouse ${round.lighthouseVersion ?? '未知版本'}${round.partial ? ' · 部分扫描' : ''}`
  let storage = null
  let storageAvailable = true
  let initialNotice = ''
  let statuses = {}
  try {
    storage = window.localStorage
    const stored = storage.getItem(statusStorageKey(round.roundKey))
    if (stored) statuses = validateStatusState(JSON.parse(stored), round).statuses
  } catch {
    storageAvailable = false
    storage = null
    initialNotice = '浏览器本地存储不可用；状态只保存在本页，离开前请导出 JSON。'
  }
  let selectedId = data.findings[0]?.id ?? null
  const element = (tag, text, className) => {
    const node = document.createElement(tag)
    if (text != null) node.textContent = String(text)
    if (className) node.className = className
    return node
  }
  const setNotice = (message, isError = false) => {
    notice.textContent = message
    notice.classList.toggle('error', isError)
    notice.classList.toggle('success', !isError && Boolean(message))
  }
  if (initialNotice) setNotice(initialNotice, true)
  const classification = (findingId) => data.playbook.find((item) => item.findingId === findingId) ?? null
  const filters = () => ({
    page: id('filter-page').value,
    category: id('filter-category').value,
    impact: id('filter-impact').value,
    quadrant: id('filter-quadrant').value,
    status: id('filter-status').value,
    search: id('filter-search').value.trim(),
  })
  const addOptions = (select, values, placeholder) => {
    select.replaceChildren(new Option(placeholder, ''))
    for (const [value, label] of values) select.add(new Option(label, value))
  }
  const pages = [...new Set(data.pages.map((page) => page.page))].sort()
  const categories = [...new Set(data.findings.map((finding) => finding.category).filter(Boolean))].sort()
  addOptions(id('filter-page'), pages.map((page) => [page, page]), '所有页面')
  addOptions(id('filter-category'), categories.map((category) => [category, labels.group[category] ?? category]), '所有类别')
  const savingsText = (finding) => {
    const savings = finding.savings ?? {}
    const values = []
    for (const key of ['lcp', 'tbt', 'fcp']) if (Number.isFinite(savings[key]) && savings[key] > 0) values.push(`${key.toUpperCase()} 约 ${Math.round(savings[key])} ms`)
    if (Number.isFinite(savings.cls) && savings.cls > 0) values.push(`CLS 约 ${savings.cls.toFixed(3)}`)
    if (Number.isFinite(savings.bytes) && savings.bytes > 0) values.push(`约 ${(savings.bytes / 1024).toFixed(1)} KB`)
    return values.length ? values.join(' · ') : '没有可显示的 Lighthouse 估算收益'
  }
  const sourceLocation = (path, location) => {
    const link = vscodeUri(location ?? { file: path }, window.location.href, data.projectRootRelativeToRound)
    const row = element('p')
    row.append(element('strong', '源文件：'))
    if (link) {
      const anchor = element('a', path, 'source-link')
      anchor.href = link
      row.append(anchor)
    } else row.append(element('code', path))
    if (location && Number.isInteger(location.line) && location.line > 0) row.append(document.createTextNode(`:${location.line}${Number.isInteger(location.column) && location.column > 0 ? `:${location.column}` : ''}`))
    if (location?.name) row.append(document.createTextNode(` · ${location.name}`))
    return row
  }
  const field = (container, label, value) => {
    if (value == null || value === '') return
    const row = element('p')
    row.append(element('strong', `${label}：`), document.createTextNode(String(value)))
    container.append(row)
  }
  const persist = () => {
    if (!storageAvailable || !storage) {
      setNotice('状态只保存在本页；离开前请导出 JSON。', true)
      return false
    }
    try {
      storage.setItem(statusStorageKey(round.roundKey), JSON.stringify(buildStatusState(round, statuses)))
      return true
    } catch {
      storageAvailable = false
      storage = null
      setNotice('状态未能写入本地存储；本页仍保留当前状态，请导出 JSON。', true)
      return false
    }
  }
  const renderDetail = () => {
    detail.replaceChildren()
    const finding = byId.get(selectedId)
    if (!finding) {
      detail.append(element('p', data.findings.length ? '选择一项问题查看证据和处理建议。' : '本轮没有问题。', 'empty-detail'))
      return
    }
    detail.append(element('h2', finding.title))
    const cls = classification(finding.id)
    const groupLabel = labels.group[finding.group] ?? finding.group ?? finding.categoryLabel ?? finding.category
    const meta = element('p', `${finding.categoryLabel ?? finding.category} · ${groupLabel} · ${finding.pages.length} 个页面 · ${labels.impact[cls?.impact ?? 'insufficient']}${cls ? ` · ${labels.quadrant[cls.quadrant] ?? cls.quadrant}` : ''}`, 'finding-meta')
    detail.append(meta)
    const statusRow = element('label', '处理状态')
    statusRow.className = 'status-control'
    const statusSelect = document.createElement('select')
    for (const [value, label] of Object.entries(statusLabels)) statusSelect.add(new Option(label, value))
    statusSelect.value = statuses[finding.id] ?? 'pending'
    statusSelect.addEventListener('change', () => {
      if (statusSelect.value === 'pending') delete statuses[finding.id]
      else statuses[finding.id] = statusSelect.value
      persist()
      renderList()
      renderDetail()
    })
    statusRow.append(statusSelect)
    detail.append(statusRow)
    const overview = element('section', null, 'detail-section')
    overview.append(element('h3', '影响与收益'))
    field(overview, '涉及页面', finding.pages.join('、'))
    field(overview, '影响分数估算', Number.isFinite(finding.impactTotal) ? `${finding.impactTotal}（排序参考）` : null)
    field(overview, 'Lighthouse 估算', savingsText(finding))
    if (cls?.reasons?.length) {
      const reasons = element('ul')
      for (const reason of cls.reasons) reasons.append(element('li', reason))
      overview.append(element('strong', '分类依据'), reasons)
    }
    detail.append(overview)
    const advice = element('section', null, 'detail-section')
    advice.append(element('h3', '建议'), element('p', finding.advice ?? '暂无规则建议。'))
    detail.append(advice)
    if (finding.ai) {
      const ai = element('section', null, 'detail-section ai-advice')
      ai.append(element('h3', `已有 AI 建议${finding.ai.model ? ` · ${finding.ai.model}` : ''}`))
      field(ai, '原因', finding.ai.cause)
      field(ai, '改法', finding.ai.fix)
      if (Array.isArray(finding.ai.verification) && finding.ai.verification.length) field(ai, '验证', finding.ai.verification.join('；'))
      detail.append(ai)
    }
    const evidenceSection = element('section', null, 'detail-section')
    evidenceSection.append(element('h3', '证据'))
    if (!(finding.evidence ?? []).length) evidenceSection.append(element('p', '没有保存逐项证据。'))
    for (const [index, evidence] of (finding.evidence ?? []).entries()) {
      const disclosure = document.createElement('details')
      const summary = element('summary', evidence.label ?? evidence.selector ?? evidence.url ?? `证据 ${index + 1}`)
      disclosure.append(summary)
      field(disclosure, 'URL', evidence.url)
      field(disclosure, '元素', evidence.selector)
      field(disclosure, '观察值', evidence.ms != null ? `${evidence.ms} ms` : evidence.bytes != null ? `${evidence.bytes} bytes` : null)
      if (evidence.sourceLocation?.file) disclosure.append(sourceLocation(evidence.sourceLocation.file, evidence.sourceLocation))
      else if (evidence.source?.file) disclosure.append(sourceLocation(evidence.source.file, null))
      for (const module of evidence.modules ?? []) {
        const share = Number.isFinite(module.share) ? ` · ${(module.share * 100).toFixed(0)}%` : ''
        field(disclosure, module.thirdParty ? '第三方模块' : '模块', `${module.file}${share}`)
      }
      evidenceSection.append(disclosure)
    }
    detail.append(evidenceSection)
    const copy = element('button', '复制 AI 任务包', 'primary')
    copy.type = 'button'
    copy.addEventListener('click', async () => {
      const text = JSON.stringify(taskPackage(finding, round), null, 2)
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
        await navigator.clipboard.writeText(text)
        setNotice('任务包已复制；其中不包含源码内容，也不会调用模型 API。')
      } catch {
        transfer.hidden = false
        transfer.value = text
        transfer.focus()
        transfer.select()
        setNotice('剪贴板不可用。任务包已放入下方文本框，可手动复制；其中不包含源码内容。', true)
      }
    })
    detail.append(copy)
  }
  const renderList = () => {
    const rows = filterDiagnosticFindings(data.findings, filters(), statuses, data.playbook)
    if (!rows.some((finding) => finding.id === selectedId)) selectedId = rows[0]?.id ?? null
    count.textContent = `显示 ${rows.length} / ${data.findings.length} 项`
    list.replaceChildren()
    if (!rows.length) list.append(element('li', '没有符合筛选条件的问题。', 'empty-list'))
    for (const finding of rows) {
      const item = document.createElement('li')
      const button = element('button', null, `finding-row${finding.id === selectedId ? ' selected' : ''}`)
      button.type = 'button'
      button.dataset.findingId = finding.id
      button.setAttribute('aria-pressed', String(finding.id === selectedId))
      button.append(element('span', finding.title, 'finding-title'))
      const cls = classification(finding.id)
      button.append(element('span', `${labels.status[statuses[finding.id] ?? 'pending']} · ${finding.categoryLabel ?? finding.category} · ${labels.impact[cls?.impact ?? 'insufficient']}`, 'finding-row-meta'))
      item.append(button)
      list.append(item)
    }
    renderDetail()
  }
  for (const key of ['filter-page', 'filter-category', 'filter-impact', 'filter-quadrant', 'filter-status']) id(key).addEventListener('change', renderList)
  id('filter-search').addEventListener('input', renderList)
  id('export-status').addEventListener('click', () => {
    transfer.hidden = false
    transfer.value = JSON.stringify(buildStatusState(round, statuses), null, 2)
    transfer.focus()
    transfer.select()
    setNotice('状态 JSON 已准备好，请复制文本框内容保存。')
  })
  id('import-status').addEventListener('click', () => {
    if (!window.confirm('导入会替换本轮已有的问题状态，确定继续吗？')) return
    try {
      const imported = parseStatusImport(transfer.value, round, { replace: true })
      statuses = imported.statuses
      const saved = persist()
      renderList()
      if (saved) setNotice('状态已导入。')
    } catch (error) {
      setNotice(error.message || '状态 JSON 无效。', true)
    }
  })
  renderList()
}

export function diagnosticsClientScript() {
  const helpers = [
    isDiagnosticStatus,
    normalizeStatuses,
    buildStatusState,
    validateStatusState,
    parseStatusImport,
    statusStorageKey,
    playbookRows,
    searchCorpus,
    filterDiagnosticFindings,
    portableEvidence,
    taskPackage,
    vscodeUri,
  ].map((fn) => fn.toString()).join('\n')
  return `const STATUS_VALUES=${JSON.stringify(STATUS_VALUES)};\n${helpers}\n(${diagnosticsBrowserMain.toString()})();`
}
