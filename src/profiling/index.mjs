// 采集、恢复与聚合 profiler 产物。原始文件留在磁盘，报告只消费有界统计。
import fs from 'node:fs/promises'
import path from 'node:path'
import { median } from '../docs/format.mjs'

export const PROFILING_DEFAULTS = Object.freeze({ performance: true, cpuSampling: true, heapSnapshot: true, maxSnapshotBytes: 134217728, timeoutMs: 60000 })
const FIELDS = {
  performance: ['duration', 'mainThreadTime', 'scriptingTime', 'renderingTime', 'paintingTime', 'gcTime', 'gcCount', 'longTaskCount', 'longTaskTime', 'maxTaskDuration', 'blockingTime', 'layoutCount', 'paintCount'],
  heapSnapshot: ['nodeCount', 'edgeCount', 'totalSelfSize', 'detachedNodeCount'],
}
const FILES = { performance: 'performance.json', heapSnapshot: 'heap-summary.json' }
const ARTIFACTS = { performance: 'performance.trace.json', heapSnapshot: 'memory.heapsnapshot' }
const MAX_TRACE_BYTES = 256 * 1024 * 1024
const MAX_SUMMARY_BYTES = 2 * 1024 * 1024
const numeric = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const validPart = (value, kind) => value?.version === 1 && FIELDS[kind].every((key) => numeric(value[key]))
const json = (value) => `${JSON.stringify(value, null, 2)}\n`

function normalizeProfile(value, kind) {
  if (!validPart(value, kind)) return null
  const objects = (rows, limit = 20) => Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row)).slice(0, limit) : []
  const result = { ...value }
  if (kind === 'performance') {
    for (const key of ['topFunctions', 'longTasks', 'gcEvents']) result[key] = objects(value[key])
    result.notes = Array.isArray(value.notes) ? value.notes.filter((note) => typeof note === 'string').slice(0, 10) : []
  } else {
    for (const key of ['typeStats', 'topConstructors']) result[key] = objects(value[key])
    for (const key of ['largestObjects', 'detachedNodes']) result[key] = objects(value[key]).map((row) => ({ ...row, retainingPath: objects(row.retainingPath, 30) }))
  }
  return result
}

/** @returns {Promise<import('../types.mjs').RunProfiling|null>} */
export async function collectRunProfiling({ page, trace, dir, options, signal }) {
  const opts = { ...PROFILING_DEFAULTS, ...options }
  if (!opts.performance && !opts.heapSnapshot) return null
  const result = { performance: null, heapSnapshot: null, errors: [], requested: { performance: opts.performance, heapSnapshot: opts.heapSnapshot } }
  for (const kind of Object.keys(FIELDS)) {
    if (!result.requested[kind]) continue
    const artifact = path.join(dir, ARTIFACTS[kind])
    const summaryFile = path.join(dir, FILES[kind])
    try {
      if (signal?.aborted) throw new Error('已中断')
      await fs.mkdir(dir, { recursive: true })
      if (kind === 'performance') {
        const { summarizePerformanceTrace, savePerformanceTrace } = await import('./performance.mjs')
        const profile = await summarizePerformanceTrace(trace)
        await savePerformanceTrace(trace, artifact)
        result.performance = { ...profile, artifact: ARTIFACTS.performance }
      } else {
        const { captureFullHeapSnapshot } = await import('./heap.mjs')
        const profile = await captureFullHeapSnapshot(page, { file: artifact, maxSnapshotBytes: opts.maxSnapshotBytes, timeoutMs: opts.timeoutMs, signal })
        result.heapSnapshot = { ...profile, artifact: ARTIFACTS.heapSnapshot }
      }
      await fs.writeFile(summaryFile, json(result[kind]))
    } catch (error) {
      result[kind] = null
      result.errors.push(`${kind === 'performance' ? 'Performance 时间线' : 'Memory 完整堆快照'}：${String(error?.message ?? error)}`)
      await fs.rm(artifact, { force: true }).catch(() => {})
      await fs.rm(summaryFile, { force: true }).catch(() => {})
    }
  }
  return result
}

/** 成功运行的标量逐字段中位数，热点与路径始终保留在原始运行中。 */
export function aggregateProfiling(runs = []) {
  const ok = runs.filter((run) => run.ok && run.profiling)
  const result = { runs: 0, performance: null, heapSnapshot: null }
  const used = new Set()
  for (const [kind, fields] of Object.entries(FIELDS)) {
    const rows = ok.filter((run) => validPart(run.profiling[kind], kind))
    if (!rows.length) continue
    rows.forEach((run) => used.add(run))
    result[kind] = { runs: rows.length, ...Object.fromEntries(fields.map((key) => [key, median(rows.map((r) => r.profiling[kind][key]))])) }
  }
  result.runs = used.size
  return used.size ? result : null
}

/** 内联运行数据优先，兼容只有缓存聚合的报告。 */
export function profilingForSummary(summary) {
  if (!summary?.ok) return null
  if ((summary.runs ?? []).some((run) => Object.hasOwn(run, 'profiling'))) return aggregateProfiling(summary.runs)
  const cached = summary.median?.profiling ?? summary.profiling
  if (!cached || !Number.isSafeInteger(cached.runs) || cached.runs < 1) return null
  const result = { runs: cached.runs, performance: null, heapSnapshot: null }
  for (const [kind, fields] of Object.entries(FIELDS)) {
    const row = cached[kind]
    if (!row || !Number.isSafeInteger(row.runs) || row.runs < 1) continue
    const values = Object.fromEntries(fields.map((key) => [key, numeric(row[key]) ? row[key] : null]))
    if (Object.values(values).some((v) => v != null)) result[kind] = { runs: row.runs, ...values }
  }
  return result.performance || result.heapSnapshot ? result : null
}

/** 每类详情来自一整次运行；缺少代表运行时使用最小序号的可用运行。 */
export function profileDetailsForSummary(summary) {
  const result = { performance: null, heapSnapshot: null, allocationSampling: null }
  if (!summary?.ok) return result
  const runs = (summary.runs ?? []).filter((run) => run.ok && Number.isSafeInteger(run.index) && run.index > 0).sort((a, b) => a.index - b.index)
  const choose = (candidates) => candidates.find((run) => run.index === summary.representative) ?? candidates[0]
  for (const kind of Object.keys(FIELDS)) {
    const run = choose(runs.filter((run) => validPart(run.profiling?.[kind], kind)))
    if (run) result[kind] = { index: run.index, profile: run.profiling[kind] }
  }
  const allocation = choose(runs.filter((run) => Array.isArray(run.memory?.allocationSampling?.topFunctions) && run.memory.allocationSampling.topFunctions.length))
  if (allocation) result.allocationSampling = { index: allocation.index, profile: allocation.memory.allocationSampling }
  return result
}

async function readJson(file, limit) {
  if ((await fs.stat(file)).size > limit) throw new Error(`产物超过读取上限 ${limit} bytes`)
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

async function hasFile(file) {
  return fs.stat(file).then((stat) => stat.isFile()).catch(() => false)
}

/** 缺字段时恢复统计；显式 null 表示失败/关闭，不读可能过时的磁盘文件覆盖。 */
export async function restoreRunProfiling(roundDir, summary, options = {}) {
  if (!summary.ok) return
  for (const run of summary.runs ?? []) {
    if (!run.ok || !Number.isSafeInteger(run.index) || run.index < 1 || (Object.hasOwn(run, 'profiling') && run.profiling == null)) continue
    const dir = path.join(roundDir, 'pages', summary.slug, `run-${run.index}`)
    let profiling = run.profiling
    if (profiling && (typeof profiling !== 'object' || Array.isArray(profiling))) profiling = { errors: ['运行诊断统计格式无效'] }
    if (profiling) profiling.errors = Array.isArray(profiling.errors) ? profiling.errors.filter((error) => typeof error === 'string').slice(0, 10) : []
    for (const kind of Object.keys(FIELDS)) {
      const artifact = path.join(dir, ARTIFACTS[kind])
      const summaryFile = path.join(dir, FILES[kind])
      if (profiling && Object.hasOwn(profiling, kind)) {
        if (profiling[kind] != null) {
          const value = normalizeProfile(profiling[kind], kind)
          if (!value) profiling.errors.push(`${kind} 统计格式无效`)
          if (value && await hasFile(artifact)) value.artifact = ARTIFACTS[kind]
          else if (value) delete value.artifact
          profiling[kind] = value
        }
        continue
      }
      let value
      try {
        value = normalizeProfile(await readJson(summaryFile, MAX_SUMMARY_BYTES), kind)
        if (!value) throw new Error('格式或数值无效')
      } catch (error) {
        if (error.code !== 'ENOENT') {
          profiling ??= { errors: [] }
          profiling.errors.push(`${kind} 统计无法读取：${String(error.message)}`)
        }
      }
      if (!value && !(await hasFile(summaryFile)) && await hasFile(artifact)) {
        try {
          if (kind === 'performance') {
            const { summarizePerformanceTrace } = await import('./performance.mjs')
            value = await summarizePerformanceTrace(await readJson(artifact, MAX_TRACE_BYTES))
          } else {
            const { summarizeHeapSnapshot } = await import('./heap.mjs')
            value = summarizeHeapSnapshot(await readJson(artifact, options.maxSnapshotBytes ?? PROFILING_DEFAULTS.maxSnapshotBytes))
            value.capturedAt = (await fs.stat(artifact)).mtime.toISOString()
          }
          value.artifact = ARTIFACTS[kind]
          await fs.writeFile(summaryFile, json(value))
        } catch (error) {
          profiling ??= { errors: [] }
          profiling.errors ??= []
          profiling.errors.push(`${kind} 重新统计失败：${String(error?.message ?? error)}`)
        }
      }
      if (!value) continue
      value = normalizeProfile(value, kind)
      if (await hasFile(artifact)) value.artifact = ARTIFACTS[kind]
      else delete value.artifact
      profiling ??= { errors: [] }
      profiling[kind] = value
    }
    if (profiling) run.profiling = profiling
  }
}
