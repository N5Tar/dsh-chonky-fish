/**
 * 桌面 Pi 对话驱动。假进程代替真的 pi，不要求本机安装。
 *
 *   node app/desktop/tests/run-pi-host.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { profilePrompt } from '../../../core/modules/persona/profile-prompt.js'
import { createPiHost, defaultSessionDir } from '../pi-host.js'

const results = []
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    results.push({ name, ok: true })
  }, error => {
    results.push({ name, ok: false, error })
  })
}

function writeFakePi(dir) {
  const log = join(dir, 'stdin.log')
  const script = join(dir, 'fake-pi.mjs')
  writeFileSync(script, `
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const log = ${JSON.stringify(log)}
const rl = createInterface({ input: process.stdin })
rl.on('line', line => {
  appendFileSync(log, line + '\\n')
  const msg = JSON.parse(line)
  if (msg.type !== 'prompt') return
  const reply = { id: msg.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } }
  const message = { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '游过来啦' }] } }
  const settled = { type: 'agent_settled', aborted: false }
  process.stdout.write(JSON.stringify(reply) + '\\n')
  process.stdout.write(JSON.stringify(message) + '\\n')
  process.stdout.write(JSON.stringify(settled) + '\\n')
})
`)
  return { script, log }
}

await test('一轮对话把用户的话写给进程，并读回助手文字', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-pi-'))
  try {
    const fake = writeFakePi(dir)
    const sessionDir = join(dir, 'sessions')
    const seen = []
    const host = createPiHost({
      command: process.execPath,
      argsPrefix: [fake.script],
      sessionDir,
      spawnImpl(command, args, options) {
        seen.push({ command, args, options })
        return spawn(command, args, options)
      },
    })
    const result = await host.send('你好')
    assert.equal(result.text, '游过来啦')
    const lines = readFileSync(fake.log, 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const command = JSON.parse(lines[0])
    assert.equal(command.type, 'prompt')
    assert.equal(command.message, '你好')
    assert.equal(seen[0].args.includes('--session-dir'), true)
    assert.equal(seen[0].args[seen[0].args.indexOf('--session-dir') + 1], sessionDir)
    assert.equal(sessionDir.includes(`${homedir()}/.dsh`), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('默认全权限，没有只读开关和确认弹窗开关', () => {
  const host = createPiHost({ sessionDir: join(tmpdir(), 'chonkyfish-sessions'), command: 'pi' })
  for (const flag of ['--no-tools', '--no-builtin-tools', '--tools', '--ask']) {
    assert.equal(host.args.includes(flag), false, flag)
  }
  assert.equal(host.args.join(' ').includes('read-only'), false)
  assert.match(host.notice, /全权限/)
  assert.match(host.notice, /用户权限/)
  assert.match(host.notice, /没有沙箱/)
  const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dependencies['@earendil-works/pi-coding-agent'], undefined)
  assert.equal(pkg.files.some(item => item.startsWith('app/dsh/')), true)
  assert.equal(pkg.files.includes('app/shared/**'), true)
  assert.equal(pkg.files.some(item => String(item).includes('app/desktop')), false)
})

await test('人格文本来自 core，不在桌面里再写一份', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-persona-'))
  try {
    const profileDirectory = join(dir, 'profile')
    const context = { profileDirectory, memoryRoot: join(dir, 'memory'), memoryEnabled: true }
    const host = createPiHost({ sessionDir: join(dir, 'sessions'), personaContext: context, command: 'pi' })
    const prompt = host.args[host.args.indexOf('--append-system-prompt') + 1]
    assert.equal(prompt.includes(profilePrompt.render({ profileDirectory })), true)
    const source = readFileSync(new URL('../pi-host.js', import.meta.url), 'utf8')
    assert.equal(source.includes('我的个人资料放在这里'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('每轮人格只包含启用的工具和记忆，日记不会引用已停用的日程', () => {
  const disabled = new Set()
  const memoryRoot = join(tmpdir(), 'chonkyfish-test-memory')
  const host = createPiHost({
    personaContext: { memoryRoot, isActive: id => !disabled.has(id) },
  })
  const prompt = () => host.args.at(-1)
  assert.ok(prompt().includes(memoryRoot))
  assert.match(prompt(), /fish_schedule/)
  disabled.add('companion.memory')
  assert.equal(prompt().includes(memoryRoot), false)
  assert.match(prompt(), /fish_skill/)
  disabled.delete('companion.memory')
  disabled.add('companion.skills')
  disabled.add('companion.schedule')
  disabled.add('companion.perception')
  assert.equal(prompt().includes(memoryRoot), false)
  assert.doesNotMatch(prompt(), /fish_skill|fish_schedule|perception_get_owner_state/)
  assert.match(prompt(), /### 日记/)
  disabled.add('companion.diary')
  disabled.add('companion.tools')
  assert.doesNotMatch(prompt(), /### 日记|### 我的个人资料/)
})

await test('停用 Pi 或模型连接后不拉起进程，也不创建会话目录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-pi-'))
  const sessionDir = join(dir, 'sessions')
  try {
    for (const inactive of ['companion.pi', 'connections.models']) {
      const host = createPiHost({
        sessionDir,
        personaContext: { isActive: id => id !== inactive },
        spawnImpl() { assert.fail('不得启动 Pi') },
      })
      assert.throws(() => host.send('你好'), /已停用/)
      assert.equal(existsSync(sessionDir), false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('默认会话目录不落在 DSH home', () => {
  const dir = defaultSessionDir()
  assert.equal(dir.includes(`${homedir()}/.dsh`), false)
  assert.equal(dir.endsWith(`${join('.chonkyfish', 'desktop', 'pi-sessions')}`), true)
})

for (const item of results) {
  if (!item.ok) {
    console.error('FAIL', item.name)
    console.error(item.error)
    process.exitCode = 1
  } else {
    console.log('ok', item.name)
  }
}
if (results.some(item => !item.ok)) process.exit(1)
console.log(`${results.length} passed`)
