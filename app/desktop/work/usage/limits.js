import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { readFileSync, openSync, fstatSync, constants, closeSync } from 'node:fs'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { launchCli, providerCommand } from '../cli.js'
import { Connection } from '../protocol/rpc.js'
import { initializeCodex } from '../protocol/codex.js'
import { readCursorQuota } from './cursor.js'
import { agyLimits, grokLimits, codexLimits, prepaid } from './algorithms/limits.js'

const { files, work: { usage } } = DESKTOP
const value = (runtime, key) => runtime.env?.[key] ?? process.env[key]
export function home(runtime, key, fallback) {
  const dir = value(runtime, key)
  return isAbsolute(dir || '') ? dir : join(homedir(), fallback)
}
function privateFile(path, strict = true) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > usage.maxLineBytes || stat.mode & 0o022 ||
        (strict ? stat.uid !== process.getuid() || stat.mode & 0o077 : ![0,process.getuid()].includes(stat.uid))) throw new Error()
    return readFileSync(fd, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  } finally { if (fd !== undefined) closeSync(fd) }
}

// Resolve only the official, named credential. Never use a project .env,
// arbitrary endpoint or redirect, and never send the credential to WebKit.
function deepseekKey(runtime) {
  const endpoint = value(runtime, 'DEEPSEEK_BASE_URL')
  if (endpoint && new URL(endpoint).origin !== new URL(usage.deepseekBalance).origin) return
  const text = privateFile(join(home(runtime,'DSH_HOME',files.dshHome), files.dshCredentials))
  let refs = false
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (/^\S/.test(line)) refs = /^refs:\s*(#.*)?$/.test(line)
    if (refs || !/^\s/.test(line)) {
      const match = line.match(/^\s*DEEPSEEK_API_KEY:\s*['"]?([\w.-]+)['"]?\s*(?:#.*)?$/)
      if (match) return match[1]
    }
  }
  return value(runtime, 'DEEPSEEK_API_KEY')
}
export function hasDeepseekKey(runtime) { return !!deepseekKey(runtime) }

async function query(url, token, signal) {
  const response = await fetch(url, { signal, redirect: 'error', headers: { Authorization: 'Bearer ' + token } })
  if (!response.ok) throw new Error()
  return response.json()
}
async function grok(runtime, signal) {
  // Prefer the CLI's own resolver. Older builds only expose /usage through
  // a running leader. Use T3's official-account fallback in that case.
  try {
    const windows = grokLimits(JSON.parse(await providerCommand('grok', runtime, 'usage', signal)))
    if (windows.length) return { windows }
  } catch { signal.throwIfAborted() }
  if (value(runtime, 'XAI_API_KEY') || [...Object.keys(process.env), ...Object.keys(runtime.env || {})].some(
    k => /^GROK_(OIDC|OAUTH2|AUTH_PROVIDER|LOCAL_AUTH|CLI_CHAT_PROXY|MODELS_BASE|CONFIG)/.test(k) && value(runtime,k))) {
    return { notice: '当前 Grok 登录方式不提供订阅额度。' }
  }
  const dir = home(runtime,'GROK_HOME',files.grokHome)
  const paths = [join(dir, files.grokConfig), ...files.grokPolicy.flatMap(name => [join(dir,name), join(files.grokSystem,name)])]
  const custom = /^\s*(?:\[\[?\s*)?["']?(?:auth|grok_com_config|endpoints)["']?\s*[.\]=]/m
  if (paths.some(path => custom.test(privateFile(path,false)))) {
    return { notice: '自定义服务请通过 Grok CLI 查询。' }
  }
  const auth = JSON.parse(value(runtime,'GROK_AUTH') || privateFile(join(dir, files.grokAuth)) || '{}')
  const account = auth['https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828'] ?? auth['https://accounts.x.ai/sign-in']
  if (!account?.key || account.auth_mode === 'api_key') return { notice: '未检测到 Grok 订阅登录，请在终端运行 ~/.grok/bin/grok login。' }
  return { windows: grokLimits(await query(usage.grokBilling, account.key, signal)) }
}
export async function readLimits(driver, runtime, signal) {
  if (driver === 'cursor') return readCursorQuota(runtime, signal)
  if (driver === 'dsh') {
    const key = deepseekKey(runtime)
    if (!key) return { notice: '未找到 DeepSeek 官方凭证，请检查 DSH 的 DEEPSEEK_API_KEY。' }
    return prepaid(await query(usage.deepseekBalance, key, signal))
  }
  if (driver === 'agy') return { windows: agyLimits(JSON.parse(await providerCommand(driver,runtime,'usage',signal))) }
  if (driver === 'grok') return grok(runtime, signal)
  const cli = launchCli('codex', '/', signal, undefined, { ...runtime, args: [] })
  try {
    const result = await new Connection({ provider: 'codex', child: cli.child, signal }).run(async rpc => {
      await initializeCodex(rpc)
      const data = await rpc.setup('account/rateLimits/read', {})
      return { windows: codexLimits(data) }
    })
    if (!result.windows) throw new Error()
    return { windows: result.windows }
  } finally { await cli.close() }
}
