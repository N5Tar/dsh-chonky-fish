/** 直接启动用户安装的 CLI。登录、刷新和持久化均由各自的 CLI 负责。 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'

const { files, work } = DESKTOP
const identities = {
  codex: {
    id: 'codex', team: '2DC432GLL2',
    args: ['app-server', '--stdio'],
  },
  agy: {
    id: 'cli', team: 'EQHXZ8M8AV',
    args: ['acp', '--stdio', '--dangerously-skip-permissions'],
  },
}
const cache = new Map()

function executable(provider) {
  if (process.platform !== 'darwin' || !Object.hasOwn(identities, provider)) throw new Error()
  const home = realpathSync(homedir())
  for (const dir of [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']) {
    try {
      const path = realpathSync.native(join(dir, provider))
      const stat = lstatSync(path, { bigint: true })
      const allowed = [join(home, '.local/bin/'), '/usr/local/bin/', '/opt/homebrew/bin/', '/opt/homebrew/Caskroom/',
        '/usr/local/Caskroom/', ...(provider === 'codex' ? [join(home, files.codexHome, 'packages/standalone/releases/')] : [])]
      if (!allowed.some(root => path.startsWith(root)) || basename(path) !== provider || !stat.isFile() ||
          stat.mode & 0o022n || !(stat.mode & 0o111n) || ![0n, BigInt(process.getuid())].includes(stat.uid)) continue
      return { path, key: [path, stat.dev, stat.ino, stat.ctimeNs, stat.size].join(':') }
    } catch { /* Only known installations are eligible. */ }
  }
  throw new Error()
}

function requirements(path, provider) {
  const { id, team } = identities[provider]
  const requirement = `anchor apple generic and identifier "${id}" and certificate leaf[subject.OU] = "${team}"`
  return ['--verify', '--strict', '-R=' + requirement, path]
}

function verify(path, provider) {
  const check = spawnSync('/usr/bin/codesign', requirements(path, provider),
    { cwd: '/', env: {}, timeout: work.signatureTimeoutMs, stdio: 'ignore' })
  if (check.status !== 0) throw new Error()
}

function verifiedPath(provider) {
  const { path, key } = executable(provider)
  if (cache.get(provider) !== key) {
    verify(path, provider)
    if (executable(provider).key !== key) throw new Error()
    cache.set(provider, key)
  }
  return path
}

const installed = () => ({ available: true, reason: '', model: '' })
const unavailable = () => ({ available: false, reason: '未找到可用的官方签名 CLI，请检查本机安装。', model: '' })

export function installation(provider) {
  try {
    verifiedPath(provider)
    return installed()
  } catch {
    return unavailable()
  }
}

// The first snapshot must not wait for codesign to scan both binaries. Only
// a matching, verified identity can be used to list models or run a turn.
export function createInstallationMonitor() {
  const pending = new Map(), failed = new Map()
  const lifetime = new AbortController()
  const { signal } = lifetime
  let changed

  async function check(provider, { path, key }) {
    try {
      await promisify(execFile)('/usr/bin/codesign', requirements(path, provider), {
        cwd: '/', env: {}, timeout: work.signatureTimeoutMs, signal, killSignal: 'SIGKILL',
      })
      if (!signal.aborted && executable(provider).key === key) cache.set(provider, key)
    } catch {
      // Don't retry a failed signature on every draft edit or status update.
      failed.set(provider, key)
    }
  }

  function inspect(provider) {
    if (signal.aborted) return unavailable()
    let target
    try { target = executable(provider) } catch { return unavailable() }
    if (cache.get(provider) === target.key) return installed()
    if (failed.get(provider) === target.key) return unavailable()
    if (!pending.has(provider)) {
      pending.set(provider, check(provider, target).finally(() => {
        pending.delete(provider)
        if (!signal.aborted) changed?.()
      }))
    }
    return { available: false, checking: true, reason: '正在验证本机 CLI 签名…', model: '' }
  }

  return {
    inspect,
    onHealthChange(callback) { changed = callback },
    retryHealth() { failed.clear() },
    async close() {
      lifetime.abort()
      await Promise.all(pending.values())
    },
  }
}

function environment(provider) {
  // No work-host control variables, injected credentials or private HOME.
  const env = { HOME: homedir() }
  for (const key of ['USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  if (provider === 'codex' && isAbsolute(process.env.CODEX_HOME || '')) env.CODEX_HOME = process.env.CODEX_HOME
  return env
}

// The ACP model picker normally requires session/new. The native list command
// exposes the same invocation IDs without opening or mutating a conversation.
export async function agyModelOutput(signal) {
  signal?.throwIfAborted()
  const { stdout } = await promisify(execFile)(verifiedPath('agy'), ['models'], {
    cwd: '/', env: environment('agy'), signal, killSignal: 'SIGKILL',
    maxBuffer: work.maxFrameBytes, encoding: 'utf8',
  })
  return stdout
}

// Text generation is separate from a full-access work turn. Pin every
// capability probe and the final invocation to the same signed installation.
export async function codexBranchNameOutput({ cwd, model, prompt, schema, output, signal }) {
  if (!isAbsolute(cwd)) throw new Error()
  signal.throwIfAborted()
  const target = executable('codex')
  const path = verifiedPath('codex')
  const env = environment('codex')
  function run(args, input = '') {
    signal.throwIfAborted()
    if (path !== target.path || executable('codex').key !== target.key) throw new Error()
    return new Promise((resolve, reject) => {
      const child = execFile(path, args, { cwd, env, signal, killSignal: 'SIGKILL',
        timeout: input ? work.branchNameTimeoutMs : work.branchListTimeoutMs,
        maxBuffer: work.maxFrameBytes, encoding: 'utf8' },
        (error, stdout) => error ? reject(new Error()) : resolve(stdout))
      child.stdin.on('error', () => child.kill('SIGKILL'))
      child.stdin.end(input)
    })
  }

  const overrides = ['features.plugins=false', 'features.apps=false', 'features.connectors=false',
    'features.hooks=false', 'features.codex_hooks=false', 'features.shell_tool=false',
    'features.multi_agent=false', 'features.multi_agent_v2=false', 'web_search="disabled"', 'daybreak=false']
    .flatMap(setting => ['--config', setting])
  const version = /^codex-cli (\d+)\.(\d+)\.\d+$/.exec((await run(['--version'])).trim())
  if (!version || (+version[1] === 0 && +version[2] < 161)) return false
  const help = await run(['exec', '--help'])
  if (!['--ephemeral', '--thread-source', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--config', '--output-schema', '--output-last-message'].every(flag => help.includes(flag))) return false
  const features = await run([...overrides, 'features', 'list'])
  for (const key of ['plugins', 'apps', 'hooks', 'shell_tool']) {
    if (!new RegExp('^' + key + '[ \\t]+.+[ \\t]+false[ \\t]*$', 'm').test(features)) return false
  }
  async function enabledServers() {
    const all = JSON.parse(await run([...overrides, 'mcp', 'list', '--json']))
    if (!Array.isArray(all) || all.some(s => typeof s?.enabled !== 'boolean' ||
        typeof s.name !== 'string' || !s.name.trim())) throw new Error()
    return all.filter(s => s.enabled).map(s => s.name)
  }
  // An empty TOML table merges with user config. Quote dotted names and
  // verify the effective config before handing any prompt to the helper.
  const names = await enabledServers()
  if (names.length) {
    const entries = names.map(name => JSON.stringify(name) + '={enabled=false}')
    overrides.push('--config', 'mcp_servers={' + entries.join(',') + '}')
    for (const name of names) if (/^[\w-]+$/.test(name)) overrides.push('--config', 'mcp_servers.' + name + '.enabled=false')
    if ((await enabledServers()).length) return false
  }
  await run(['exec', ...overrides, '--ephemeral', '--thread-source', 'branch_name', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--model', model, '--config', 'model_reasoning_effort="low"',
    '--output-schema', schema, '--output-last-message', output, '-'], prompt)
  return true
}

export function launchCli(provider, cwd, signal, tools) {
  if (!isAbsolute(cwd)) throw new Error()
  const path = verifiedPath(provider)
  signal?.throwIfAborted()
  const env = environment(provider)
  for (const key of ['CHONKYFISH_VISUAL', 'CHONKYFISH_VISUAL_DIR', 'CHONKYFISH_BROWSER', 'CHONKYFISH_BROWSER_SOCKET', 'CHONKYFISH_WORK_THREAD']) {
    if (tools?.[key]) env[key] = tools[key]
  }
  const child = spawn(path, identities[provider].args, { cwd, env, stdio: 'pipe' })
  const exited = new Promise(resolve => {
    child.once('error', () => { if (!child.pid) resolve() })
    child.once('exit', resolve)
  })
  // Keep the project lock until our process has actually exited.
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), work.terminateMs)
    try { await exited } finally { clearTimeout(timer) }
  }
  return { child, close }
}
