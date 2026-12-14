/** Browser client is serialized into the standalone report; it has no imports. */
function wikiBrowserMain() {
  const dataNode = document.getElementById('wiki-data')
  if (!dataNode) return
  let data
  try { data = JSON.parse(dataNode.textContent) } catch { return }
  const nodes = Array.isArray(data.nodes) ? data.nodes : []
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const edges = (Array.isArray(data.edges) ? data.edges : []).filter((edge) => byId.has(edge.source) && byId.has(edge.target))
  const labels = { page: '网站页面', route: '源码路由', file: '源码文件', module: '功能模块', feature: '功能', store: '状态', api: '接口' }
  const relations = { links: '页面链接', renders: '渲染组件', redirects: '重定向', imports: '直接导入', 'same-path': '路径一致（待确认）', contains: '包含', uses: '使用' }
  const provenance = { website: '运行时采集', source: '源码分析', comparison: '路径对照（待确认）' }
  const routeKinds = { definition: '声明路由', alias: '别名', 'redirect-target': '重定向引用目标' }
  const queryKeys = new Set(['lang', 'locale', 'page', 'p', 'tab', 'view', 'category', 'sort', 'order'])
  const validQuery = (query) => [...query].every(([key, value]) => queryKeys.has(key) && /^[A-Za-z0-9._~-]{1,40}$/.test(value))
  const color = { page: '#168075', route: '#356a97', file: '#7458a3', module: '#a06422', feature: '#9b5f24', store: '#8a5920', api: '#a04b68' }
  const id = (value) => document.getElementById(value)
  const element = (tag, value, className) => {
    const result = document.createElement(tag)
    if (value != null) result.textContent = String(value)
    if (className) result.className = className
    return result
  }
  const display = (value) => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  const nodeLabel = (node) => node?.label || node?.path || '未命名'
  const typeLabel = (type) => labels[type] || type || '其他'
  const relationLabel = (type) => relations[type] || type || '关联'
  let selected = nodes.find((node) => node.type === 'page' || node.type === 'route')?.id ?? nodes[0]?.id ?? null
  const typeSelect = id('type')
  for (const type of [...new Set(nodes.map((node) => node.type))].sort()) {
    const option = element('option', typeLabel(type)); option.value = type; typeSelect.append(option)
  }
  id('summary').textContent = `${data.source?.origin || '本地源码'} · ${nodes.length} 个节点 · ${edges.length} 条关系`
  id('scope').textContent = '网站抓取仅表示本次实际访问范围；源码路由和导入是静态定义。登录限制、动态页面、站外链接和扫描上限可能影响覆盖。'
  id('coverage').textContent = JSON.stringify(data.coverage ?? {}, null, 2)
  const choose = (nodeId) => {
    if (!byId.has(nodeId)) return
    selected = nodeId
    renderList()
    renderDetail()
  }
  function renderList() {
    const query = id('search').value.trim().toLocaleLowerCase()
    const type = typeSelect.value
    const result = nodes.filter((node) => (!type || node.type === type) &&
      [node.label, node.path, node.url, node.file, node.description].some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(query)))
    const shown = result.slice(0, 500)
    id('count').textContent = `${result.length} / ${nodes.length}${result.length > shown.length ? '（显示前 500 条，请继续搜索）' : ''}`
    const list = id('node-list')
    list.replaceChildren()
    if (!shown.length) { list.append(element('p', '没有匹配的结果，请更换关键词。', 'muted')); return }
    const fragment = document.createDocumentFragment()
    for (const node of shown) {
      const button = element('button')
      button.type = 'button'
      button.setAttribute('aria-current', String(node.id === selected))
      button.append(element('span', nodeLabel(node)), element('small', `${typeLabel(node.type)}${node.path ? ` · ${node.path}` : ''}`))
      button.addEventListener('click', () => choose(node.id))
      fragment.append(button)
    }
    list.append(fragment)
  }
  const svgNs = 'http://www.w3.org/2000/svg'
  function svgElement(tag, attrs) {
    const node = document.createElementNS(svgNs, tag)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
    return node
  }
  function svgNode(svg, node, x, y) {
    const group = svgElement('g', { class: 'node', role: 'button', tabindex: '0', 'aria-label': `${typeLabel(node.type)}：${nodeLabel(node)}` })
    const box = svgElement('rect', { class: 'box', x: x - 105, y: y - 22, width: 210, height: 44, rx: 8, stroke: color[node.type] || '#0b6b67' })
    const label = svgElement('text', { x, y: y + 5, 'text-anchor': 'middle' })
    const name = nodeLabel(node); label.textContent = name.length > 24 ? `${name.slice(0, 23)}…` : name
    const title = svgElement('title', {}); title.textContent = name
    group.append(title, box, label)
    group.addEventListener('click', () => choose(node.id))
    group.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(node.id) } })
    svg.append(group)
  }
  function graph(current, incoming, outgoing) {
    const svg = id('graph')
    svg.replaceChildren()
    const left = incoming.slice(0, 30), right = outgoing.slice(0, 30)
    const n = Math.max(left.length, right.length, 1), height = Math.max(260, n * 64 + 50), mid = height / 2
    svg.setAttribute('viewBox', `0 0 900 ${height}`)
    svg.setAttribute('aria-label', `${nodeLabel(current)} 的直接关系图，图中每侧最多显示 30 条，完整关系列表在下方`)
    svg.style.height = `${height}px`
    const position = (index, count) => mid + (index - (count - 1) / 2) * 64
    const draw = (edge, direction, index, count) => {
      const y = position(index, count)
      const x1 = direction === 'in' ? 255 : 555, x2 = direction === 'in' ? 345 : 645
      const y1 = direction === 'in' ? y : mid, y2 = direction === 'in' ? mid : y
      svg.append(svgElement('path', { class: 'edge', d: `M ${x1} ${y1} C 450 ${y1} 450 ${y2} ${x2} ${y2}` }))
    }
    left.forEach((edge, index) => draw(edge, 'in', index, left.length))
    right.forEach((edge, index) => draw(edge, 'out', index, right.length))
    left.forEach((edge, index) => svgNode(svg, byId.get(edge.source), 150, position(index, left.length)))
    right.forEach((edge, index) => svgNode(svg, byId.get(edge.target), 750, position(index, right.length)))
    svgNode(svg, current, 450, mid)
  }
  function addField(container, title, value) {
    if (value == null || value === '' || Array.isArray(value) && !value.length) return
    container.append(element('h3', title))
    if (Array.isArray(value)) {
      const list = element('ul')
      for (const entry of value) {
        let content = display(entry)
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          if (typeof entry.text === 'string') content = `${Number.isInteger(entry.level) ? `H${entry.level} · ` : ''}${entry.text}`
          else if (typeof entry.label === 'string') content = `${entry.type ? `${entry.type} · ` : ''}${entry.label}`
        }
        list.append(element('li', content))
      }
      container.append(list)
    } else container.append(element('p', display(value)))
  }
  function renderDetail() {
    const current = byId.get(selected)
    if (!current) { id('node-title').textContent = '没有可显示的节点'; id('node-details').replaceChildren(); id('relations').replaceChildren(); return }
    const incoming = edges.filter((edge) => edge.target === selected && edge.source !== selected)
    const outgoing = edges.filter((edge) => edge.source === selected && edge.target !== selected)
    id('node-title').textContent = nodeLabel(current)
    id('node-meta').textContent = `${typeLabel(current.type)}${provenance[current.provenance] ? ` · ${provenance[current.provenance]}` : ''} · 上游 ${incoming.length} · 下游 ${outgoing.length}`
    const detail = id('node-details'); detail.replaceChildren()
    addField(detail, '说明', current.description)
    addField(detail, '路径', current.path)
    addField(detail, '路由类别', routeKinds[current.routeKind])
    addField(detail, '源码', current.file ? `${current.file}${current.line ? `:${current.line}` : ''}` : '')
    if (current.url) {
      try {
        const url = new URL(current.url)
        const route = url.hash && /^#!?\//.test(url.hash) ? new URL(url.hash.slice(url.hash.startsWith('#!/') ? 2 : 1), 'https://wiki.invalid') : null
        const validHash = !url.hash || Boolean(route && route.origin === 'https://wiki.invalid' && !route.hash && validQuery(route.searchParams))
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && validQuery(url.searchParams) && validHash) {
          detail.append(element('h3', '页面地址'))
          const link = element('a', url.href); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; detail.append(link)
        }
      } catch { /* Ignore unsupported links. */ }
    }
    addField(detail, '页面标题', current.headings)
    addField(detail, '可见控件', current.controls)
    graph(current, incoming, outgoing)
    const relationsList = id('relations'); relationsList.replaceChildren()
    const append = (edge, upstream) => {
      const other = byId.get(upstream ? edge.source : edge.target), li = element('li')
      li.append(document.createTextNode(`${upstream ? '来自' : '指向'} · ${relationLabel(edge.type)}${provenance[edge.provenance] ? ` · ${provenance[edge.provenance]}` : ''} · `))
      const button = element('button', nodeLabel(other)); button.type = 'button'; button.addEventListener('click', () => choose(other.id)); li.append(button)
      if (edge.evidence != null && edge.evidence !== '') li.append(element('span', display(edge.evidence), 'evidence'))
      relationsList.append(li)
    }
    incoming.forEach((edge) => append(edge, true)); outgoing.forEach((edge) => append(edge, false))
    if (!incoming.length && !outgoing.length) relationsList.append(element('li', '当前未采集到直接关系。', 'muted'))
    if (incoming.length > 30 || outgoing.length > 30) relationsList.prepend(element('li', '图中每侧最多展示 30 条，以下为完整关系列表。', 'muted'))
  }
  id('search').addEventListener('input', renderList)
  typeSelect.addEventListener('change', renderList)
  renderList()
  renderDetail()
}

export function wikiClientScript() {
  return `(${wikiBrowserMain.toString()})()`
}
