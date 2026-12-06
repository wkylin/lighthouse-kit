// 打包文件 → 源文件。页面代码块（manifest 里记着自己的源文件）用 manifest；入口和共享代码块读 source map，
// 取占比最大的源文件；都没有时返回 null。站点挂在子路径（basePath）下时先去掉这段前缀。
import fs from 'node:fs'
import path from 'node:path'

const toPosix = (p) => p.split(path.sep).join('/')

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** node_modules 里的源文件 → 包名（含作用域）。 */
function packageOf(p) {
  const rest = p.split('node_modules/').at(-1)
  const parts = rest.split('/')
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0]
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** 没有 sourcesContent 时，按映射段数统计每个源文件的占比。 */
function segmentCounts(mappings, sourceCount) {
  const counts = new Array(sourceCount).fill(0)
  let source = 0
  for (const line of String(mappings ?? '').split(';')) {
    for (const seg of line.split(',')) {
      if (!seg) continue
      const fields = []
      let value = 0
      let shift = 0
      for (const ch of seg) {
        const digit = BASE64.indexOf(ch)
        if (digit < 0) break
        value += (digit & 31) << shift
        if (digit & 32) {
          shift += 5
        } else {
          fields.push(value & 1 ? -(value >> 1) : value >> 1)
          value = 0
          shift = 0
        }
      }
      if (fields.length >= 4) {
        source += fields[1]
        if (source >= 0 && source < sourceCount) counts[source]++
      }
    }
  }
  return counts
}

function decodeVlqSegment(segment) {
  const values = []
  let value = 0
  let factor = 1
  for (const ch of segment) {
    const digit = BASE64.indexOf(ch)
    if (digit < 0) return null
    value += (digit & 31) * factor
    if (digit & 32) {
      factor *= 32
      if (!Number.isSafeInteger(factor) || !Number.isSafeInteger(value)) return null
      continue
    }
    const negative = value % 2 === 1
    values.push(negative ? -Math.floor(value / 2) : value / 2)
    value = 0
    factor = 1
  }
  return factor === 1 ? values : null
}

/**
 * @param {{manifest: string|null, maps: string|null, root: string, basePath?: string}} opts
 * @returns {Promise<((bundleUrl: string) => {file: string, share: number}|null) & {
 *   position: (bundleUrl:string, generatedLine:number, generatedColumn:number) => {file:string,line:number,column:number,name:string|null}|null,
 *   breakdown: (bundleUrl:string) => {file:string,share:number,thirdParty:boolean}[]
 * }>}
 */
export async function createSourceResolver({ manifest, maps, root, basePath = '/' }) {
  const prefix = `/${String(basePath).replace(/^\/+|\/+$/g, '')}`.replace(/^\/$/, '')
  /** @type {Map<string, string>} 打包文件（相对构建目录）→ manifest 里的 src */
  const bySrc = new Map()
  const manifestJson = manifest ? readJson(manifest) : null
  if (manifestJson && typeof manifestJson === 'object') {
    for (const entry of Object.values(manifestJson)) {
      if (entry && typeof entry.file === 'string' && typeof entry.src === 'string' && !entry.src.startsWith('_')) bySrc.set(entry.file, entry.src)
    }
  }
  // manifest 里的 src 相对 Vite 根目录。manifest 在 <构建输出>/.vite/ 下，Vite 根目录在构建输出之上：
  // 从构建输出的上一级开始往上找，避免对到构建输出里的同名文件（例如 dist/index.html）。
  const manifestAncestors = []
  if (manifest) {
    const manifestDir = path.dirname(path.resolve(manifest))
    const outDir = path.basename(manifestDir) === '.vite' ? path.dirname(manifestDir) : manifestDir
    for (let d = path.dirname(outDir); ; d = path.dirname(d)) {
      manifestAncestors.push(d)
      if (path.dirname(d) === d) break
    }
  }
  const display = (abs) => {
    const rel = toPosix(path.relative(root, abs))
    return rel.includes('node_modules/') ? `${packageOf(rel)} (node_modules)` : rel
  }
  const manifestSource = (src) => {
    for (const dir of manifestAncestors) {
      const abs = path.resolve(dir, src)
      if (fs.existsSync(abs)) return display(abs)
    }
    return src
  }
  const mapCache = new Map()
  const mapFor = (rel) => {
    if (!maps) return null
    const mapRoot = path.resolve(maps)
    const mapFile = path.resolve(mapRoot, `${rel}.map`)
    const relative = path.relative(mapRoot, mapFile)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null
    if (mapCache.has(mapFile)) return mapCache.get(mapFile)
    const map = readJson(mapFile)
    const result = map && Array.isArray(map.sources) && map.sources.length ? { map, mapFile } : null
    mapCache.set(mapFile, result)
    return result
  }
  const sourceFile = (map, mapFile, index) => {
    const raw = String(map.sources[index])
    const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i
    const abs = scheme.test(raw)
      ? path.resolve(root, raw.replace(scheme, ''))
      : path.resolve(path.dirname(mapFile), map.sourceRoot || '', raw)
    return display(abs)
  }
  const moduleBreakdown = (rel) => {
    const sourceMap = mapFor(rel)
    if (!sourceMap) return []
    const { map, mapFile } = sourceMap
    const sizes = Array.isArray(map.sourcesContent) && map.sourcesContent.length === map.sources.length
      ? map.sourcesContent.map((content) => (typeof content === 'string' ? content.length : 0))
      : segmentCounts(map.mappings, map.sources.length)
    const total = sizes.reduce((sum, size) => sum + size, 0)
    if (!total) return []
    return sizes.flatMap((size, index) => {
      if (!size) return []
      const file = sourceFile(map, mapFile, index)
      return [{ file, share: Math.round((size / total) * 100) / 100, thirdParty: file.includes('(node_modules)'), size }]
    }).sort((a, b) => b.size - a.size).map(({ file, share, thirdParty }) => ({ file, share, thirdParty }))
  }
  const fromMap = (rel) => {
    const [module] = moduleBreakdown(rel)
    return module ? { file: module.file, share: module.share } : null
  }
  const fromPosition = (rel, generatedLine, generatedColumn) => {
    if (!Number.isInteger(generatedLine) || generatedLine < 0 || !Number.isInteger(generatedColumn) || generatedColumn < 0) return null
    const sourceMap = mapFor(rel)
    if (!sourceMap || typeof sourceMap.map.mappings !== 'string') return null
    const { map, mapFile } = sourceMap
    const lines = map.mappings.split(';')
    if (generatedLine >= lines.length) return null
    let source = 0
    let originalLine = 0
    let originalColumn = 0
    let name = 0
    let match = null
    for (let lineIndex = 0; lineIndex <= generatedLine; lineIndex++) {
      let generated = 0
      for (const segment of lines[lineIndex].split(',')) {
        if (!segment) continue
        const fields = decodeVlqSegment(segment)
        if (!fields || fields.length === 0 || fields[0] < 0) continue
        generated += fields[0]
        if (fields.length < 4) continue
        source += fields[1]
        originalLine += fields[2]
        originalColumn += fields[3]
        if (fields.length >= 5) name += fields[4]
        if (lineIndex === generatedLine && generated <= generatedColumn && source >= 0 && source < map.sources.length) {
          match = {
            source,
            line: originalLine + 1,
            column: originalColumn + 1,
            name: fields.length >= 5 ? (map.names?.[name] ?? null) : null,
            generated,
          }
        }
      }
    }
    if (!match) return null
    return { file: sourceFile(map, mapFile, match.source), line: match.line, column: match.column, name: match.name }
  }
  const relativePath = (bundleUrl) => {
    let pathname
    try {
      pathname = new URL(bundleUrl).pathname
    } catch {
      return null
    }
    if (!pathname || pathname.endsWith('/')) return null
    let decoded = pathname
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      // 网址里有不成对的 %（例如 100%.png）：按原样使用
    }
    if (prefix) {
      if (decoded !== prefix && !decoded.startsWith(`${prefix}/`)) return null
      decoded = decoded.slice(prefix.length)
    }
    return decoded.replace(/^\/+/, '')
  }
  const resolve = (bundleUrl) => {
    const rel = relativePath(bundleUrl)
    if (!rel) return null
    const src = bySrc.get(rel)
    // 页面代码块：manifest 记的就是它自己的源文件（.vue / .tsx），比 map 里占比最大的依赖更有用。
    if (src && !src.endsWith('.html')) return { file: manifestSource(src), share: 1 }
    // 入口（manifest 里只是 index.html）和共享代码块：看 source map 里占比最大的源文件。
    const mapped = fromMap(rel)
    if (mapped) return mapped
    return src ? { file: manifestSource(src), share: 1 } : null
  }
  resolve.position = (bundleUrl, generatedLine, generatedColumn) => {
    const rel = relativePath(bundleUrl)
    return rel ? fromPosition(rel, generatedLine, generatedColumn) : null
  }
  resolve.breakdown = (bundleUrl) => {
    const rel = relativePath(bundleUrl)
    if (!rel) return []
    const modules = moduleBreakdown(rel)
    if (modules.length) return modules
    const src = bySrc.get(rel)
    if (!src) return []
    const file = manifestSource(src)
    return [{ file, share: 1, thirdParty: file.includes('(node_modules)') }]
  }
  return resolve
}
