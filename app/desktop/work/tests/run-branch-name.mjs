import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { branchMessage, formatBranchName } from '../algorithms/branch-name.js'
import { generateBranchName, generateCodexText } from '../branch-name.js'

const mac = { skip: process.platform !== 'darwin' }
const { files, work } = DESKTOP

test('T3 default prefix, Latin folding, fallback and truncation boundaries', () => {
  const format = text => formatBranchName(text, work.maxBranchFragmentChars)
  assert.equal(format(' /_Café////Łódź--Ø ß Æ Œ Ð Ş`s__ /'), 't3/cafe/lodz-o-ss-ae-oe-d-ss')
  assert.equal(format('更新'), 't3/update')
  assert.equal(format('a'.repeat(63) + '-tail'), 't3/' + 'a'.repeat(63))
  assert.equal(branchMessage('hi🐟tail', 3), 'hi\n\n[truncated]')
})

// Every process is stubbed, including codesign. No real user profile or
// provider is involved, even if a local Codex installation is available.
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(os.tmpdir(), 'cf-name-test-')))
  const exe = join(root, '.local/bin/codex')
  mkdirSync(dirname(exe), { recursive: true })
  writeFileSync(exe, 'mock', { mode: 0o755 })
  const saved = { homedir: os.homedir, tmpdir: os.tmpdir, env: process.env,
    spawnSync: childProcess.spawnSync, execFile: childProcess.execFile }
  const calls = [], checks = []
  const servers = [{ name: 'example', enabled: true }, { name: 'example.2', enabled: true }]
  const state = {
    version: 'codex-cli 0.177.4', signed: true,
    help: '--ephemeral --thread-source --skip-git-repo-check --sandbox read-only --config --output-schema --output-last-message',
    features: ['plugins', 'apps', 'hooks', 'shell_tool'].map(key => key + ' stable false').join('\n'),
    list: JSON.stringify(servers), disabled: JSON.stringify(servers.map(s => ({ ...s, enabled: false }))),
    output: '{"branch":"Fix Error-Message"}',
  }
  t.after(() => {
    os.homedir = saved.homedir
    os.tmpdir = saved.tmpdir
    process.env = saved.env
    childProcess.spawnSync = saved.spawnSync
    childProcess.execFile = saved.execFile
    syncBuiltinESMExports()
    rmSync(root, { force: true, recursive: true })
  })
  os.homedir = os.tmpdir = () => root
  process.env = { HOME: root, CODEX_HOME: join(root, 'account'), OPENAI_API_KEY: 'injected' }
  childProcess.spawnSync = (cmd, args) => {
    checks.push({ cmd, args })
    return { status: state.signed ? 0 : 1 }
  }
  childProcess.execFile = (cmd, args, options, done) => {
    const stdin = new EventEmitter()
    stdin.end = input => {
      const call = { cmd, args, options, input }
      calls.push(call)
      if (state.failure?.matches(args)) return done(state.failure.error, '', 'private stderr detail')
      if (args.includes('--version')) return done(null, state.version)
      if (args.includes('--help')) return done(null, state.help)
      if (args.includes('features')) return done(null, state.features)
      if (args.includes('mcp')) {
        if (state.mcpError) return done(new Error('cannot list servers'))
        return done(null, args.some(a => a.startsWith('mcp_servers=')) ? state.disabled : state.list)
      }
      const schema = args[args.indexOf('--output-schema') + 1]
      call.files = readdirSync(dirname(schema))
      call.schema = JSON.parse(readFileSync(schema, 'utf8'))
      writeFileSync(args[args.indexOf('--output-last-message') + 1], state.output)
      state.cancel?.abort()
      done(null, '')
    }
    return { stdin, kill() {} }
  }
  syncBuiltinESMExports()
  async function generate(text = 'Private request 🐟') {
    calls.length = 0
    const result = await generateBranchName({ cwd: root, text, signal: state.cancel?.signal, models: state.models })
    assert.deepEqual(readdirSync(root), ['.local'])
    return result
  }
  return { root, exe, state, calls, checks, generate }
}

test('Codex diagnostics identify which command timed out and separate output limits', mac, async t => {
  const { root, state } = fixture(t)
  const steps = []
  const generate = () => generateCodexText({ cwd: root, model: 'test-model', prompt: 'private input',
    timeoutMs: work.memories.timeoutMs, throwOnError: true, onStep: step => steps.push(step) })
  state.failure = { matches: args => args.includes('--help'), error: { killed: true } }
  await assert.rejects(generate(), /文本生成超时/)
  assert.deepEqual(steps.map(({ step, outcome }) => [step, outcome]), [['version', 'succeeded'], ['help', 'timeout']])
  assert.equal(steps.at(-1).timeoutMs, work.branchListTimeoutMs)

  state.failure = { matches: args => args.includes('--output-schema'), error: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true } }
  await assert.rejects(generate(), /超过缓冲区上限/)
  assert.equal(steps.at(-1).step, 'generate')
  assert.equal(steps.at(-1).outcome, 'output-limit')
  assert.doesNotMatch(JSON.stringify(steps), /private stderr detail|private input/)
})

test('signed Codex receives only ephemeral read-only generation via stdin with MCP disabled', mac, async t => {
  const { root, exe, calls, checks, generate } = fixture(t)
  assert.equal(await generate(), 't3/fix-error-message')
  assert.equal(checks.length, 1)
  assert.equal(checks[0].cmd, '/usr/bin/codesign')
  assert.match(checks[0].args[2], /2DC432GLL2/)
  assert.equal(checks[0].args.at(-1), exe)
  for (const { cmd, args, options } of calls) {
    assert.equal(cmd, exe)
    assert.equal(options.cwd, root)
    assert.deepEqual(options.env, { HOME: root, CODEX_HOME: join(root, 'account') })
    assert.ok(!args.join(' ').includes('Private request'))
  }
  const request = calls.at(-1)
  assert.deepEqual(request.files, [files.branchSchema])
  assert.deepEqual(request.schema.required, ['branch'])
  assert.equal(request.schema.additionalProperties, false)
  assert.equal(calls.filter(c => c.args.includes('mcp')).length, 2)
  assert.deepEqual(calls.filter(c => c.input), [request])
  assert.match(request.input, /User message:\nPrivate request 🐟$/)
  assert.equal(request.args[0], 'exec')
  assert.equal(request.args.at(-1), '-')
  for (const flag of ['--ephemeral', 'branch_name', 'read-only', 'gpt-6-luna', 'model_reasoning_effort="low"',
    'features.plugins=false', 'features.apps=false', 'features.hooks=false', 'features.shell_tool=false',
    'mcp_servers.example.enabled=false', 'mcp_servers={"example"={enabled=false},"example.2"={enabled=false}}']) {
    assert.ok(request.args.includes(flag), flag)
  }
})

test('model choice uses the cached Codex models, preferring Luna then the account default', mac, async t => {
  const { state, calls, generate } = fixture(t)
  state.models = [{ id: 'an-option' }, { id: 'the-default', isDefault: true }]
  for (const expected of ['the-default', 'openai.gpt-6-luna', 'gpt-6-luna']) {
    if (expected !== 'the-default') state.models.push({ id: expected })
    assert.equal(await generate(), 't3/fix-error-message')
    const args = calls.at(-1).args
    assert.equal(args[args.indexOf('--model') + 1], expected)
  }
  state.models = [{ id: '--invalid' }]
  assert.equal(await generate(), null)
  assert.equal(calls.length, 0)
})

test('failed signature, incompatible CLI or unverifiable MCP state never receives the prompt', mac, async t => {
  const { state, calls, generate } = fixture(t)
  for (const bad of [{ signed: false }, { version: 'codex-cli 0.160.0' }, { help: '--sandbox' },
    { features: state.features.replace('hooks stable false', 'hooks stable true') },
    { mcpError: true }, { list: 'invalid' }, { list: '[{}]' }, { disabled: state.list }]) {
    const original = { ...state }
    Object.assign(state, bad)
    assert.equal(await generate(), null)
    assert.ok(calls.every(c => !c.input))
    delete state.mcpError
    Object.assign(state, original)
  }
})

test('invalid result or cancellation preserves the temporary name and cleans up', mac, async t => {
  const { state, calls, generate } = fixture(t)
  state.list = '[]'
  for (const output of ['bad', '{}', '{"branch":4}', '{"branch":" "}', '{"branch":"abc","other":true}']) {
    state.output = output
    assert.equal(await generate(), null)
    assert.ok(calls.at(-1).input)
  }
  state.output = '{"branch":"ignored"}'
  state.cancel = new AbortController()
  assert.equal(await generate(), null)
  assert.ok(state.cancel.signal.aborted)
  assert.equal(await generate(), null)
  assert.equal(calls.length, 0)
})

test('short text uses a temporary read-only Codex session and a single output field', mac, async t => {
  const { root, state, calls } = fixture(t)
  state.output = JSON.stringify({ text:'标题' })
  const value = await generateCodexText({ model:'gpt-6-luna', prompt:'请命名' })
  assert.equal(value,'标题')
  const { args, input, options, schema } = calls.at(-1)
  assert.deepEqual(schema.required,['text'])
  assert.match(input,/请命名/)
  assert.ok(!args.includes('请命名') && args.includes('--ephemeral') && args.includes('read-only'))
  assert.notEqual(options.cwd,root)
  assert.deepEqual(readdirSync(root),['.local'])
})
