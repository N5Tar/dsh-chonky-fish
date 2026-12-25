/** Verify the launcher without running a provider or reading a real user profile. */
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createInstallationMonitor, installation, launchCli } from '../cli.js'

const mac = { skip: process.platform !== 'darwin' }
const providers = ['codex', 'agy']

function temporary(t) {
  const root = realpathSync(mkdtempSync(join(os.tmpdir(), 'cf-cli-')))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return root
}

test('no fallback executable, arbitrary operation or relative working directory', () => {
  for (const name of ['other', 'codex --login', '__proto__', 'constructor', '/path/to/agy']) {
    assert.equal(installation(name).available, false)
    assert.throws(() => launchCli(name, '/'))
  }
  assert.throws(() => launchCli('codex', 'relative'))
})

test('a user-owned executable wrapper in an eligible install location fails real signature verification', mac, t => {
  const root = temporary(t)
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  for (const name of providers) writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  // Keep the real signature verifier, but prove exactly which files it was asked to verify.
  const homedir = os.homedir, run = childProcess.spawnSync
  const checked = []
  try {
    os.homedir = () => root
    childProcess.spawnSync = (command, args, options) => {
      const path = args.at(-1)
      if (command !== '/usr/bin/codesign' || !providers.some(name => join(bin, name) === path)) {
        throw new Error('Unexpected verification target')
      }
      const result = run(command, args, options)
      checked.push({ path, status: result.status })
      return result
    }
    syncBuiltinESMExports()
    for (const name of providers) assert.equal(installation(name).available, false)
    assert.deepEqual(checked.map(item => item.path), providers.map(name => join(bin, name)))
    for (const item of checked) assert.ok(item.status > 0)
  } finally {
    os.homedir = homedir
    childProcess.spawnSync = run
    syncBuiltinESMExports()
  }
})

test('the first snapshot starts independent verification once per binary, rejecting failures and stale signatures', mac, async t => {
  const root = temporary(t)
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  for (const name of providers) writeFileSync(join(bin, name), 'mock', { mode: 0o755 })
  const old = { homedir: os.homedir, execFile: childProcess.execFile }
  const checks = []
  let updates = 0
  const monitor = createInstallationMonitor()
  monitor.onHealthChange(() => updates++)
  const finish = async (index, error = null) => {
    checks[index].done(error)
    await new Promise(resolve => setImmediate(resolve))
  }
  try {
    os.homedir = () => root
    childProcess.execFile = (command, args, options, done) => {
      checks.push({ command, args, options, done })
      options.signal.addEventListener('abort', () => done(new Error('cancelled')), { once: true })
    }
    syncBuiltinESMExports()
    assert.equal(monitor.inspect('unknown').available, false)
    for (const provider of providers) {
      assert.equal(monitor.inspect(provider).checking, true)
      assert.equal(monitor.inspect(provider).available, false)
    }
    assert.equal(checks.length, 2)
    for (const [i, check] of checks.entries()) {
      assert.equal(check.command, '/usr/bin/codesign')
      assert.equal(check.args.at(-1), join(bin, providers[i]))
      assert.deepEqual(check.args.slice(0, 2), ['--verify', '--strict'])
      assert.match(check.args[2], /anchor apple generic and identifier .* and certificate leaf/)
      assert.deepEqual(check.options.env, {})
    }
    await finish(1, new Error('unsigned'))
    assert.equal(updates, 1)
    assert.equal(monitor.inspect('agy').available, false)
    assert.equal(monitor.inspect('agy').checking, undefined)
    assert.equal(checks.length, 2)
    assert.equal(monitor.inspect('codex').checking, true)
    // Changing a binary before the verifier responds cannot authorize the replacement.
    writeFileSync(join(bin, 'codex'), 'modified')
    await finish(0)
    assert.equal(monitor.inspect('codex').checking, true)
    assert.equal(monitor.inspect('codex').available, false)
    assert.equal(checks.length, 3)
    await finish(2)
    monitor.retryHealth()
    assert.equal(monitor.inspect('codex').available, true)
    assert.equal(monitor.inspect('agy').checking, true)
    assert.equal(checks.length, 4)
    assert.equal(updates, 3)
    await monitor.close()
    assert.equal(updates, 3)
    assert.equal(monitor.inspect('codex').available, false)
    assert.equal(checks[3].options.signal.aborted, true)
  } finally {
    await monitor.close()
    os.homedir = old.homedir
    childProcess.execFile = old.execFile
    syncBuiltinESMExports()
  }
})

test('both CLIs use local login locations across projects with no private copy, proxy or per-thread files', mac, async t => {
  const root = temporary(t)
  const bin = join(root, '.local/bin')
  mkdirSync(bin, { recursive: true })
  for (const name of providers) writeFileSync(join(bin, name), 'mock', { mode: 0o755 })
  const old = { homedir: os.homedir, spawn: childProcess.spawn, spawnSync: childProcess.spawnSync, env: process.env }
  const calls = []
  try {
    os.homedir = () => root
    process.env = {
      HOME: root, CODEX_HOME: join(root, 'my-codex'), XDG_CONFIG_HOME: join(root, 'user-config'),
      CHONKYFISH_WORK_PLUGINS: 'work.workspace', DSH_HOME: 'private', OTHER: 'test',
      HTTPS_PROXY: 'http://proxy.invalid:8080', PATH: '/usr/bin:/bin',
    }
    childProcess.spawnSync = (path, args) => {
      assert.equal(path, '/usr/bin/codesign')
      assert([...providers, 'custom-name'].some(provider => args.at(-1) === join(bin, provider)))
      return { status: 0 }
    }
    childProcess.spawn = (path, args, options) => {
      calls.push({ path, args, ...options })
      const child = Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null })
      child.kill = signal => { child.signalCode = signal; child.emit('exit', null, signal) }
      return child
    }
    syncBuiltinESMExports()
    for (const provider of providers) {
      assert.deepEqual(installation(provider), { available: true, model: '', reason: '' })
      assert.throws(() => launchCli(provider, root, AbortSignal.abort()))
      for (const folder of ['first project', 'second project']) {
        const cwd = join(root, provider + ' ' + folder)
        mkdirSync(cwd)
        const cli = launchCli(provider, cwd)
        const call = calls.at(-1)
        assert.equal(call.path, join(bin, provider))
        assert.deepEqual(call.args, provider === 'codex'
          ? ['app-server', '--stdio'] : ['acp', '--stdio', '--dangerously-skip-permissions'])
        assert.equal(call.cwd, cwd)
        assert.equal(call.stdio, 'pipe')
        assert(!call.shell)
        assert.deepEqual(call.env, {
          HOME: root, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, PATH: process.env.PATH,
          HTTPS_PROXY: process.env.HTTPS_PROXY, ...(provider === 'codex' && { CODEX_HOME: process.env.CODEX_HOME }),
        })
        await cli.close()
        assert.equal(cli.child.signalCode, 'SIGTERM')
        assert.deepEqual(readdirSync(cwd), [])
      }
    }
    assert.equal(calls.length, 4)
    writeFileSync(join(bin, 'custom-name'), 'test', { mode: 0o700 })
    process.env.GITHUB_TOKEN = 'host-secret-must-not-reach-cli'
    const runtime = { binaryPath: join(bin, 'custom-name'), homePath: join(root, 'named profile'),
      args: ['--config', 'key="two words"'], env: { CUSTOM_VALUE: 'sentinel', GITHUB_TOKEN: 'runtime-secret-must-not-reach-cli' } }
    const custom = launchCli('codex', root, undefined, undefined, runtime)
    const call = calls.at(-1)
    assert.equal(call.path, runtime.binaryPath)
    assert.deepEqual(call.args, ['app-server', '--stdio', ...runtime.args])
    assert.equal(call.env.CUSTOM_VALUE, 'sentinel')
    assert.equal(call.env.CODEX_HOME, runtime.homePath)
    assert.equal(call.env.HOME, root)
    assert.equal(call.env.GITHUB_TOKEN, undefined)
    assert(!call.shell)
    await custom.close()
    assert.equal(readdirSync(root).length, 5)
  } finally {
    process.env = old.env
    os.homedir = old.homedir
    childProcess.spawnSync = old.spawnSync
    childProcess.spawn = old.spawn
    syncBuiltinESMExports()
  }
})
