// API 与会话导出共用的源码边界、预算和上下文选择。
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const posix = (p) => p.split(path.sep).join('/')
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep)
const SECRET_EXT = new Set(['.pem', '.key', '.p12', '.pfx', '.crt', '.cer', '.der', '.jks', '.keystore', '.kdbx'])
const SECRET_NAMES = new Set(['.npmrc', '.netrc', '.pypirc', '.htpasswd', 'credentials', 'credentials.json'])
const LOCK_NAMES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'bun.lock', 'bun.lockb'])
const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.astro'])
const BUILD_CONFIG = /^(?:vite|webpack|rollup|next|nuxt|astro|svelte|vue|postcss|tailwind)\.config\.(?:js|jsx|mjs|cjs|ts|mts|cts)$|^(?:angular|tsconfig|jsconfig)\.json$/
const TOOL_DEPENDENCIES = new Set(['@angular/cli', '@vitejs/plugin-vue', 'astro', 'next', 'nuxt', 'parcel', 'react-scripts', 'rollup', 'svelte', 'typescript', 'vite', 'vue-cli-service', 'webpack'])
const realpath = (p) => fs.realpath(p).catch(() => path.resolve(p))

function secret(rel) {
  const parts = posix(rel).split('/')
  const base = parts.at(-1)
  return parts.some((p) => p.startsWith('.env') || p === '.git' || p === 'node_modules') || SECRET_NAMES.has(base) || LOCK_NAMES.has(base) ||
    SECRET_EXT.has(`.${base.split('.').at(-1).toLowerCase()}`) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(base)
}

function outputDirs(config) {
  const dirs = [config.sourceMap.maps, config.serve.mode === 'static' ? config.serve.static : null, config.outDir]
  if (config.sourceMap.manifest) {
    const d = path.dirname(config.sourceMap.manifest)
    dirs.push(path.basename(d) === '.vite' ? path.dirname(d) : d)
  }
  return dirs.filter(Boolean).map((d) => path.resolve(d))
}

function context(text, finding, file, room) {
  const needle = finding.evidence.filter((e) => e.source?.file === file).map((e) => e.snippet)
    .find((s) => typeof s === 'string' && s.length >= 8 && s.length <= room && text.includes(s))
  const at = needle ? text.indexOf(needle) : 0
  let start = Math.max(0, Math.min(at - Math.floor(room / 3), text.length - room))
  start = text.lastIndexOf('\n', start - 1) + 1
  if (needle) start = Math.max(start, at + needle.length - room)
  return {
    text: text.slice(start, start + room),
    startLine: text.slice(0, start).split('\n').length,
    truncated: start > 0 || start + room < text.length,
    hash: crypto.createHash('sha256').update(text).digest('hex'),
  }
}

/** @returns {Promise<{file:string,text:string,startLine:number,truncated:boolean,hash:string}[]>} */
export async function collectSources(finding, config, memo = new Map()) {
  const sourceRoot = path.resolve(config.ai.sourceRoot)
  const [realRoot, projectRoot] = await Promise.all([realpath(sourceRoot), realpath(config.root)])
  const outputs = outputDirs(config)
  outputs.push(...await Promise.all(outputs.map(realpath)))
  const excluded = (abs, rel) => secret(rel) || outputs.some((d) => inside(abs, d)) ||
    config.ai.exclude.some((p) => path.matchesGlob(rel, p) || (path.isAbsolute(p) && path.matchesGlob(abs, p)))
  const seen = new Set()
  const out = []
  let used = 0
  for (const e of finding.evidence) {
    const file = e.source?.file
    if (!file || file.includes('(node_modules)') || seen.has(file)) continue
    seen.add(file)
    const abs = path.resolve(config.root, file)
    const rel = posix(path.relative(config.root, abs))
    if (!inside(abs, sourceRoot) || excluded(abs, rel)) continue
    let text
    try {
      const real = await fs.realpath(abs)
      if (!inside(real, realRoot) || excluded(real, posix(path.relative(projectRoot, real)))) continue
      // 绝对规则也要匹配实际目标在逻辑项目/源码根目录下的路径（例如 /tmp 与 /private/tmp）。
      const aliases = [path.resolve(config.root, path.relative(projectRoot, real)), path.resolve(sourceRoot, path.relative(realRoot, real))]
      if (aliases.some((alias) => excluded(alias, posix(path.relative(config.root, alias))))) continue
      if (!(await fs.stat(real)).isFile()) continue
      if (!memo.has(real)) memo.set(real, fs.readFile(real, 'utf8'))
      text = await memo.get(real)
    } catch { continue }
    const room = Math.min(config.ai.maxFileChars, config.ai.maxFindingChars - used)
    if (room <= 0) break
    const snippet = context(text, finding, file, room)
    if (!snippet.text.trim()) continue
    used += snippet.text.length
    out.push({ file: rel, ...snippet })
  }
  return out
}

const normalized = (value) => path.posix.normalize(posix(value)).replace(/^\.\//, '')
const withoutExtension = (value) => value.replace(/\.[^/.]+$/, '')

function importSpecifiers(text) {
  let visible = ''
  let quote = ''
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]
    if (quote) {
      visible += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
      visible += char
    } else if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') { visible += ' '; i++ }
      if (i < text.length) visible += '\n'
    } else if (char === '/' && next === '*') {
      visible += '  '
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        visible += text[i] === '\n' ? '\n' : ' '
        i++
      }
      if (i < text.length) { visible += '  '; i++ }
    } else {
      visible += char
    }
  }
  const found = []
  const pattern = /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?(['"])([^'"]+)\1|\b(?:import|require)\s*\(\s*(['"])([^'"]+)\3\s*\)/g
  for (const match of visible.matchAll(pattern)) {
    const specifier = match[2] ?? match[4]
    if (specifier && specifier.length <= 512) found.push(specifier)
  }
  return found
}

function pointsAtTarget(specifier, importer, target, sourceRootRel, pathAliases = []) {
  const clean = specifier.split(/[?#]/, 1)[0]
  if (!clean || clean.length > 512) return false
  const candidates = []
  if (clean.startsWith('./') || clean.startsWith('../')) {
    candidates.push(normalized(path.posix.join(path.posix.dirname(importer), clean)))
  } else if (clean.startsWith('@/') || clean.startsWith('~/')) {
    candidates.push(normalized(path.posix.join(sourceRootRel, clean.slice(2))))
  } else if (clean.startsWith('/')) {
    candidates.push(normalized(clean.slice(1)))
  } else if (clean.startsWith('src/')) {
    candidates.push(normalized(clean))
  }
  for (const { pattern, targets: replacements, baseUrl } of pathAliases) {
    const star = pattern.indexOf('*')
    const prefix = star < 0 ? pattern : pattern.slice(0, star)
    const suffix = star < 0 ? '' : pattern.slice(star + 1)
    if (!clean.startsWith(prefix) || !clean.endsWith(suffix) || clean.length < prefix.length + suffix.length) continue
    const wildcard = clean.slice(prefix.length, clean.length - suffix.length)
    for (const replacement of replacements) {
      const mapped = replacement.includes('*') ? replacement.replace('*', wildcard) : replacement
      candidates.push(normalized(path.posix.join(baseUrl, mapped)))
    }
  }
  const targetWithoutExt = withoutExtension(target)
  return candidates.some((candidate) => {
    const candidateWithoutExt = withoutExtension(candidate)
    return candidate === target || candidateWithoutExt === targetWithoutExt ||
      (!path.posix.extname(candidate) && targetWithoutExt === `${candidateWithoutExt}/index`)
  })
}

function allowedBuildSummary(pkg) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return ''
  const lines = []
  const manager = typeof pkg.packageManager === 'string' && /^(npm|pnpm|yarn|bun)(?:@[0-9][\w.+-]{0,40})?$/.exec(pkg.packageManager)?.[1]
  if (manager) lines.push(`package manager: ${manager}`)
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts : {}
  const knownScripts = ['build', 'dev', 'start', 'test', 'typecheck', 'lint'].filter((key) => typeof scripts[key] === 'string')
  if (knownScripts.length) lines.push(`configured scripts: ${knownScripts.join(', ')}`)
  const deps = [pkg.dependencies, pkg.devDependencies].filter((value) => value && typeof value === 'object' && !Array.isArray(value))
  const tools = [...new Set(deps.flatMap((group) => Object.keys(group).filter((name) => TOOL_DEPENDENCIES.has(name))))].sort()
  if (tools.length) lines.push(`build tools: ${tools.join(', ')}`)
  return lines.join('\n')
}

/** Return bounded importer paths and allowlisted build metadata without adding source text to the prompt. */
export async function collectProjectContext(sources, config, memo = new Map()) {
  const targets = [...new Set((sources ?? []).map((source) => source?.file).filter((file) => typeof file === 'string' && file))]
  const cacheKey = `project-context:${path.resolve(config.root)}:${targets.join('|')}`
  if (memo.has(cacheKey)) return memo.get(cacheKey)

  const task = (async () => {
    const projectRoot = path.resolve(config.root)
    const sourceRoot = path.resolve(config.ai.sourceRoot)
    const sourceRootRel = normalized(path.relative(projectRoot, sourceRoot))
    const [realProjectRoot, realSourceRoot] = await Promise.all([realpath(projectRoot), realpath(sourceRoot)])
    if (!inside(sourceRoot, projectRoot) || !inside(realSourceRoot, realProjectRoot)) return ''

    const outputs = outputDirs(config)
    outputs.push(...await Promise.all(outputs.map(realpath)))
    const excluded = (abs, rel) => secret(rel) || outputs.some((dir) => inside(abs, dir)) ||
      config.ai.exclude.some((pattern) => path.matchesGlob(rel, pattern) || (path.isAbsolute(pattern) && path.matchesGlob(abs, pattern)))
    const safeFile = async (abs, rel, requireSourceRoot = true) => {
      if ((requireSourceRoot && !inside(abs, sourceRoot)) || !inside(abs, projectRoot) || excluded(abs, rel)) return null
      try {
        const real = await fs.realpath(abs)
        const realRel = normalized(path.relative(realProjectRoot, real))
        if ((requireSourceRoot && !inside(real, realSourceRoot)) || !inside(real, realProjectRoot) || excluded(real, realRel)) return null
        const aliases = [path.resolve(projectRoot, path.relative(realProjectRoot, real)), path.resolve(sourceRoot, path.relative(realSourceRoot, real))]
        if (aliases.some((alias) => excluded(alias, normalized(path.relative(projectRoot, alias))))) return null
        if (!(await fs.stat(real)).isFile()) return null
        return real
      } catch { return null }
    }

    const targetPaths = new Set()
    for (const target of targets) {
      const abs = path.resolve(projectRoot, target)
      const rel = normalized(path.relative(projectRoot, abs))
      const real = await safeFile(abs, rel)
      if (real) targetPaths.add(normalized(path.relative(realProjectRoot, real)))
    }
    if (!targetPaths.size) return ''

    const pathAliases = []
    for (const file of ['tsconfig.json', 'jsconfig.json']) {
      const real = await safeFile(path.join(projectRoot, file), file, false)
      if (!real) continue
      try {
        const stat = await fs.stat(real)
        if (stat.size > 64 * 1024) continue
        if (!memo.has(real)) memo.set(real, fs.readFile(real, 'utf8'))
        const tsconfig = JSON.parse(await memo.get(real))
        const compiler = tsconfig?.compilerOptions
        const paths = compiler?.paths
        if (!paths || typeof paths !== 'object' || Array.isArray(paths)) continue
        const baseUrl = typeof compiler.baseUrl === 'string' && compiler.baseUrl.length <= 256 ? normalized(compiler.baseUrl) : '.'
        for (const [pattern, replacements] of Object.entries(paths)) {
          if (pattern.length > 256 || !Array.isArray(replacements)) continue
          const targets = replacements.filter((value) => typeof value === 'string' && value.length <= 256)
          if (targets.length) pathAliases.push({ pattern, targets, baseUrl })
        }
      } catch { /* malformed or oversized alias configuration is optional */ }
    }

    const importers = []
    let codeFiles = 0
    let entriesVisited = 0
    const maxFiles = 200
    const maxEntries = 10000
    const scan = async (dir) => {
      let entries
      try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      for (const entry of entries) {
        if (codeFiles >= maxFiles || importers.length >= 6 || entriesVisited >= maxEntries) return
        entriesVisited++
        const abs = path.join(dir, entry.name)
        const rel = normalized(path.relative(projectRoot, abs))
        if (excluded(abs, rel) || entry.name === 'node_modules' || entry.name === '.git') continue
        if (entry.isDirectory()) {
          await scan(abs)
          continue
        }
        if (!CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue
        codeFiles++
        const real = await safeFile(abs, rel)
        if (!real) continue
        try {
          const importerRel = normalized(path.relative(realProjectRoot, real))
          if (targetPaths.has(importerRel)) continue
          const stat = await fs.stat(real)
          if (stat.size > 256 * 1024) continue
          if (!memo.has(real)) memo.set(real, fs.readFile(real, 'utf8'))
          const text = await memo.get(real)
          const specifiers = importSpecifiers(text)
          if ([...targetPaths].some((target) => specifiers.some((specifier) => pointsAtTarget(specifier, importerRel, target, sourceRootRel, pathAliases)))) {
            importers.push(importerRel)
          }
        } catch { /* unreadable or malformed source files are optional context */ }
      }
    }
    await scan(sourceRoot)

    const buildFiles = []
    let packageSummary = ''
    try {
      const entries = await fs.readdir(projectRoot, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        if (entry.name !== 'package.json' && !BUILD_CONFIG.test(entry.name)) continue
        const abs = path.join(projectRoot, entry.name)
        const real = await safeFile(abs, entry.name, false)
        if (!real) continue
        buildFiles.push(entry.name)
        if (entry.name === 'package.json') {
          try {
            const stat = await fs.stat(real)
            if (stat.size <= 64 * 1024) {
              if (!memo.has(real)) memo.set(real, fs.readFile(real, 'utf8'))
              packageSummary = allowedBuildSummary(JSON.parse(await memo.get(real)))
            }
          } catch { /* malformed or oversized package metadata is omitted */ }
        }
      }
    } catch { /* build configuration is optional */ }

    const lines = []
    if (importers.length) lines.push(`Actual importers (paths only): ${importers.join(', ')}`)
    if (buildFiles.length) lines.push(`Build configuration files: ${buildFiles.join(', ')}`)
    if (packageSummary) lines.push(`Allowlisted build metadata:\n${packageSummary}`)
    return lines.join('\n')
  })()
  memo.set(cacheKey, task)
  return task
}
