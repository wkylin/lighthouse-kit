import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const BIN = fileURLToPath(new URL('../../bin/lhkit.mjs', import.meta.url))

async function project(t, { analysis = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lhkit-tui-cli-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(path.join(root, 'lhkit.config.mjs'), "export default { serve: { url: 'https://example.test' }, pages: ['/'] }\n")
  const roundDir = path.join(root, '.lhkit/runs/review')
  await fs.mkdir(roundDir, { recursive: true })
  await fs.writeFile(path.join(roundDir, 'round.json'), JSON.stringify({ id: 'review', name: 'review', origin: 'https://example.test',
    startedAt: '2026-12-07T00:00:00.000Z', finishedAt: '2026-12-07T00:01:00.000Z', status: 'complete', pagesRequested: ['/'], formFactor: 'mobile', scanProfile: 'quick', runs: 1 }))
  if (analysis) await fs.writeFile(path.join(roundDir, 'analysis.json'), JSON.stringify({
    round: { id: 'review', name: 'review', origin: 'https://example.test', formFactor: 'mobile', scanProfile: 'quick', runs: 1 }, pages: [], findings: [],
  }))
  return root
}

const cli = (args, cwd) => exec(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, LHKIT_NO_OPEN: '1' }, timeout: 10000 })

test('tui command rejects non-tty invocation with an actionable message and no ANSI', async (t) => {
  const root = await project(t)
  let error
  try { await cli(['tui', 'review'], root) } catch (caught) { error = caught }
  assert.ok(error)
  assert.equal(error.code, 2)
  assert.match(error.stderr, /TTY/)
  assert.match(error.stderr, /lhkit preview/)
  assert.doesNotMatch(error.stdout + error.stderr, /\x1b\[[0-9;]*[A-Za-z]/)
})

test('tui command reports missing analysis clearly', async (t) => {
  const root = await project(t, { analysis: false })
  let error
  try { await cli(['tui', 'review'], root) } catch (caught) { error = caught }
  assert.ok(error)
  assert.equal(error.code, 2)
  assert.match(error.stderr, /analysis\.json/)
  assert.match(error.stderr, /lhkit analyze/)
})

test('tui command accepts at most one round name', async (t) => {
  const root = await project(t)
  let error
  try { await cli(['tui', 'review', 'extra'], root) } catch (caught) { error = caught }
  assert.ok(error)
  assert.equal(error.code, 2)
  assert.match(error.stderr, /lhkit tui \[轮次\]/)
})
