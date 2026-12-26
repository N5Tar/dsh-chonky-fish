import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nsisCompiler } from '../build.mjs'

const root = mkdtempSync(join(tmpdir(), 'fish-install-'))
try {
  const source = readFileSync(new URL('../setup.nsi', import.meta.url), 'utf8')
    .replace('!include "wait-files.nsh"', () => readFileSync(new URL('../wait-files.nsh', import.meta.url), 'utf8'))
  const checks = source.slice(source.indexOf('Function CheckInstallDirectory'), source.indexOf('Function RefreshLockStatus'))
    .replace('ReadRegStr $PreviousDir HKCU "${UNKEY}" "InstallLocation"', 'StrCpy $PreviousDir "$EXEDIR\\old"')
    .replace('/SD IDCANCEL IDOK accepted', '/SD IDOK IDOK accepted')
  const probe = `Unicode true
RequestExecutionLevel user
SilentInstall silent
!include "LogicLib.nsh"
!include "FileFunc.nsh"
Var Owners
Var PreviousDir
OutFile "probe.exe"
Section
  IfFileExists "$EXEDIR\\lock" 0 check
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\\ChonkyFish.exe", i 0x80000000, i 1, p 0, i 3, i 0, p 0) p.r9'
  check:
  Call CheckInstallDirectory
  Call CheckUpdateFiles
  StrCmp $3 0 done
  Call IdentifyOwners
  FileOpen $0 "$EXEDIR\\owners.txt" w
  FileWrite $0 "$Owners"
  FileClose $0
  Abort
  done:
SectionEnd
${checks}`
  writeFileSync(join(root, 'probe.nsi'), probe)
  const options = { cwd: root, timeout: 10000, windowsHide: true }
  execFileSync(nsisCompiler(), ['/V2', '/INPUTCHARSET', 'UTF8', 'probe.nsi'], options)
  function verify(name, allowed) {
    const result = spawnSync(join(root, 'probe.exe'), ['/D=' + join(root, name)], { ...options, windowsVerbatimArguments: true })
    if (result.error) throw result.error
    assert.equal(result.status, allowed ? 0 : 2, name)
    console.log('PASS', name, allowed)
  }
  verify('old', true)
  const exe = join(root, 'old', 'ChonkyFish.exe')
  writeFileSync(exe, 'fixture')
  writeFileSync(join(root, 'lock'), '')
  verify('old', false)
  rmSync(join(root, 'lock'))
  verify('old', true)
  verify('新目录 test', true)
  assert.deepEqual(readdirSync(join(root, '新目录 test')), [])
  writeFileSync(join(root, '新目录 test', 'user.txt'), 'keep')
  verify('新目录 test', false)
  assert.equal(readFileSync(exe, 'utf8'), 'fixture')
  const node = join(root, 'old', 'node.exe')
  copyFileSync(process.execPath, node)
  const child = spawn(node, ['-e', 'console.log("ready"); setTimeout(() => {}, 15000)'], { windowsHide: true })
  try {
    await once(child.stdout, 'data')
    verify('old', false)
    const owners = readFileSync(join(root, 'owners.txt'), 'latin1')
    assert.ok(owners.includes('PID ' + child.pid), JSON.stringify(owners))
    console.log('PASS identified running node.exe PID', child.pid, owners.trim())
  } finally {
    const exit = once(child, 'exit')
    child.kill()
    await exit
  }
  verify('old', true)
  if (process.argv.includes('--wait-page')) {
    const page = `Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "nsDialogs.nsh"
Var Owners
Var LockLabel
Var LastBlocked
Var RefreshCount
Var PreviousDir
OutFile "wait.exe"
AutoCloseWindow true
Page custom WaitForUpdate
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Function .onInit
  StrCpy $PreviousDir "$EXEDIR\\\\old"
  StrCpy $INSTDIR $PreviousDir
FunctionEnd
Section
  Call CheckUpdateFiles
  StrCmp $3 0 +2
  Abort
  FileOpen $0 "$EXEDIR\\\\continued" w
  FileClose $0
SectionEnd
${source.slice(source.indexOf('Function CheckUpdateFile'), source.indexOf('Section "'))}`
    writeFileSync(join(root, 'wait.nsi'), page)
    execFileSync(nsisCompiler(), ['/V2', '/INPUTCHARSET', 'UTF8', 'wait.nsi'], options)
    const holder = spawn(node, ['-e', 'console.log("ready"); setTimeout(() => {}, 2200)'], { windowsHide: true })
    await once(holder.stdout, 'data')
    const start = Date.now()
    execFileSync(join(root, 'wait.exe'), [], options)
    assert.ok(Date.now() - start >= 1800)
    assert.ok(readdirSync(root).includes('continued'))
    console.log('PASS wait page continued automatically')
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
