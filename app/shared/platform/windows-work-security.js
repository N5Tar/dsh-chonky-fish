import { execFileSync, execFile } from 'node:child_process'
import { lstatSync, realpathSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, normalize, join, relative } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { DESKTOP } from '../../../core/contracts/spec.js'

// Never interpolate paths or user settings into PowerShell. Directory creation uses
// a protected, inheritable DACL at creation time, never chmod on an existing tree.
const check = String.raw`
$ErrorActionPreference = 'Stop'
$request = ConvertFrom-Json -InputObject $env:CHONKYFISH_FS_REQUEST
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$trusted = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')
$kind = [System.Security.Principal.SecurityIdentifier]
foreach ($path in $request.paths) {
  $folder = $request.create -or [IO.Directory]::Exists($path)
  if ($request.create -and ![IO.Directory]::Exists($path)) {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($sid)
    foreach ($id in $trusted) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.SecurityIdentifier]::new($id), 'FullControl',
        'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    }
    [void][IO.Directory]::CreateDirectory($path, $acl)
  }
  $item = [IO.File]::GetAttributes($path)
  if ($item -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  if ($folder) { $acl = [IO.Directory]::GetAccessControl($path) }
  else { $acl = [IO.File]::GetAccessControl($path) }
  if ($trusted -notcontains $acl.GetOwner($kind).Value) { exit 1 }
  $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($null -eq $descriptor.DiscretionaryAcl) { exit 1 }
  $own = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $kind)) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    if ($trusted -notcontains $rule.IdentityReference.Value) { exit 1 }
    if ($rule.IdentityReference.Value -eq $sid.Value) { $own = $true }
  }
  if (!$own) { exit 1 }
}
if ($request.publisher) {
  $signature = Get-AuthenticodeSignature -LiteralPath $request.paths[0]
  if ($signature.Status -ne 'Valid' -or
      $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -cnotin @($request.publisher)) { exit 1 }
}
[Console]::Write('OK')
`

function command(request) {
  const { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, ProgramFiles } = process.env
  if (process.platform !== 'win32' || !/^[A-Za-z]:[\\/]/.test(SystemRoot)) throw new Error()
  const system = join(SystemRoot, 'System32')
  const ps = join(system, 'WindowsPowerShell', 'v1.0')
  return [join(ps, 'powershell.exe'), ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', check], {
    cwd: system, windowsHide: true, encoding: 'utf8', timeout: DESKTOP.work.signatureTimeoutMs,
    env: { SystemRoot, TEMP, TMP, USERPROFILE, LOCALAPPDATA, ProgramFiles, PATH: system,
      PSModulePath: join(ps, 'Modules'), CHONKYFISH_FS_REQUEST: JSON.stringify(request) },
  }]
}

function authorize(request) {
  try {
    const [exe, args, options] = command(request)
    if (execFileSync(exe, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }) === 'OK') return
  } catch { /* Never expose an account name, filesystem path or shell diagnostic. */ }
  throw new Error('Windows 私有目录或文件权限无法确认。')
}

function fileIdentity(stat) {
  const file = typeof stat.isFile === 'function' ? stat.isFile() : stat.file
  const directory = typeof stat.isDirectory === 'function' ? stat.isDirectory() : stat.directory
  return { dev: stat.dev, ino: stat.ino, file, directory, nlink: stat.nlink,
    size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs }
}

export function sameWindowsPrivateIdentity(expected, actual) {
  return !!expected && !!actual && expected.dev === actual.dev && expected.ino === actual.ino &&
    expected.file === actual.file && expected.directory === actual.directory && expected.nlink === actual.nlink
}

export function sameWindowsPrivateSnapshot(expected, actual) {
  const before = fileIdentity(expected), after = fileIdentity(actual)
  return sameWindowsPrivateIdentity(before, after) && before.size === after.size &&
    before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
}

function privatePathIdentity(path) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) throw new Error()
  return fileIdentity(stat)
}

function local(path, create) {
  if (typeof path !== 'string' || !/^[A-Za-z]:[\\/]/.test(path) || path.slice(2).includes(':') ||
      path.split(/[\\/]/).some(part => /[. ]$/.test(part)) || dirname(path) === path) throw new Error()
  for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) {
    const stat = lstatSync(dir, { throwIfNoEntry: !create })
    if (stat?.isSymbolicLink()) throw new Error()
  }
}

function sameApprovedEntry(expected, actual) {
  return expected.directory ? sameWindowsPrivateIdentity(expected, actual) : sameWindowsPrivateSnapshot(expected, actual)
}

export function requireWindowsPrivateDirectory(path, { create = false } = {}) {
  local(path, create)
  const prior = lstatSync(path, { throwIfNoEntry: false }) ? privatePathIdentity(path) : null
  authorize({ paths: [path], create })
  const after = privatePathIdentity(path)
  if (!after.directory || (prior && !sameWindowsPrivateIdentity(prior, after))) throw new Error()
  return path
}

export function requireWindowsPrivatePaths(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.some(path => typeof path !== 'string')) throw new Error()
  for (const path of paths) local(path)
  const before = new Map(paths.map(path => [path, privatePathIdentity(path)]))
  authorize({ paths })
  const verified = new Map()
  for (const path of paths) {
    const after = privatePathIdentity(path)
    if (!sameApprovedEntry(before.get(path), after)) throw new Error()
    verified.set(path, after)
  }
  return verified
}

// Also compare an already-open handle to the named file. O_NOFOLLOW is not
// available on Windows and a path controlled by a reparse point is unsafe.
export function requireWindowsPrivateFile(path, opened, approved) {
  const expected = approved?.get?.(path) ?? requireWindowsPrivatePaths([path]).get(path)
  const named = privatePathIdentity(path)
  if (!expected?.file || expected.directory || expected.nlink !== 1 ||
      !sameWindowsPrivateSnapshot(expected, named) ||
      (opened && !sameWindowsPrivateSnapshot(expected, fileIdentity(opened)))) throw new Error()
  return expected
}

export function windowsCodex(provider, configured) {
  const base = process.env.LOCALAPPDATA
  if (provider !== 'codex' || !base) throw new Error()
  const launcher = join(base, ...DESKTOP.windows.codexBinary)
  if (configured && normalize(configured).toLowerCase() !== launcher.toLowerCase()) throw new Error()
  // The standalone installer publishes "bin" via a junction to its current
  // version. Pin the real versioned binary and reject arbitrary redirections.
  const path = realpathSync.native(launcher)
  if (path.toLowerCase() !== launcher.toLowerCase()) {
    const root = join(homedir(), ...DESKTOP.windows.codexReleases)
    const [version, ...tail] = relative(root, path).split('\\')
    if (!/^\d+\.\d+\.\d+-x86_64-pc-windows-msvc$/i.test(version) ||
        tail.join('\\').toLowerCase() !== join(...DESKTOP.windows.codexBinary.slice(-2))) throw new Error()
  }
  local(path)
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error()
  return { path, key: [path, stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':') }
}

function signed(path) {
  const publisher = DESKTOP.windows.codexPublisher
  if (!publisher) throw new Error()
  return { paths: [path, dirname(path)], publisher }
}
const { workTools } = DESKTOP.windows
const { files } = DESKTOP

// Only global package roots may supply unsigned JS. The manifest, runtime,
// entry point and directories are part of the cached identity.
function installationFiles(provider, path) {
  const folder = dirname(path)
  if (provider === 'dsh') return [path, folder, dirname(folder), join(dirname(folder), 'package.json')]
  if (provider === 'cursor' && path.toLowerCase().endsWith('\\' + workTools.cursorRuntime))
    return [path, folder, join(folder, files.cursorEntry), join(folder, files.cursorManifest)]
  return [path, folder]
}

export function windowsExecutable(provider, configured) {
  if (provider === 'codex') return windowsCodex(provider, configured)
  const { LOCALAPPDATA: localApp, APPDATA: roaming } = process.env
  if (!localApp || !roaming || !['dsh','cursor','agy','grok'].includes(provider)) throw new Error()
  const paths = []
  if (provider === 'dsh') {
    for (const [index, dir] of workTools.dsh.entries())
      paths.push(join(index ? localApp : roaming, dir, files.dshPackage, files.dshEntry))
  } else if (configured) paths.push(normalize(configured))
  else if (provider === 'cursor') {
    const versions = join(localApp, workTools.cursor)
    const entries = readdirSync(versions, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^[0-9][\w.-]*$/.test(e.name))
      .sort((a,b) => b.name.localeCompare(a.name, 'en', { numeric:true }))
    for (const version of entries) paths.push(join(versions, version.name, workTools.cursorRuntime))
  } else paths.push(join(provider === 'grok' ? homedir() : localApp, workTools[provider]))
  for (const path of paths) {
    try {
      if (configured && path.toLowerCase() !== normalize(configured).toLowerCase()) continue
      if (provider !== 'dsh' && !/\.exe$/i.test(path)) continue
      if (provider === 'cursor' && path.toLowerCase().endsWith('\\' + workTools.cursorRuntime) &&
          dirname(dirname(path)).toLowerCase() !== join(localApp,workTools.cursor).toLowerCase()) continue
      const key = [path]
      for (const file of installationFiles(provider, path)) {
        local(file)
        const stat = lstatSync(file, { bigint:true })
        if ((file === dirname(path) || (provider === 'dsh' && file === dirname(dirname(path))))
              ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) throw new Error()
        key.push(stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size)
      }
      if (provider === 'dsh' || (provider === 'cursor' && path.toLowerCase().endsWith('\\' + workTools.cursorRuntime))) {
        const manifest = installationFiles(provider, path).at(-1)
        if (lstatSync(manifest).size > DESKTOP.work.maxRequestBytes) continue
        const meta = JSON.parse(readFileSync(manifest, 'utf8'))
        if (provider === 'dsh' ? meta.name !== files.dshPackage || meta.bin?.dsh !== files.dshEntry :
          meta.name !== '@anysphere/agent-cli-runtime') continue
      }
      return { path, key:key.join(':') }
    } catch { /* Try the next known installation. */ }
  }
  throw new Error()
}

function installationRequest(provider, path) {
  if (provider === 'codex') return signed(path)
  const publisher = workTools.publishers[provider]
  if (!Array.isArray(publisher) && provider !== 'dsh') throw new Error()
  return { paths:installationFiles(provider, path), publisher }
}
export function verifyWindowsExecutable(provider, path) { authorize(installationRequest(provider, path)) }
export async function verifyWindowsExecutableAsync(provider, path, signal) {
  const [exe, args, options] = command(installationRequest(provider, path))
  const { stdout } = await promisify(execFile)(exe, args, { ...options, signal })
  if (stdout !== 'OK') throw new Error()
}
