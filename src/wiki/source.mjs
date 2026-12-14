// Conservative, non-executing source graph. Dynamic JavaScript remains unknown.
import fs from 'node:fs/promises'
import path from 'node:path'

const OMIT = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', 'vendor', 'public'])
const EXT = /\.(?:[cm]?[jt]sx?|vue)$/i
const MAX_FILE = 1024 * 1024
const posix = value => value.split(path.sep).join('/')
const inside = (root, value) => value === root || value.startsWith(`${root}${path.sep}`)
const validRoute = value => typeof value === 'string' && value.length < 500 &&
  /^[\w./:*?()+-]*$/.test(value) && !value.includes('..') && !value.includes('//') &&
  !/(?:^|\/)\.env(?:\/|$)/i.test(value) && !/\?(?!\/|$)/.test(value.replace(/:[A-Za-z_][\w]*(?:\([^)]*\))?\?/g, ''))
  && !value.split('/').some(part => /^[A-Za-z0-9_-]{36,}$/.test(part) && /[0-9]/.test(part) && /[A-Za-z]/.test(part))
const joinRoute = (parent, child) => {
  if (child.startsWith('/')) return child || '/'
  return `${parent === '/' ? '' : parent}/${child}`.replace(/\/$/, '') || '/'
}

function tokenize(source, signal) {
  const tokens = []
  let i = 0, line = 1, iterations = 0
  const emit = (kind, value, at, ln) => tokens.push({ kind, value, at, line: ln })
  while (i < source.length) {
    if ((iterations++ & 4095) === 0) signal?.throwIfAborted()
    const c = source[i], at = i, ln = line
    if (/\s/.test(c)) { if (c === '\n') line++; i++; continue }
    if (c === '/' && source[i + 1] === '/') { i += 2; while (i < source.length && source[i] !== '\n') i++; continue }
    if (c === '/' && source[i + 1] === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { if (source[i++] === '\n') line++ }
      i += 2; continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c; i++; let value = '', dynamic = false
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') { value += source[i + 1] ?? ''; i += 2; continue }
        if (quote === '`' && source[i] === '$' && source[i + 1] === '{') dynamic = true
        if (source[i] === '\n') line++
        value += source[i++]
      }
      if (source[i] === quote) i++
      emit(dynamic ? 'dynamic' : 'string', value, at, ln); continue
    }
    if (/[A-Za-z_$]/.test(c)) { i++; while (i < source.length && /[\w$]/.test(source[i])) i++; emit('id', source.slice(at, i), at, ln); continue }
    if (source.startsWith('...', i)) { i += 3; emit('punct', '...', at, ln); continue }
    if (source.startsWith('=>', i)) { i += 2; emit('punct', '=>', at, ln); continue }
    i++; emit('punct', c, at, ln)
  }
  const stack = []
  const matching = { ')': '(', ']': '[', '}': '{' }
  for (let n = 0; n < tokens.length; n++) {
    const t = tokens[n]
    if (['(', '[', '{'].includes(t.value)) stack.push(n)
    else if (matching[t.value] && stack.length && tokens[stack.at(-1)].value === matching[t.value]) {
      const start = stack.pop(); tokens[start].pair = n; t.pair = start
    }
  }
  return tokens
}

function splitTop(tokens, start, end) {
  const parts = []; let begin = start
  for (let i = start; i < end; i++) {
    if (tokens[i].pair != null && tokens[i].pair > i) { i = tokens[i].pair; continue }
    if (tokens[i].value === ',') { if (begin < i) parts.push([begin, i]); begin = i + 1 }
  }
  if (begin < end) parts.push([begin, end])
  return parts
}

function properties(tokens, start, end) {
  const out = new Map()
  for (const [a, b] of splitTop(tokens, start + 1, end)) {
    if ((tokens[a]?.kind === 'id' || tokens[a]?.kind === 'string') && tokens[a + 1]?.value === ':')
      out.set(tokens[a].value, [a + 2, b])
  }
  return out
}

function parseUnit(source, file, signal) {
  const tokens = tokenize(source, signal), variables = new Map(), imports = new Map(), lazy = new Map(), exports = new Map()
  for (let i = 0; i < tokens.length; i++) {
    if ((i & 4095) === 0) signal?.throwIfAborted()
    if (tokens[i].value === 'import' && tokens[i + 1]?.value !== '(' && tokens[i + 1]?.kind === 'id') {
      const name = tokens[i + 1].value
      for (let j = i + 2; j < Math.min(tokens.length, i + 30); j++) {
        if (tokens[j].value === 'from' && tokens[j + 1]?.kind === 'string') { imports.set(name, { spec: tokens[j + 1].value, imported: 'default', line: tokens[i].line }); break }
        if (tokens[j].value === ';') break
      }
    }
    if (tokens[i].value === 'import' && tokens[i + 1]?.value === '{' && tokens[i + 1].pair != null) {
      const end = tokens[i + 1].pair, from = tokens[end + 1]?.value === 'from' ? tokens[end + 2] : null
      if (from?.kind === 'string') for (const [a, b] of splitTop(tokens, i + 2, end)) {
        if (tokens[a]?.kind !== 'id') continue
        const alias = tokens[a + 1]?.value === 'as' && a + 2 < b ? tokens[a + 2].value : tokens[a].value
        imports.set(alias, { spec: from.value, imported: tokens[a].value, line: tokens[i].line })
      }
    }
    if (tokens[i].value === 'export' && tokens[i + 1]?.value === '{' && tokens[i + 1].pair != null) {
      const end = tokens[i + 1].pair, from = tokens[end + 1]?.value === 'from' ? tokens[end + 2] : null
      if (from?.kind === 'string') for (const [a, b] of splitTop(tokens, i + 2, end)) {
        if (tokens[a]?.kind !== 'id') continue
        const alias = tokens[a + 1]?.value === 'as' && a + 2 < b ? tokens[a + 2].value : tokens[a].value
        exports.set(alias, { spec: from.value, imported: tokens[a].value })
      }
    }
    if (!['const', 'let', 'var'].includes(tokens[i].value) || tokens[i + 1]?.kind !== 'id') continue
    const name = tokens[i + 1].value
    let eq = i + 2
    while (eq < Math.min(tokens.length, i + 80) && tokens[eq].value !== '=' && tokens[eq].value !== ';') {
      if (tokens[eq].pair != null && tokens[eq].pair > eq) eq = tokens[eq].pair
      eq++
    }
    if (tokens[eq]?.value !== '=') continue
    const start = eq + 1; let end = start
    while (end < tokens.length) {
      if (tokens[end].pair != null && tokens[end].pair > end) { end = tokens[end].pair + 1; continue }
      if (tokens[end].value === ';' || (tokens[end].line > tokens[start]?.line && ['export', 'const', 'let', 'var'].includes(tokens[end].value))) break
      end++
    }
    variables.set(name, [start, end])
    for (let j = start; j < end - 2; j++) {
      if (tokens[j].value === 'import' && tokens[j + 1]?.value === '(' && tokens[j + 2]?.kind === 'string') {
        lazy.set(name, tokens[j + 2].value); break
      }
    }
  }
  return { file, source, tokens, variables, imports, lazy, exports }
}

async function collect(root, maxFiles, maxBytes, signal) {
  const files = [], warnings = []; let limited = false
  async function walk(dir, depth) {
    signal?.throwIfAborted()
    if (depth > 25 || files.length >= maxFiles) { limited = true; return }
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { warnings.push('部分目录无法读取'); return }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      signal?.throwIfAborted()
      if (files.length >= maxFiles) { limited = true; return }
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || OMIT.has(entry.name)) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(abs, depth + 1)
      else if (entry.isFile() && EXT.test(entry.name)) {
        const st = await fs.stat(abs)
        if (st.size > maxBytes) { warnings.push('存在超过大小上限的源码文件'); continue }
        files.push(posix(path.relative(root, abs)))
      }
    }
  }
  await walk(root, 0)
  return { files, warnings, limited }
}

/** Analyze local route definitions without importing or evaluating the target project. */
export async function analyzeSource(inputRoot, options = {}) {
  const signal = options.signal
  signal?.throwIfAborted()
  const root = await fs.realpath(inputRoot)
  const maxFiles = Math.min(Math.max(Number(options.maxFiles) || 5000, 1), 10000)
  const maxBytes = Math.min(Math.max(Number(options.maxFileBytes) || MAX_FILE, 1), MAX_FILE)
  const collected = await collect(root, maxFiles, maxBytes, signal)
  const fileSet = new Set(collected.files), units = new Map(), nodes = new Map(), edges = new Map()
  const warnings = [...collected.warnings], pending = [], seen = new Set(), names = new Map(), namedRedirects = []
  let unknown = 0
  const addNode = node => { nodes.set(node.id, { ...nodes.get(node.id), ...node }); return node.id }
  const routeReference = route => {
    const id = `route:${route}`
    if (!nodes.has(id)) addNode({ id, type: 'route', label: route, path: route, routeKind: 'redirect-target', description: '仅作为重定向目标被引用，未确认存在独立路由声明。' })
    return id
  }
  const addEdge = (source, target, type, file, line) => {
    if (!source || !target || source === target) return
    const key = `${source}\0${target}\0${type}`
    if (!edges.has(key)) edges.set(key, { source, target, type, evidence: `${file}:${line}` })
  }
  const relative = file => posix(path.relative(root, file))
  const warnUnknown = () => { unknown++ }
  async function unit(file) {
    signal?.throwIfAborted()
    if (units.has(file)) return units.get(file)
    if (!fileSet.has(file)) return null
    const absolute = path.join(root, file)
    let actual, info
    try { [actual, info] = await Promise.all([fs.realpath(absolute), fs.lstat(absolute)]) } catch { warnings.push('部分源码在读取时不可用'); return null }
    if (!inside(root, actual) || actual !== absolute || info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) {
      warnings.push('已跳过不安全或超过大小限制的源码路径'); return null
    }
    let source
    try { source = await fs.readFile(actual, { encoding: 'utf8', signal }) }
    catch { signal?.throwIfAborted(); warnings.push('部分源码在读取时不可用'); return null }
    signal?.throwIfAborted()
    const parsed = parseUnit(source, file, signal); units.set(file, parsed); return parsed
  }
  function resolve(sourceFile, spec) {
    if (!spec || typeof spec !== 'string' || spec.includes('\\') || spec.includes('\0')) return null
    let abs
    if (spec.startsWith('@/')) abs = path.resolve(root, 'src', spec.slice(2))
    else if (spec.startsWith('~/')) abs = path.resolve(root, 'src', spec.slice(2))
    else if (spec.startsWith('@core/')) abs = path.resolve(root, 'packages/core/src', spec.slice(6))
    else if (spec.startsWith('.')) abs = path.resolve(root, path.dirname(sourceFile), spec)
    else return null
    if (!inside(root, abs)) return null
    for (const next of [abs, ...['.vue', '.tsx', '.jsx', '.ts', '.js', '.mjs'].map(ext => abs + ext), ...['index.ts', 'index.tsx', 'index.js'].map(name => path.join(abs, name))]) {
      const rel = relative(next)
      if (fileSet.has(rel)) return rel
    }
    return null
  }
  const scalar = (t, range) => range && range[1] === range[0] + 1 && t[range[0]]?.kind === 'string' ? t[range[0]].value : null
  const addFile = (file, line) => addNode({ id: `file:${file}`, type: 'file', label: path.basename(file), file, ...(line ? { line } : {}) })
  function routePath(value, parent) {
    if (!validRoute(value)) { warnUnknown(); return null }
    return joinRoute(parent, value)
  }
  async function resolveComponent(u, range) {
    if (!range) return null
    const t = u.tokens, [a, b] = range
    for (let i = a; i < b; i++) {
      if (t[i].value === 'import' && t[i + 1]?.value === '(' && t[i + 2]?.kind === 'string') return resolve(u.file, t[i + 2].value)
    }
    const candidate = t[a]?.value === '<' ? t[a + 1]?.value : t[a]?.value
    const spec = u.lazy.get(candidate) ?? u.imports.get(candidate)?.spec
    return spec ? resolve(u.file, spec) : null
  }
  async function exported(unitValue, name, trail = new Set()) {
    const key = `${unitValue.file}:${name}`
    if (trail.has(key)) return null
    trail.add(key)
    if (unitValue.variables.has(name)) return { unit: unitValue, range: unitValue.variables.get(name) }
    const next = unitValue.exports.get(name), file = next && resolve(unitValue.file, next.spec), target = file && await unit(file)
    return target ? exported(target, next.imported, trail) : null
  }
  async function variableTarget(u, name) {
    if (u.variables.has(name)) return { unit: u, range: u.variables.get(name) }
    const imported = u.imports.get(name), file = imported && resolve(u.file, imported.spec), other = file && await unit(file)
    return other ? exported(other, imported.imported) : null
  }
  // Recognize a limited `seeds.map(item => ({ path: item.path, ... }))`
  // projection without executing the callback; conditional branches remain partial.
  async function mapProjection(u, a, b, parent) {
    const t = u.tokens
    if (t[a]?.kind !== 'id' || t[a + 1]?.value !== '.' || t[a + 2]?.value !== 'map' ||
        t[a + 3]?.value !== '(' || t[a + 3].pair !== b - 1) return false
    const source = await variableTarget(u, t[a].value)
    if (!source) return false
    const seedTokens = source.unit.tokens, [start, end] = source.range
    if (seedTokens[start]?.value !== '[' || seedTokens[start].pair !== end - 1) return false
    const arg = a + 4, parameter = t[arg]?.value === '(' ? t[arg + 1]?.value : t[arg]?.value
    if (!parameter || !/^[A-Za-z_$][\w$]*$/.test(parameter)) return false
    let arrow = arg
    while (arrow < b && t[arrow].value !== '=>') arrow++
    if (arrow >= b) return false
    const projection = new Map()
    for (let i = arrow + 1; i < b - 4; i++) {
      if (!['path', 'name', 'component', 'redirect'].includes(t[i].value) || t[i + 1]?.value !== ':') continue
      if (t[i + 2]?.value === parameter && t[i + 3]?.value === '.' && t[i + 4]?.kind === 'id') {
        const previous = projection.get(t[i].value)
        if (previous && previous.field !== t[i + 4].value) return false
        projection.set(t[i].value, { field: t[i + 4].value })
      } else if (t[i].value === 'component' && t[i + 2]?.kind === 'id' && t[i + 3]?.value === '[' &&
                 t[i + 4]?.value === parameter && t[i + 5]?.value === '.' && t[i + 6]?.kind === 'id' && t[i + 7]?.value === ']') {
        projection.set('component', { dictionary: t[i + 2].value, field: t[i + 6].value })
      } else if (t[i].value === 'path') return false
    }
    if (!projection.has('path')) return false
    const seeds = splitTop(seedTokens, start + 1, end - 1)
    if (!seeds.length || seeds.some(([x, y]) => seedTokens[x]?.value !== '{' || seedTokens[x].pair !== y - 1)) return false
    for (const [x, y] of seeds) {
      signal?.throwIfAborted()
      const props = properties(seedTokens, x, y - 1)
      const value = scalar(seedTokens, props.get(projection.get('path').field))
      if (value === null) { warnUnknown(); continue }
      const current = routePath(value, parent)
      if (!current) continue
      const line = seedTokens[x].line
      const id = addNode({ id: `route:${current}`, type: 'route', label: current, path: current, routeKind: 'definition', file: source.unit.file, line,
        description: '由静态数组与 map 投影推导；运行时条件和守卫仍需验证。' })
      const nameProjection = projection.get('name'), name = nameProjection && scalar(seedTokens, props.get(nameProjection.field))
      if (name) names.set(name, current)
      const redirectProjection = projection.get('redirect'), redirect = redirectProjection && scalar(seedTokens, props.get(redirectProjection.field))
      if (redirect && validRoute(redirect)) {
        const target = routePath(redirect, current)
        if (target) addEdge(id, routeReference(target), 'redirects', u.file, t[a].line)
      }
      const componentProjection = projection.get('component')
      let component = null
      if (componentProjection?.field && !componentProjection.dictionary)
        component = await resolveComponent(source.unit, props.get(componentProjection.field))
      else if (componentProjection?.dictionary) {
        const key = scalar(seedTokens, props.get(componentProjection.field)), dict = u.variables.get(componentProjection.dictionary)
        if (key && dict && t[dict[0]]?.value === '{' && t[dict[0]].pair === dict[1] - 1)
          component = await resolveComponent(u, properties(t, dict[0], dict[1] - 1).get(key))
      }
      if (component) { addEdge(id, addFile(component), 'renders', u.file, t[a].line); pending.push(component) }
      else if (!redirect) warnUnknown()
    }
    warnings.push('部分路由来自静态 map 投影，运行时条件与生成逻辑需单独验证')
    warnUnknown()
    return true
  }
  async function expression(u, range, parent, depth) {
    signal?.throwIfAborted()
    if (!range || depth > 30) { warnUnknown(); return }
    const t = u.tokens, [a, b] = range
    if (a >= b) return
    const visitKey = `${u.file}:${a}:${b}:${parent}`
    if (seen.has(visitKey)) { warnUnknown(); return }
    seen.add(visitKey)
    try {
      if (await mapProjection(u, a, b, parent)) return
      if (t[a].value === '[' && t[a].pair === b - 1) {
        for (const [x, y] of splitTop(t, a + 1, b - 1)) await expression(u, [t[x]?.value === '...' ? x + 1 : x, y], parent, depth + 1)
        return
      }
      if (t[a].value === '{' && t[a].pair === b - 1) {
        const p = properties(t, a, b - 1), value = scalar(t, p.get('path'))
        if (value === null) {
          if (p.has('path')) warnUnknown()
          if (p.has('routes')) await expression(u, p.get('routes'), parent, depth + 1)
          return
        }
        const current = routePath(value, parent)
        if (!current) return
        const line = t[a].line, id = addNode({ id: `route:${current}`, type: 'route', label: current, path: current, routeKind: 'definition', file: u.file, line, description: '静态路由声明；运行时是否可达需验证。' })
        const name = scalar(t, p.get('name'))
        if (name) names.set(name, current)
        if (p.has('beforeEnter')) { warnings.push('部分路由包含运行时守卫，实际可达性需要单独验证'); warnUnknown() }
        if (p.has('component') || p.has('element') || p.has('lazy')) {
          const component = await resolveComponent(u, p.get('component') ?? p.get('element') ?? p.get('lazy'))
          if (component) { addEdge(id, addFile(component), 'renders', u.file, line); pending.push(component) }
          else warnUnknown()
        }
        if (p.has('redirect')) {
          const redirect = scalar(t, p.get('redirect'))
          if (redirect !== null && validRoute(redirect)) {
            const target = routePath(redirect, current)
            if (target) addEdge(id, routeReference(target), 'redirects', u.file, line)
          } else {
            const [x, y] = p.get('redirect')
            const targetName = t[x]?.value === '{' && t[x].pair === y - 1 ? scalar(t, properties(t, x, y - 1).get('name')) : null
            if (targetName) namedRedirects.push({ id, name: targetName, file: u.file, line })
            else warnUnknown()
          }
        }
        if (p.has('alias')) {
          const [x, y] = p.get('alias'); const aliases = t[x]?.value === '[' && t[x].pair === y - 1 ? splitTop(t, x + 1, y - 1) : [[x, y]]
          for (const r of aliases) {
            const alias = scalar(t, r)
            if (alias === null || !validRoute(alias)) { warnUnknown(); continue }
            const target = routePath(alias, parent)
            if (target) {
              const aliasId = `route:${target}`
              if (!nodes.has(aliasId)) addNode({ id: aliasId, type: 'route', label: target, path: target, routeKind: 'alias', file: u.file, line, description: '静态路由别名，不单独计为页面。' })
              addEdge(aliasId, id, 'alias', u.file, line)
            }
          }
        }
        if (p.has('children')) await expression(u, p.get('children'), current, depth + 1)
        return
      }
      if (t[a].kind === 'id' && b === a + 1) {
        const value = u.variables.get(t[a].value)
        if (value) return await expression(u, value, parent, depth + 1)
        const imported = u.imports.get(t[a].value)
        if (imported) {
          const file = resolve(u.file, imported.spec), other = file && await unit(file), target = other && await exported(other, imported.imported)
          if (target) return await expression(target.unit, target.range, parent, depth + 1)
        }
        warnUnknown(); return
      }
      // Router constructors can wrap a literal array or object.
      if (t[a].kind === 'id' && /^(?:createRouter|createBrowserRouter|createHashRouter|useRoutes)$/.test(t[a].value) && t[a + 1]?.value === '(' && t[a + 1].pair === b - 1) {
        return await expression(u, [a + 2, b - 1], parent, depth + 1)
      }
      warnUnknown()
    } finally { seen.delete(visitKey) }
  }

  const routeFiles = collected.files.filter(file => /(?:^|\/)(?:router|routes?)(?:\/|\.[cm]?[jt]sx?$)/i.test(file) || /(?:^|\/)App\.[jt]sx?$/.test(file))
  for (const file of routeFiles) await unit(file)
  const basicUnits = [...units.values()].filter(u => u.variables.has('basicRoutes'))
  const entryUnits = basicUnits.length ? basicUnits : [...units.values()].filter(u => u.variables.has('routes'))
  if (entryUnits.length) {
    for (const u of entryUnits) await expression(u, u.variables.get('basicRoutes') ?? u.variables.get('routes'), '/', 0)
  } else {
    for (const u of units.values()) for (const [name, value] of u.variables) {
      if (/(?:routes|router)$/i.test(name)) await expression(u, value, '/', 0)
    }
    if (routeFiles.length) warnings.push('未找到可确定的路由根，已按静态路由声明保守分析')
  }

  // React <Route path="..." element={<Page/>}> syntax; only literal attributes.
  for (const u of [...units.values()].filter(x => /\.[jt]sx$/.test(x.file))) {
    const stack = ['/'], angleStarts = new Set(u.tokens.filter(token => token.value === '<').map(token => token.at)); const tag = /<\/?Route\b(?:[^{}>"']|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*>/g
    for (const match of u.source.matchAll(tag)) {
      signal?.throwIfAborted()
      if (!angleStarts.has(match.index)) continue
      const text = match[0]
      if (text.startsWith('</')) { if (stack.length > 1) stack.pop(); continue }
      const value = /\bpath\s*=\s*(["'])(.*?)\1/.exec(text)?.[2]
      if (value == null) { warnUnknown(); if (!text.endsWith('/>')) stack.push(stack.at(-1)); continue }
      const current = routePath(value, stack.at(-1))
      if (!current) continue
      const line = u.source.slice(0, match.index).split('\n').length
      const id = addNode({ id: `route:${current}`, type: 'route', label: current, path: current, routeKind: 'definition', file: u.file, line, description: '静态 JSX 路由声明；运行时是否可达需验证。' })
      const component = /\belement\s*=\s*\{\s*<([A-Za-z_$][\w$]*)/.exec(text)?.[1]
      const spec = component && (u.imports.get(component)?.spec ?? u.lazy.get(component)), file = spec && resolve(u.file, spec)
      if (file) { addEdge(id, addFile(file), 'renders', u.file, line); pending.push(file) } else if (component) warnUnknown()
      if (!text.endsWith('/>')) stack.push(current)
    }
  }

  // Conventional file routes are only considered when the project's own manifest
  // declares the framework. Configuration, middleware and metadata can override them.
  let manifest = null
  try {
    const manifestPath = path.join(root, 'package.json')
    const info = await fs.lstat(manifestPath)
    if (info.isFile() && !info.isSymbolicLink() && info.size <= 256 * 1024 && await fs.realpath(manifestPath) === manifestPath)
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  } catch { /* A missing/invalid manifest cannot prove a framework. */ }
  signal?.throwIfAborted()
  const deps = { ...(manifest?.dependencies ?? {}), ...(manifest?.devDependencies ?? {}) }
  const next = Object.hasOwn(deps, 'next'), nuxt = Object.hasOwn(deps, 'nuxt')
  let fileBased = false
  function fileRoute(parts, framework) {
    const segments = []
    for (const part of parts) {
      if (!part || part === 'index') continue
      if (part.startsWith('@') || /^\(\.{1,3}\)/.test(part)) { warnUnknown(); return null }
      if (/^\([^/]+\)$/.test(part)) {
        if (framework === 'next') continue
        warnUnknown(); return null
      }
      let match
      if ((match = /^\[\[\.\.\.([A-Za-z_]\w*)\]\]$/.exec(part))) segments.push(`:${match[1]}*`)
      else if ((match = /^\[\.\.\.([A-Za-z_]\w*)\]$/.exec(part))) segments.push(`:${match[1]}${framework === 'next' ? '+' : '*'}`)
      else if ((match = /^\[([A-Za-z_]\w*)\]$/.exec(part))) segments.push(`:${match[1]}`)
      else if (/^[A-Za-z0-9_-]+$/.test(part) && !part.startsWith('_')) segments.push(part)
      else { warnUnknown(); return null }
    }
    const result = `/${segments.join('/')}`
    return validRoute(result) ? result : null
  }
  for (const file of collected.files) {
    signal?.throwIfAborted()
    let parts = null, framework = null
    if (next) {
      const app = /^(?:src\/)?app\/(?:(.*?)\/)?page\.[jt]sx?$/.exec(file)
      const pages = /^(?:src\/)?pages\/(.+)\.[jt]sx?$/.exec(file)
      if (app) { framework = 'next'; parts = (app[1] ?? '').split('/').filter(Boolean) }
      else if (pages && !/^(?:api\/|_)/.test(pages[1])) { framework = 'next'; parts = pages[1].split('/') }
    }
    if (!parts && nuxt) {
      const pages = /^(?:src\/)?pages\/(.+)\.vue$/.exec(file)
      if (pages) { framework = 'nuxt'; parts = pages[1].split('/') }
    }
    if (!parts) continue
    fileBased = true
    const current = fileRoute(parts, framework)
    if (!current) continue
    const id = addNode({ id: `route:${current}`, type: 'route', label: current, path: current, routeKind: 'definition', file, line: 1,
      description: `${framework === 'next' ? 'Next.js' : 'Nuxt'} 默认文件路由推导；路由配置及页面元数据可能改变实际路径。` })
    addEdge(id, addFile(file), 'renders', file, 1); pending.push(file)
  }
  if (fileBased) warnings.push('文件路由按 Next.js/Nuxt 默认目录推导；框架配置、路由覆写及运行时行为未执行')

  for (const redirect of namedRedirects) {
    signal?.throwIfAborted()
    const target = names.get(redirect.name)
    if (target) addEdge(redirect.id, routeReference(target), 'redirects', redirect.file, redirect.line)
    else warnUnknown()
  }

  // Direct imports from identified route components only; no source text is emitted.
  for (const file of new Set(pending)) {
    signal?.throwIfAborted()
    const u = await unit(file)
    if (!u) continue
    for (const { spec, line } of u.imports.values()) {
      const target = resolve(file, spec)
      if (!target) continue
      const parts = target.split('/'), index = parts.indexOf('features')
      const group = index >= 0 && parts[index + 1] ? parts.slice(0, index + 2).join('/') : posix(path.dirname(target))
      const id = addNode({ id: `module:${group}`, type: 'module', label: path.basename(group), file: target })
      addEdge(`file:${file}`, id, 'imports', file, line)
    }
  }
  if (collected.limited) warnings.push('源码扫描达到文件或目录深度上限')
  if (unknown) warnings.push(`存在 ${unknown} 处动态、未解析或不受支持的路由表达式`)
  if (!nodes.size) warnings.push('未发现受支持的静态路由定义；可能需要框架专用适配')
  return { nodes: [...nodes.values()], edges: [...edges.values()], coverage: {
    scannedFiles: collected.files.length, routeFiles: routeFiles.length,
    routes: [...nodes.values()].filter(n => n.type === 'route').length,
    routeDefinitions: [...nodes.values()].filter(n => n.type === 'route' && n.routeKind === 'definition').length,
    aliases: [...nodes.values()].filter(n => n.type === 'route' && n.routeKind === 'alias').length,
    redirectTargetsOnly: [...nodes.values()].filter(n => n.type === 'route' && n.routeKind === 'redirect-target').length,
    unknown, partial: collected.limited || warnings.length > 0, warnings: [...new Set(warnings)],
  } }
}
