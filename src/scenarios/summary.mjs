// 报告与轮次对比共用：标量可聚合，事件分段和对象身份保留实际运行来源。
import fs from 'node:fs/promises'
import path from 'node:path'
import { median } from '../docs/format.mjs'

const numeric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const safeName = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)
const canonical = (value) => value && typeof value === 'object'
  ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value

/** 代码指纹只能检查回调文本；外部依赖和闭包数据仍需使用者保持一致。 */
export function scenarioSignature(result, { settings = true } = {}) {
  return JSON.stringify([result.scope ?? 'business', result.repeat, result.memoryRequested, result.definitionHash,
    ...(settings ? [canonical(result.interaction?.settings ?? null)] : [])])
}

export function scenarioSummariesForPage(page) {
  if (!page?.ok) return []
  const groups = new Map()
  for (const run of page.runs ?? []) {
    if (!run.ok || !Number.isSafeInteger(run.index) || run.index < 1 || !Array.isArray(run.scenarios)) continue
    for (const result of run.scenarios.slice(0, 20)) {
      if (!result || !safeName(result.name)) continue
      const group = groups.get(result.name) ?? []
      group.push({ index: run.index, result })
      groups.set(result.name, group)
    }
  }
  return [...groups].map(([name, entries]) => {
    const interactions = entries.filter(({ result }) => result.interaction && typeof result.interaction === 'object' && !Array.isArray(result.interaction))
    const memories = entries.filter(({ result }) => Array.isArray(result.memory?.checkpoints) && result.memory.checkpoints.length === 3 &&
      result.memory.checkpoints.every((point) => point && ['nodeCount', 'totalSelfSize', 'detachedNodeCount'].every((key) => numeric(point[key]))) &&
      numeric(result.memory.comparison?.growingCount) && Array.isArray(result.memory.comparison.growing))
    const compatible = new Set(entries.map(({ result }) => scenarioSignature(result, { settings: false }))).size === 1 &&
      new Set(interactions.map(({ result }) => scenarioSignature(result))).size <= 1
    const choose = (rows) => rows.find((row) => row.index === page.representative) ?? rows[0] ?? null
    const first = entries[0].result
    const med = (key) => compatible ? median(interactions.map(({ result }) => result.interaction[key]).filter(numeric)) : null
    return { name, scope: first.scope ?? 'business', repeat: first.repeat, memoryRequested: first.memoryRequested, definitionHash: first.definitionHash,
      compatible, attempts: entries.length, interactionRuns: interactions.length, inpRuns: interactions.filter(({ result }) => numeric(result.interaction.inp)).length,
      inp: med('inp'), tbt: med('tbt'), cls: med('cls'), memoryRuns: memories.length,
      interactionDetail: choose(interactions), memoryDetail: choose(memories),
      errors: entries.flatMap(({ index, result }) => (Array.isArray(result.errors) ? result.errors : []).filter((error) => typeof error === 'string')
        .map((error) => `第 ${index} 次：${error}`)).slice(0, 10) }
  })
}

/** 只补缺失字段；显式 null/[] 不得被磁盘上的旧产物覆盖。 */
export async function restoreRunScenarios(roundDir, summary) {
  if (!summary.ok) return
  for (const run of summary.runs ?? []) {
    if (!run.ok || Object.hasOwn(run, 'scenarios') || !Number.isSafeInteger(run.index) || run.index < 1) continue
    try {
      const file = path.join(roundDir, 'pages', summary.slug, `run-${run.index}`, 'scenarios.json')
      if ((await fs.stat(file)).size > 2 * 1024 * 1024) continue
      const results = JSON.parse(await fs.readFile(file, 'utf8'))
      if (Array.isArray(results) && results.length <= 20 && results.every((result) => result && safeName(result.name))) run.scenarios = results
    } catch { /* 缺失或损坏的可选诊断不影响已有加载分析。 */ }
  }
}
