/** 直接启动用户安装的 CLI。登录、刷新和持久化均由各自的 CLI 负责。 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { drivers } from './drivers.js'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { windowsExecutable, verifyWindowsExecutable, verifyWindowsExecutableAsync } from '../../shared/platform/windows-work-security.js'

const { files, work } = DESKTOP
const cache = new Map()

// DSH is published as a Node package. Never run a shell shim or a
// project-local node_modules entry. Resolve only known global installations.
function dshExecutable(home, binaryPath) {
  const roots = [join(home, 'Library/pnpm/global/5/node_modules'), '/opt/homebrew/lib/node_modules',
    '/usr/local/lib/node_modules', join(dirname(process.execPath), '../lib/node_modules')]
  if (binaryPath) roots.unshift(join(dirname(binaryPath), '../lib/node_modules'))
  for (const root of roots) {
    try {
      const pkg = realpathSync(join(root, files.dshPackage))
      const path = join(pkg, files.dshEntry)
      if (binaryPath && binaryPath !== join(home, 'Library/pnpm/dsh') && realpathSync(binaryPath) !== path) continue
      const manifest = join(pkg, 'package.json')
      const key = [path]
      for (const file of [pkg, dirname(path), manifest, path]) {
        const stat = lstatSync(file, { bigint: true })
        if ((file === manifest || file === path ? !stat.isFile() : !stat.isDirectory()) ||
            stat.mode & 0o022n || ![0n, BigInt(process.getuid())].includes(stat.uid)) throw new Error()
        key.push(stat.dev, stat.ino, stat.ctimeNs, stat.size)
      }
      const metadata = JSON.parse(readFileSync(manifest, 'utf8'))
      if (metadata.name !== files.dshPackage || metadata.bin?.dsh !== files.dshEntry) continue
      return { path, key: key.join(':') }
    } catch { /* Try next global package root. */ }
  }
  throw new Error()
}

// The official Cursor install exposes agent and cursor-agent as symlinks
// to a shell wrapper. Pin its versioned runtime and entry point directly.
// Never execute the wrapper, an editor launcher, or a project's agent script.
function cursorExecutable(home, binaryPath) {
  const root = join(home, files.cursorVersions)
  const candidates = binaryPath ? [binaryPath] : ['cursor-agent', 'agent'].map(n => join(home, files.cursorBin, n))
  for (const candidate of candidates) {
    try {
      const launcher = realpathSync.native(candidate)
      const folder = dirname(launcher)
      if (!binaryPath && dirname(folder) !== root) continue
      const path = join(folder, files.cursorRuntime)
      const entry = join(folder, files.cursorEntry)
      const manifest = join(folder, files.cursorManifest)
      const key = [path]
      for (const file of [dirname(folder), folder, launcher, path, manifest, entry]) {
        const stat = lstatSync(file, { bigint: true })
        if ((file === dirname(folder) || file === folder ? !stat.isDirectory() : !stat.isFile()) ||
            stat.mode & 0o022n || ![0n, BigInt(process.getuid())].includes(stat.uid)) throw new Error()
        key.push(stat.dev, stat.ino, stat.ctimeNs, stat.size)
      }
      if (JSON.parse(readFileSync(manifest, 'utf8')).name !== '@anysphere/agent-cli-runtime') continue
      return { path, key: key.join(':') }
    } catch { /* Try the other official command name. */ }
  }
  throw new Error()
}

function invocation(provider, path, args) {
  if (provider === 'dsh') return [process.execPath, [path, ...args]]
  if (provider === 'cursor' && (process.platform !== 'win32' || path.toLowerCase().endsWith('\\' + DESKTOP.windows.workTools.cursorRuntime))) return [path, ['--disable-sigusr1', '--use-system-ca', join(dirname(path), files.cursorEntry), ...args]]
  return [path, args]
}

function executable(provider, binaryPath) {
  if (process.platform === 'win32') return windowsExecutable(provider, binaryPath)
  if (process.platform !== 'darwin' || !Object.hasOwn(drivers, provider)) throw new Error()
  const home = realpathSync(homedir())
  if (provider === 'cursor') return cursorExecutable(home, binaryPath)
  if (provider === 'dsh') return dshExecutable(home, binaryPath)
  const extra = provider === 'grok' ? [dirname(join(home, files.grokBinary))] : []
  const search = [...extra, join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin',
    ...(process.env.PATH || '').split(delimiter).filter(isAbsolute)]
  for (const dir of binaryPath ? [null] : new Set(search)) {
    try {
      const path = realpathSync.native(binaryPath || join(dir, provider))
      const stat = lstatSync(path, { bigint: true })
      if (!stat.isFile() ||
          stat.mode & 0o022n || !(stat.mode & 0o111n) || ![0n, BigInt(process.getuid())].includes(stat.uid)) continue
      return { path, key: [path, stat.dev, stat.ino, stat.ctimeNs, stat.size].join(':') }
    } catch { /* Try the next installation. */ }
  }
  throw new Error()
}

function requirements(path, provider) {
  const { id, team } = drivers[provider].launch
  const requirement = `anchor apple generic and identifier "${id}" and certificate leaf[subject.OU] = "${team}"`
  return ['--verify', '--strict', '-R=' + requirement, path]
}

function verify(path, provider) {
  if (process.platform === 'win32') return verifyWindowsExecutable(provider, path)
  const check = spawnSync('/usr/bin/codesign', requirements(path, provider),
    { cwd: '/', env: {}, timeout: work.signatureTimeoutMs, stdio: 'ignore' })
  if (check.status !== 0) throw new Error()
}

const cacheKey = (provider, binaryPath) => binaryPath ? provider + ':' + binaryPath : provider

function verifiedPath(provider, binaryPath) {
  const { path, key } = executable(provider, binaryPath)
  if (cache.get(cacheKey(provider, binaryPath)) !== key) {
    if (process.platform === 'win32' || provider !== 'dsh') verify(path, provider)
    if (executable(provider, binaryPath).key !== key) throw new Error()
    cache.set(cacheKey(provider, binaryPath), key)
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

  async function check(provider, binaryPath, { path, key }) {
    try {
      if (process.platform === 'win32') await verifyWindowsExecutableAsync(provider, path, signal)
      else if (provider !== 'dsh') await promisify(execFile)('/usr/bin/codesign', requirements(path, provider), {
        cwd: '/', env: {}, timeout: work.signatureTimeoutMs, signal, killSignal: 'SIGKILL',
      })
      if (!signal.aborted && executable(provider, binaryPath).key === key) cache.set(cacheKey(provider, binaryPath), key)
    } catch {
      // Don't retry a failed signature on every draft edit or status update.
      failed.set(cacheKey(provider, binaryPath), key)
    }
  }

  function inspect(provider, binaryPath) {
    const id = cacheKey(provider, binaryPath)
    if (signal.aborted) return unavailable()
    let target
    try { target = executable(provider, binaryPath) } catch { return unavailable() }
    if (cache.get(cacheKey(provider, binaryPath)) === target.key) return installed()
    if (failed.get(id) === target.key) return unavailable()
    if (!pending.has(id)) {
      pending.set(id, check(provider, binaryPath, target).finally(() => {
        pending.delete(id)
        if (!signal.aborted) changed?.()
      }))
    }
    return { available: false, checking: true, reason: '正在验证本机 CLI 签名…', model: '' }
  }

  return {
    inspect,
    async ready(provider, path) {
      if (inspect(provider, path).checking) await pending.get(cacheKey(provider, path))
      return inspect(provider, path).available
    },
    onHealthChange(callback) { changed = callback },
    retryHealth() { failed.clear() },
    async close() {
      lifetime.abort()
      await Promise.all(pending.values())
    },
  }
}

function environment(provider, runtime) {
  // Inherit only the CLI baseline. Additional entries come from the selected instance.
  const env = { HOME: homedir() }
  if (process.platform === 'win32') {
    for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramData']) {
      if (process.env[key]) env[key] = process.env[key]
    }
  }
  for (const key of ['USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  if (provider === 'codex' && isAbsolute(process.env.CODEX_HOME || '')) env.CODEX_HOME = process.env.CODEX_HOME
  if (provider === 'codex' && runtime?.homePath) env.CODEX_HOME = runtime.homePath
  if (provider === 'cursor') env.CURSOR_INVOKED_AS = 'cursor-agent'
  const keys = { cursor: ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'], dsh: ['DSH_HOME','DEEPSEEK_API_KEY','DEEPSEEK_BASE_URL'], grok: ['GROK_HOME','XAI_API_KEY'], agy: ['ANTIGRAVITY_DATA_DIR'] }
  for (const key of keys[provider] || []) if (process.env[key]) env[key] = process.env[key]
  return { ...env, ...runtime?.env }
}

export async function providerCommand(provider, runtime, operation, signal) {
  const args = { version: ['--version'], login: ['login'], logout: ['logout'], update: ['update'],
    status: provider === 'agy' ? ['login', '--status'] : ['login', 'status'] }
  if (provider === 'dsh' && operation !== 'version') throw new Error()
  if (provider === 'cursor') args.status = ['status', '--format', 'json']
  if (provider === 'grok' || provider === 'cursor') args.models = ['models']
  if (provider === 'agy' || provider === 'grok') args.usage = ['usage', '--json']
  if (!Object.hasOwn(args, operation)) throw new Error()
  const path = verifiedPath(provider, runtime?.binaryPath)
  const env = environment(provider, runtime)
  if (provider === 'agy' && operation !== 'update') env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  const [binary, argv] = invocation(provider, path, args[operation])
  const result = await promisify(execFile)(binary, argv, { signal, cwd: '/', env, windowsHide: true,
    killSignal: 'SIGKILL', maxBuffer: work.maxFrameBytes, timeout: work.providerSettings.authMs })
  if (operation === 'usage' || operation === 'models' || (provider === 'cursor' && operation === 'status')) return result.stdout
  return result.stdout + '\n' + result.stderr
}

// The ACP model picker normally requires session/new. The native list command
// exposes the same invocation IDs without opening or mutating a conversation.
export async function agyModelOutput(signal, runtime) {
  signal?.throwIfAborted()
  const { stdout } = await promisify(execFile)(verifiedPath('agy', runtime?.binaryPath), ['models'], {
    cwd: '/', env: { ...environment('agy', runtime), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    signal, windowsHide: true, killSignal: 'SIGKILL',
    maxBuffer: work.maxFrameBytes, encoding: 'utf8',
  })
  return stdout
}

// Text generation is separate from a full-access work turn. Pin every
// capability probe and the final invocation to the same signed installation.
export async function codexBranchNameOutput({ cwd, model, prompt, schema, output, signal, runtime, source,
  timeoutMs = work.branchNameTimeoutMs, onStep }) {
  if (!isAbsolute(cwd)) throw new Error()
  signal.throwIfAborted()
  const target = executable('codex', runtime?.binaryPath)
  const path = verifiedPath('codex', runtime?.binaryPath)
  const env = environment('codex', runtime)
  function run(step, args, input = '') {
    signal.throwIfAborted()
    if (path !== target.path || executable('codex', runtime?.binaryPath).key !== target.key) throw new Error()
    const started = performance.now()
    const timeout = input ? timeoutMs : work.branchListTimeoutMs
    return new Promise((resolve, reject) => {
      let stdinFailed = false
      const child = execFile(path, args, { cwd, env, signal, windowsHide: true, killSignal: 'SIGKILL',
        timeout, maxBuffer: work.maxFrameBytes, encoding: 'utf8' }, (error, stdout, stderr) => {
        const outcome = !error ? 'succeeded'
          : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'output-limit'
          : signal.aborted ? (signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled')
          : stdinFailed ? 'stdin-failed' : error.killed ? 'timeout' : 'failed'
        onStep?.({ step, outcome, timeoutMs: timeout, elapsedMs: Math.round(performance.now() - started),
          ...(Number.isInteger(error?.code) && { exitCode: error.code }),
          stderrBytes: Buffer.byteLength(stderr ?? '') })
        if (!error) return resolve(stdout)
        reject(new Error({ timeout: 'Codex 文本生成超时。', cancelled: 'Codex 文本生成已取消。',
          'output-limit': 'Codex 文本生成命令输出超过缓冲区上限。' }[outcome] || 'Codex 文本生成执行失败。'))
      })
      child.stdin.on('error', () => { stdinFailed = true; child.kill('SIGKILL') })
      child.stdin.end(input)
    })
  }

  const overrides = ['features.plugins=false', 'features.apps=false', 'features.connectors=false',
    'features.hooks=false', 'features.codex_hooks=false', 'features.shell_tool=false',
    'features.multi_agent=false', 'features.multi_agent_v2=false', 'web_search="disabled"', 'daybreak=false']
    .flatMap(setting => ['--config', setting])
  const version = /^codex-cli (\d+)\.(\d+)\.\d+$/.exec((await run('version', ['--version'])).trim())
  if (!version || (+version[1] === 0 && +version[2] < 161)) return false
  const help = await run('help', ['exec', '--help'])
  if (!['--ephemeral', '--thread-source', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--config', '--output-schema', '--output-last-message'].every(flag => help.includes(flag))) return false
  const features = await run('features', [...overrides, 'features', 'list'])
  for (const key of ['plugins', 'apps', 'hooks', 'shell_tool']) {
    if (!new RegExp('^' + key + '[ \\t]+.+[ \\t]+false[ \\t]*$', 'm').test(features)) return false
  }
  async function enabledServers(step) {
    const all = JSON.parse(await run(step, [...overrides, 'mcp', 'list', '--json']))
    if (!Array.isArray(all) || all.some(s => typeof s?.enabled !== 'boolean' ||
        typeof s.name !== 'string' || !s.name.trim())) throw new Error()
    return all.filter(s => s.enabled).map(s => s.name)
  }
  // An empty TOML table merges with user config. Quote dotted names and
  // verify the effective config before handing any prompt to the helper.
  const names = await enabledServers('mcp-list')
  if (names.length) {
    const entries = names.map(name => JSON.stringify(name) + '={enabled=false}')
    overrides.push('--config', 'mcp_servers={' + entries.join(',') + '}')
    for (const name of names) if (/^[\w-]+$/.test(name)) overrides.push('--config', 'mcp_servers.' + name + '.enabled=false')
    if ((await enabledServers('mcp-verify')).length) return false
  }
  await run('generate', ['exec', ...overrides, '--ephemeral', '--thread-source', source, '--skip-git-repo-check',
    '--sandbox', 'read-only', '--model', model, '--config', 'model_reasoning_effort="low"',
    '--output-schema', schema, '--output-last-message', output, '-'], prompt)
  return true
}

// Compare only after the installation monitor has verified the current executable.
export function verifiedIdentity(provider, binaryPath) {
  return cache.get(cacheKey(provider, binaryPath))
}

export function launchAgyText(cwd, signal, runtime) {
  return spawnCli('agy', cwd, signal, undefined, runtime, ['acp', '--stdio'])
}

export function launchArguments(provider, runtime) {
  const args = [...drivers[provider].launch.args, ...(runtime?.args ?? [])]
  if (provider !== 'agy' || runtime?.agyPermission !== 'ask') return args
  return args.filter(arg => arg.split('=', 1)[0] !== '--dangerously-skip-permissions')
}

export function launchCli(provider, cwd, signal, tools, runtime) {
  return spawnCli(provider, cwd, signal, tools, runtime, launchArguments(provider, runtime))
}

function spawnCli(provider, cwd, signal, tools, runtime, args) {
  if (!isAbsolute(cwd)) throw new Error()
  const path = verifiedPath(provider, runtime?.binaryPath)
  signal?.throwIfAborted()
  const env = environment(provider, runtime)
  // GitHub task credentials stay in the work host for the native task adapter.
  // They are never inherited by a coding CLI, even through custom runtime env.
  delete env.GITHUB_TOKEN
  delete env.CHONKYFISH_PANEL
  delete env.CHONKYFISH_PANEL_SOCKET
  delete env.CHONKYFISH_ENV
  if (runtime?.subagent) {
    delete env.CHONKYFISH_AGENT
    delete env.CHONKYFISH_AGENT_SOCKET
  }
  for (const key of ['CHONKYFISH_VISUAL', 'CHONKYFISH_VISUAL_DIR', 'CHONKYFISH_BROWSER', 'CHONKYFISH_BROWSER_SOCKET',
    'CHONKYFISH_WORK_THREAD', 'CHONKYFISH_WAIT', 'CHONKYFISH_WAIT_SOCKET', 'CHONKYFISH_ISSUE', 'CHONKYFISH_ISSUE_SOCKET',
    'CHONKYFISH_PANEL', 'CHONKYFISH_PANEL_SOCKET',
    'CHONKYFISH_AGENT', 'CHONKYFISH_AGENT_SOCKET', 'CHONKYFISH_TASK', 'CHONKYFISH_TASK_SOCKET', 'CHONKYFISH_ENV']) {
    if (tools?.[key]) env[key] = tools[key]
  }
  if (process.platform === 'win32' && tools) env.CHONKYFISH_NODE = process.execPath
  const [binary, argv] = invocation(provider, path, provider === 'dsh' ? drivers.dsh.launch.args : args)
  const child = spawn(binary, argv, { cwd, env, stdio: 'pipe', ...(process.platform === 'win32' && { windowsHide: true }) })
  const exited = new Promise(resolve => {
    child.once('error', () => { if (!child.pid) resolve() })
    child.once('exit', resolve)
  })
  // Wait for the child to exit before retiring this session.
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), work.terminateMs)
    try { await exited } finally { clearTimeout(timer) }
  }
  return { child, close }
}
