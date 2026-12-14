import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runCli } from '../src/cli.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lhkit-wiki-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'src/router'), { recursive: true })
  fs.mkdirSync(path.join(root, 'src/pages'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src/router/index.js'), `export const routes = [{ path: '/', component: () => import('../pages/Home.vue') }]\n`)
  fs.writeFileSync(path.join(root, 'src/pages/Home.vue'), '<template><h1>Home</h1></template>')
  return root
}
function logger() {
  const messages = []
  return { messages, info: (x) => messages.push(x), warn: (x) => messages.push(x), error: (x) => messages.push(x) }
}

test('wiki command writes a source-only report in a fresh directory on each run', async (t) => {
  const root = fixture(t)
  const output = path.join(root, 'reports')
  const log = logger()
  const options = { cwd: root, env: { ...process.env, LHKIT_NO_OPEN: '1' }, log }
  assert.equal(await runCli(['wiki', '--source', root, '--output', output], options), 0)
  const [first] = fs.readdirSync(output)
  for (const file of ['wiki.html', 'wiki.md', 'wiki.json']) assert.ok(fs.existsSync(path.join(output, first, file)), file)
  const graph = JSON.parse(fs.readFileSync(path.join(output, first, 'wiki.json'), 'utf8'))
  assert.equal(graph.source.mode, 'source')
  assert.ok(graph.nodes.some((node) => node.type === 'route' && node.path === '/'))
  assert.ok(!JSON.stringify(graph).includes(root), 'absolute project path must not be serialized')
  fs.writeFileSync(path.join(output, first, 'keep.txt'), 'keep')
  assert.equal(await runCli(['wiki', '--source', root, '--output', output], options), 0)
  assert.equal(fs.readdirSync(output).length, 2)
  assert.equal(fs.readFileSync(path.join(output, first, 'keep.txt'), 'utf8'), 'keep')
  assert.ok(log.messages.some((message) => message.includes('Wiki：')))
})

test('wiki validates incompatible arguments without starting a browser or creating reports', async (t) => {
  const root = fixture(t)
  const opts = { cwd: root, log: logger() }
  await assert.rejects(runCli(['wiki', '--max-pages', '2'], opts), /需要配合 --url/)
  await assert.rejects(runCli(['wiki', '--url', 'file:\/\/\/etc\/passwd'], opts), /HTTP\/HTTPS/)
  await assert.rejects(runCli(['wiki', '--url', 'https://u:p@example.test'], opts), /不含用户凭据/)
  await assert.rejects(runCli(['wiki', '--source', ''], opts), /不能为空/)
  assert.equal(fs.existsSync(path.join(root, '.lhkit/wiki')), false)
})
