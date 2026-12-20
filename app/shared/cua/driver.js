/**
 * 本机 cua-driver 可执行文件探测、doctor 健康检查解析与权限引导调用。
 * 严格使用 execFile 参数数组，禁止任何 shell 拼接。
 */
import { accessSync, constants, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

function isExecutableFile(filePath) {
  if (!filePath || typeof filePath !== 'string' || !isAbsolute(filePath)) return false
  try {
    if (process.platform === 'win32' && !/^[a-z]:[\\/][^:]+\.exe$/i.test(filePath)) return false
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveCuaBinary(config, { env = process.env, home = homedir(), checkExecutable = isExecutableFile } = {}) {
  const configured = typeof config?.binaryPath === 'string' ? config.binaryPath.trim() : ''
  if (configured) {
    if (checkExecutable(configured)) {
      return { found: true, path: configured, source: 'config' }
    }
    return { found: false, path: configured, source: 'config_invalid' }
  }

  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    const path = join(env.LOCALAPPDATA, DESKTOP.windows.workTools.cua)
    if (checkExecutable(path)) return { found: true, path, source: 'fallback' }
  }
  const binaryName = DESKTOP.cua.binaryName + (process.platform === 'win32' ? '.exe' : '')
  const pathEnv = typeof env?.PATH === 'string' ? env.PATH : ''
  const seen = new Set()
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, binaryName)
    if (seen.has(candidate)) continue
    seen.add(candidate)
    if (checkExecutable(candidate)) {
      return { found: true, path: candidate, source: 'path' }
    }
  }

  for (const entry of DESKTOP.cua.fallbackPaths) {
    const candidate = isAbsolute(entry) ? entry : join(home, entry)
    if (seen.has(candidate)) continue
    seen.add(candidate)
    if (checkExecutable(candidate)) {
      return { found: true, path: candidate, source: 'fallback' }
    }
  }

  return { found: false, path: '', source: 'none' }
}

function classifyGrantState(line) {
  const lower = line.toLowerCase()
  if (/(granted|enabled|authorized|allowed|ok|pass|ready|yes|✓|✔|✅)/i.test(lower) &&
      !/(not\s+granted|denied|missing|disabled|not\s+authorized|failed|false|no\b|✗|✘|❌)/i.test(lower)) {
    return 'granted'
  }
  if (/(not\s+granted|denied|missing|disabled|not\s+authorized|failed|false|required|✗|✘|❌)/i.test(lower)) {
    return 'denied'
  }
  return 'unknown'
}

export function parseDoctorOutput(output, exitCode = 0) {
  const raw = String(output || '').trim()
  let version = ''
  let daemon = 'unknown'
  let accessibility = 'unknown'
  let screenRecording = 'unknown'

  // Support structured JSON output if future cua-driver doctor emits JSON
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed.version === 'string') version = parsed.version.trim()
      if (typeof parsed.daemon === 'boolean') daemon = parsed.daemon ? 'ready' : 'missing'
      else if (typeof parsed.daemon === 'string') daemon = classifyGrantState(parsed.daemon) === 'granted' ? 'ready' : 'missing'
      if (typeof parsed.accessibility === 'boolean') accessibility = parsed.accessibility ? 'granted' : 'denied'
      else if (typeof parsed.accessibility === 'string') accessibility = classifyGrantState(parsed.accessibility)
      if (typeof parsed.screen_recording === 'boolean') screenRecording = parsed.screen_recording ? 'granted' : 'denied'
      else if (typeof parsed.screenRecording === 'boolean') screenRecording = parsed.screenRecording ? 'granted' : 'denied'
      else if (typeof parsed.screen_recording === 'string') screenRecording = classifyGrantState(parsed.screen_recording)
      else if (typeof parsed.screenRecording === 'string') screenRecording = classifyGrantState(parsed.screenRecording)
      return { version, daemon, accessibility, screenRecording }
    } catch { /* fallback to line parsing */ }
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (!version) {
      const verMatch = trimmed.match(/(?:cua-driver|version)\s*[:v ]*\s*([0-9]+\.[0-9]+\.[0-9A-Za-z._-]*)/i)
      if (verMatch) version = verMatch[1]
    }
    if (/(daemon|cuadriver\.app|app\s+bundle|helper|driver\s+app)/i.test(trimmed)) {
      const state = classifyGrantState(trimmed)
      if (state === 'granted') daemon = 'ready'
      else if (state === 'denied') daemon = 'missing'
    }
    if (/(accessibility|辅助功能|ax\s*trust)/i.test(trimmed)) {
      const state = classifyGrantState(trimmed)
      if (state !== 'unknown') accessibility = state
    }
    if (/(screen\s*recording|录屏|屏幕录制)/i.test(trimmed)) {
      const state = classifyGrantState(trimmed)
      if (state !== 'unknown') screenRecording = state
    }
  }

  if (exitCode === 0 && daemon === 'unknown' && accessibility === 'granted') {
    daemon = 'ready'
  }
  return { version, daemon, accessibility, screenRecording }
}

function execBinary(binaryPath, args, { timeoutMs, signal, execFileImpl = execFile }) {
  return new Promise(resolve => {
    execFileImpl(binaryPath, args, {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      signal,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
      if (!error) {
        resolve({ ok: true, code: 0, output: combined, error: '' })
        return
      }
      const code = typeof error.code === 'number' ? error.code : 1
      const message = error.killed ? '命令执行超时' : (error.message || '执行失败')
      resolve({ ok: false, code, output: combined, error: message })
    })
  })
}

export async function runCuaDoctor(config, { env = process.env, home = homedir(), signal, execFileImpl = execFile, checkExecutable = isExecutableFile } = {}) {
  const checkedAt = Date.now()
  const resolved = resolveCuaBinary(config, { env, home, checkExecutable })
  if (!resolved.found) {
    return {
      installed: false,
      binaryPath: resolved.path,
      source: resolved.source,
      version: '',
      daemon: 'missing',
      accessibility: 'unknown',
      screenRecording: 'unknown',
      ok: false,
      raw: '',
      error: resolved.source === 'config_invalid'
        ? '配置的 cua-driver 路径不存在或不可执行'
        : '本机未检测到 cua-driver',
      checkedAt,
    }
  }

  const timeoutMs = DESKTOP.cua.doctorTimeoutMs
  const doctor = await execBinary(resolved.path, ['doctor'], { timeoutMs, signal, execFileImpl })
  const parsed = parseDoctorOutput(doctor.output, doctor.code)

  if (!parsed.version) {
    const ver = await execBinary(resolved.path, ['--version'], { timeoutMs: Math.min(3000, timeoutMs), signal, execFileImpl })
    if (ver.ok && ver.output) {
      const m = ver.output.match(/([0-9]+\.[0-9]+\.[0-9A-Za-z._-]*)/)
      parsed.version = m ? m[1] : ver.output.split(/\r?\n/)[0].slice(0, 64)
    }
  }

  const ready = doctor.ok && parsed.daemon !== 'missing' && parsed.accessibility !== 'denied'
  return {
    installed: true,
    binaryPath: resolved.path,
    source: resolved.source,
    version: parsed.version,
    daemon: parsed.daemon,
    accessibility: parsed.accessibility,
    screenRecording: parsed.screenRecording,
    ok: ready,
    raw: doctor.output.slice(0, 4000),
    error: doctor.ok ? '' : doctor.error,
    checkedAt,
  }
}

export async function runCuaPermissionsGrant(config, { env = process.env, home = homedir(), signal, execFileImpl = execFile, checkExecutable = isExecutableFile } = {}) {
  const resolved = resolveCuaBinary(config, { env, home, checkExecutable })
  if (!resolved.found) {
    return { ok: false, output: '', error: '请先安装 cua-driver 后再进行权限授权' }
  }
  const result = await execBinary(resolved.path, ['permissions', 'grant'], {
    timeoutMs: DESKTOP.cua.grantTimeoutMs,
    signal,
    execFileImpl,
  })
  return {
    ok: result.ok,
    output: result.output.slice(0, 4000),
    error: result.ok ? '' : (result.output || result.error || '触发权限授权失败'),
  }
}
