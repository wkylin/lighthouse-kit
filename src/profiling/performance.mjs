// Lighthouse 原始加载 trace → 有界的主线程统计。原始时间线与模拟节流后的评分分开。
import { ProcessedTrace } from 'lighthouse/core/computed/processed-trace.js'
import { MainThreadTasks } from 'lighthouse/core/computed/main-thread-tasks.js'
import { MainThreadTasks as TaskModel } from 'lighthouse/core/lib/tracehouse/main-thread-tasks.js'
import { CpuProfileModel } from 'lighthouse/core/lib/tracehouse/cpu-profile-model.js'
import { saveTrace } from 'lighthouse/core/lib/asset-saver.js'

const LIMIT = 20
const round = (value) => Math.round(value * 1000) / 1000
const position = (value) => Number.isInteger(value) && value >= 0 ? value : null

function traceObject(trace) {
  const result = Array.isArray(trace) ? { traceEvents: trace } : trace
  if (!result || !Array.isArray(result.traceEvents) || !result.traceEvents.length)
    throw new Error('Performance trace 缺少有效的 traceEvents')
  return result
}

// 模型可能包含导航前的任务；只统计本次导航观测区间，且只减去直接子任务的交集。
function taskRange(task, traceDuration) {
  const startTime = Math.max(0, task.startTime)
  const endTime = Math.min(traceDuration, task.endTime)
  const duration = Math.max(0, endTime - startTime)
  const childTime = task.children.reduce((sum, child) => sum + Math.max(0,
    Math.min(endTime, child.endTime) - Math.max(startTime, child.startTime)), 0)
  return { startTime, duration, selfTime: Math.max(0, duration - childTime) }
}

function functionRows(tasks, traceDuration, sampled) {
  const rows = new Map()
  for (const task of tasks) {
    let frame
    if (sampled) {
      frame = task.event.args?.data?.callFrame
    } else if (task.event.name === 'FunctionCall') {
      const data = task.event.args?.data ?? {}
      // FunctionCall trace 字段是一基，CPU profile 的 callFrame 字段本来就是零基。
      frame = { ...data, lineNumber: position(data.lineNumber - 1), columnNumber: position(data.columnNumber - 1) }
    }
    if (!frame || !frame.url) continue
    const { duration, selfTime } = taskRange(task, traceDuration)
    if (!duration) continue
    const key = JSON.stringify([frame.functionName ?? '', frame.url, frame.lineNumber, frame.columnNumber])
    const row = rows.get(key) ?? {
      functionName: frame.functionName || '(anonymous)', url: frame.url,
      lineNumber: position(frame.lineNumber), columnNumber: position(frame.columnNumber),
      selfTime: 0, totalTime: 0, calls: 0,
    }
    row.selfTime += selfTime
    row.totalTime += duration
    row.calls++
    rows.set(key, row)
  }
  return [...rows.values()]
    .sort((a, b) => b.selfTime - a.selfTime || b.totalTime - a.totalTime || a.url.localeCompare(b.url) || a.functionName.localeCompare(b.functionName))
    .slice(0, LIMIT).map((row) => ({ ...row, selfTime: round(row.selfTime), totalTime: round(row.totalTime) }))
}

function functionHotspots(trace, processed, tasks, duration, notes) {
  // ProfileChunk 常在辅助线程上发出；按 Profile 声明的采样线程筛选，而不是按 chunk.tid 筛选。
  let profiles = []
  try {
    const profileEvents = trace.traceEvents.filter((event) => event.name === 'Profile' || event.name === 'ProfileChunk')
      .map((event) => {
        const data = event.args?.data ?? {}
        const cpuProfile = data.cpuProfile
        // Lighthouse 的辅助函数会扩展 Profile 内的数组，复制后再交给它，保持原始 trace 不变。
        // id 只在线程／进程上下文中唯一，先加 pid 防止其他 renderer/worker 覆盖主线程的 profile。
        return { ...event, id: `${event.pid}:${event.id}`, args: { ...event.args, data: { ...data,
          ...(event.name === 'Profile' ? { startTime: event.ts } : {}),
          ...(data.timeDeltas ? { timeDeltas: [...data.timeDeltas] } : {}),
          ...(cpuProfile ? { cpuProfile: { ...cpuProfile,
            ...(cpuProfile.nodes ? { nodes: [...cpuProfile.nodes] } : {}),
            ...(cpuProfile.samples ? { samples: [...cpuProfile.samples] } : {}),
            ...(cpuProfile.timeDeltas ? { timeDeltas: [...cpuProfile.timeDeltas] } : {}),
          } } : {}),
        } } }
      })
    profiles = CpuProfileModel.collectProfileEvents(profileEvents)
      .filter((profile) => processed._rendererPidToTid.get(profile.pid) === profile.tid)
  } catch (error) {
    notes.push(`CPU 采样结构无法解析：${error.message}`)
  }
  const sampledTasks = []
  for (const profile of profiles) {
    if (!profile.samples.length) continue
    try {
      // 默认保留采样边界，不把未知的起止区间扩充成一个完整的浏览器任务。
      // 每个 Profile 分开建树，避免不同 profiler 会话的栈相互嵌套。
      const events = CpuProfileModel.synthesizeTraceEvents({ ...profile, nodes: [...profile.nodes] })
      if (!events.length) continue
      sampledTasks.push(...TaskModel.getMainThreadTasks(events, processed.frames,
        processed.timestamps.traceEnd, processed.timestamps.timeOrigin))
    } catch (error) {
      notes.push(`部分 CPU 采样无法解析：${error.message}`)
    }
  }
  const sampledRows = functionRows(sampledTasks, duration, true)
  if (sampledRows.length) {
    notes.push('函数耗时来自 CPU 栈采样估计；calls 为观测到的连续栈段数，并非精确调用次数。含子调用的累计时间可能重叠。')
    return { topFunctions: sampledRows, functionTiming: 'cpu-sampling' }
  }
  const rows = functionRows(tasks, duration, false)
  if (rows.length) {
    notes.push('没有可用的 CPU 函数采样；热点仅来自 FunctionCall 时间线事件，未覆盖每个内部函数，不能当作完整 CPU 采样排名。')
    return { topFunctions: rows, functionTiming: 'trace-events' }
  }
  notes.push('时间线没有可用的 CPU 函数采样或 FunctionCall 位置，无法给出函数热点。')
  return { topFunctions: [], functionTiming: 'unavailable' }
}

/**
 * @param {import('lighthouse').LH.Trace|import('lighthouse').LH.TraceEvent[]} input
 * @returns {Promise<import('../types.mjs').PerformanceProfile>}
 */
export async function summarizePerformanceTrace(input) {
  const trace = traceObject(input)
  const context = { computedCache: new Map() }
  let processed
  let tasks
  try {
    ;[processed, tasks] = await Promise.all([
      ProcessedTrace.request(trace, context), MainThreadTasks.request(trace, context),
    ])
  } catch (error) {
    throw new Error(`无法解析 Performance 主线程时间线：${error.message}`, { cause: error })
  }
  const duration = processed.timings.traceEnd
  if (!Number.isFinite(duration) || duration < 0 || !tasks.length)
    throw new Error('Performance trace 缺少有效的主线程任务或观测时长')
  const notes = ['统计范围为本次导航的 renderer 主线程；耗时为实际 trace 观测值，不等同 Lighthouse 模拟 TBT 或真实 INP。']
  const totals = { mainThreadTime: 0, scriptingTime: 0, renderingTime: 0, paintingTime: 0, gcTime: 0 }
  const longTasks = []
  const gcEvents = []
  let layoutCount = 0
  let paintCount = 0
  let maxTaskDuration = 0
  let longTaskTime = 0
  let blockingTime = 0
  for (const task of tasks) {
    const range = taskRange(task, duration)
    if (!range.duration) continue
    totals.mainThreadTime += range.selfTime
    const group = task.group.id
    if (group === 'scriptEvaluation' || group === 'scriptParseCompile') totals.scriptingTime += range.selfTime
    if (group === 'styleLayout') totals.renderingTime += range.selfTime
    if (group === 'paintCompositeRender') totals.paintingTime += range.selfTime
    if (group === 'garbageCollection') {
      totals.gcTime += range.selfTime
      if (task.parent?.group.id !== 'garbageCollection' && !task.unbounded)
        gcEvents.push({ name: task.event.name, startTime: round(range.startTime), duration: round(range.duration) })
    }
    if (task.event.name === 'Layout') layoutCount++
    if (task.event.name === 'Paint') paintCount++
    // 只有完整的根任务能用于长任务判断；裁切跨边界任务会改变其阈值含义。
    if (task.parent || task.unbounded || task.startTime < 0 || task.endTime > duration) continue
    maxTaskDuration = Math.max(maxTaskDuration, task.duration)
    if (task.duration > 50) {
      const blocked = task.duration - 50
      longTaskTime += task.duration
      blockingTime += blocked
      longTasks.push({ startTime: round(task.startTime), duration: round(task.duration),
        blockingTime: round(blocked), url: task.attributableURLs[0] || '' })
    }
  }
  if (tasks.some((task) => task.unbounded)) notes.push('部分原始任务缺少结束事件；模型推断的持续时间不用于完整长任务计数。')
  const hotspot = functionHotspots(trace, processed, tasks, duration, notes)
  return {
    version: 1, scope: 'navigation', duration: round(duration),
    ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, round(value)])),
    gcCount: gcEvents.length,
    longTaskCount: longTasks.length, longTaskTime: round(longTaskTime), maxTaskDuration: round(maxTaskDuration), blockingTime: round(blockingTime),
    layoutCount, paintCount, ...hotspot,
    longTasks: longTasks.sort((a, b) => b.duration - a.duration || a.startTime - b.startTime).slice(0, LIMIT),
    gcEvents: gcEvents.sort((a, b) => b.duration - a.duration || a.startTime - b.startTime).slice(0, LIMIT),
    notes,
  }
}

/** 保存可导入 Chrome DevTools Performance 的原始 trace，逐事件写入避免一次复制大字符串。 */
export async function savePerformanceTrace(trace, file) {
  await saveTrace(traceObject(trace), file)
  return file
}
