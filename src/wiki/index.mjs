// Orchestrate independently scoped source and live-site evidence; never infer route links from similarity.
import fs from 'node:fs/promises'
import path from 'node:path'
import { analyzeSource } from './source.mjs'
import { crawlWebsite } from './crawl.mjs'
import { writeWikiReport } from './report.mjs'

function collect(result, graph, origin) {
  if (!result || !Array.isArray(result.nodes) || !Array.isArray(result.edges)) throw new Error(`${origin} 图谱数据格式错误`)
  for (const node of result.nodes) {
    if (!node || typeof node.id !== 'string' || !node.id || typeof node.label !== 'string') throw new Error(`${origin} 图谱节点格式错误`)
    if (graph.nodes.has(node.id)) throw new Error(`${origin} 图谱节点重复`)
    graph.nodes.set(node.id, { ...node, provenance: origin })
  }
  graph.edges.push(...result.edges.map((edge) => ({ ...edge, provenance: origin })))
}

/** Generate a fresh report from explicitly selected sources without mutating a previous report. */
export async function generateWiki({ sourceRoot, website, outputBase, signal, log }) {
  if (!sourceRoot && !website) throw new Error('需要指定源码目录或网站网址')
  signal?.throwIfAborted()
  const graph = {
    version: 1,
    generatedAt: new Date().toISOString(),
    source: { mode: sourceRoot && website ? 'combined' : sourceRoot ? 'source' : 'website' },
    nodes: new Map(), edges: [], coverage: { warnings: [] },
  }
  if (sourceRoot) {
    const result = await analyzeSource(sourceRoot, { signal })
    collect(result, graph, 'source')
    graph.coverage.source = result.coverage
    // Expose only the project name, never the absolute source directory.
    graph.source.root = path.basename(path.resolve(sourceRoot))
  }
  if (website) {
    const result = await crawlWebsite({ ...website, signal, log })
    collect(result, graph, 'website')
    graph.coverage.website = result.coverage
    graph.source.origin = new URL(website.origin).origin
  }
  // Same-path is only a navigation hint across independently collected sources,
  // never a claim that a route component rendered or that the behavior ran.
  if (sourceRoot && website) {
    const routes = new Map()
    for (const node of graph.nodes.values()) {
      if (node.provenance !== 'source' || node.type !== 'route' || typeof node.path !== 'string') continue
      if (!routes.has(node.path)) routes.set(node.path, [])
      routes.get(node.path).push(node.id)
    }
    for (const node of graph.nodes.values()) {
      if (node.provenance !== 'website' || node.type !== 'page' || typeof node.path !== 'string') continue
      for (const routeId of routes.get(node.path) ?? []) graph.edges.push({
        source: routeId, target: node.id, type: 'same-path', provenance: 'comparison',
        evidence: '源码路径与浏览器观察路径字符串相同；实际对应关系仍需验证。',
      })
    }
  }
  const nodeIds = new Set(graph.nodes.keys())
  for (const edge of graph.edges) {
    if (!edge || typeof edge.source !== 'string' || typeof edge.target !== 'string' || !nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
      throw new Error('图谱关系引用了不存在的节点')
    }
  }
  signal?.throwIfAborted()
  await fs.mkdir(outputBase, { recursive: true })
  const outputDir = await fs.mkdtemp(path.join(outputBase, 'wiki-'))
  const result = await writeWikiReport(outputDir, { ...graph, nodes: [...graph.nodes.values()] })
  return { ...result, outputDir, nodes: graph.nodes.size, edges: graph.edges.length, coverage: graph.coverage }
}
