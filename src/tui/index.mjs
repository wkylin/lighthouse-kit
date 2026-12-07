import fs from 'node:fs'
import path from 'node:path'
import { ConfigError } from '../config.mjs'
import { openInBrowser } from '../preview.mjs'
import { renderTui } from './render.mjs'

const SECTION_ORDER = ['overview', 'pages', 'playbook']

function playbookRows(playbook) {
  const rows = []
  for (const quadrant of ['doFirst', 'plan', 'opportunistic', 'defer', 'unclassified']) {
    for (const item of Array.isArray(playbook?.[quadrant]) ? playbook[quadrant] : []) rows.push({ ...item, quadrant })
  }
  return rows
}

function selectedReport({ analysis, playbook, roundDir, section, selectedIndex }) {
  let page = null
  if (section === 'overview') page = analysis.pages?.[selectedIndex]
  if (section === 'pages') page = analysis.pages?.[selectedIndex]
  if (section === 'playbook') {
    const finding = playbookRows(playbook)[selectedIndex]?.finding
    page = (finding?.pages ?? []).map((name) => analysis.pages?.find((item) => item.page === name))
      .find((item) => item?.ok && Number.isInteger(item.representative) && item.slug)
  }
  if (page?.ok && Number.isInteger(page.representative) && page.slug) {
    const lighthouse = path.join(roundDir, 'pages', page.slug, `run-${page.representative}`, 'lighthouse.html')
    if (fs.existsSync(lighthouse)) return lighthouse
  }
  return path.join(roundDir, 'docs', 'dev.html')
}

/**
 * Run an interactive, read-only terminal summary.
 * @param {{analysis:import('../types.mjs').Analysis,playbook:import('../types.mjs').PlaybookClassification,roundDir:string,input?:NodeJS.ReadStream&{setRawMode?:(enabled:boolean)=>void},output?:NodeJS.WriteStream,open?:(file:string)=>unknown}} options
 */
export async function runTui({ analysis, playbook, roundDir, input = process.stdin, output = process.stdout, open = openInBrowser }) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function')
    throw new ConfigError('配置错误：lhkit tui 需要交互式 TTY；非交互环境请使用 lhkit preview [轮次] 打开报告')

  let section = 'overview'
  let selectedIndex = 0
  let notice = ''
  let finished = false
  let rawMode = false
  let buffer = ''
  let pending = Promise.resolve()
  let finishLoop
  const loop = new Promise((resolve) => { finishLoop = resolve })

  const sectionCount = () => section === 'playbook' ? playbookRows(playbook).length : (analysis.pages?.length ?? 0)
  const draw = () => {
    const screen = renderTui(analysis, playbook, { section, selectedIndex, width: output.columns })
    output.write(`\x1b[2J\x1b[H${screen}${notice ? `\n\n${notice}` : ''}\n`)
  }
  const finish = () => {
    if (finished) return
    finished = true
    finishLoop()
  }
  const openSelected = async () => {
    const file = selectedReport({ analysis, playbook, roundDir, section, selectedIndex })
    try {
      await open(file)
      notice = `已请求打开：${file}`
    } catch (error) {
      notice = `打开报告失败：${error?.message ?? String(error)}`
    }
    draw()
  }
  const handleKey = async (key) => {
    if (finished) return
    if (key === 'q' || key === '\u0003') return finish()
    if (key === '\t') {
      section = SECTION_ORDER[(SECTION_ORDER.indexOf(section) + 1) % SECTION_ORDER.length]
      selectedIndex = 0
      notice = ''
      draw()
      return
    }
    if (key === 'ArrowUp' || key === 'k' || key === 'ArrowDown' || key === 'j') {
      const count = sectionCount()
      if (count) {
        const delta = key === 'ArrowUp' || key === 'k' ? -1 : 1
        selectedIndex = Math.max(0, Math.min(count - 1, selectedIndex + delta))
      } else selectedIndex = 0
      notice = ''
      draw()
      return
    }
    if (key === '\r' || key === '\n' || key === 'o') await openSelected()
  }
  const onData = (chunk) => {
    buffer += String(chunk)
    while (buffer && !finished) {
      if (buffer.startsWith('\x1b[')) {
        if (buffer.length < 3) return
        const sequence = buffer.slice(0, 3)
        buffer = buffer.slice(3)
        const key = sequence === '\x1b[A' ? 'ArrowUp' : sequence === '\x1b[B' ? 'ArrowDown' : null
        if (key) pending = pending.then(() => handleKey(key)).catch((error) => { notice = error.message; draw() })
        continue
      }
      const key = buffer[0]
      buffer = buffer.slice(1)
      pending = pending.then(() => handleKey(key)).catch((error) => { notice = error.message; draw() })
    }
  }
  const onEnd = () => finish()
  const onError = () => finish()

  input.on('data', onData)
  input.once('end', onEnd)
  input.once('error', onError)
  try {
    input.setRawMode(true)
    rawMode = true
    output.write('\x1b[?25l')
    draw()
    input.resume()
    await loop
    await pending
  } finally {
    input.off('data', onData)
    input.off('end', onEnd)
    input.off('error', onError)
    if (rawMode) {
      try { input.setRawMode(false) } catch {}
      output.write('\x1b[?25h\n')
    }
  }
}
