import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { requireWindowsPrivateDirectory, windowsExecutable, verifyWindowsExecutableAsync } from '../../../shared/platform/windows-work-security.js'
import { installation, providerCommand } from '../../../desktop/work/cli.js'

const { files, windows: { workTools } } = DESKTOP
test('Windows global DSH entry, version invocation and replacement checks use a private fixture', async t => {
  const temp = mkdtempSync(join(tmpdir(),'fish-drivers-'))
  const old = { APPDATA:process.env.APPDATA, LOCALAPPDATA:process.env.LOCALAPPDATA }
  t.after(async () => {
    Object.assign(process.env,old)
    await rm(temp,{ recursive:true,force:true,maxRetries:5 })
  })
  const root = requireWindowsPrivateDirectory(join(temp,'本机'),{create:true})
  process.env.APPDATA = process.env.LOCALAPPDATA = root
  const pkg = join(root,workTools.dsh[0],files.dshPackage)
  const entry = join(pkg,files.dshEntry)
  mkdirSync(dirname(entry),{recursive:true})
  writeFileSync(entry,"if (process.argv[2] === '--version') console.log('fixture 1.2.3')")
  const manifest = join(pkg,'package.json')
  const metadata = {name:files.dshPackage,bin:{dsh:files.dshEntry}}
  writeFileSync(manifest,JSON.stringify(metadata))
  assert.equal(windowsExecutable('dsh').path,entry)
  assert.match(await providerCommand('dsh',{},'version'),/fixture 1\.2\.3/)
  assert.throws(()=>windowsExecutable('dsh',join(temp, files.dshEntry)))
  writeFileSync(manifest,JSON.stringify({...metadata,name:'wrong-package'}))
  assert.equal(installation('dsh').available,false)
  writeFileSync(manifest,JSON.stringify(metadata))
  renameSync(pkg,pkg+'-old')
  symlinkSync(pkg+'-old',pkg,'junction')
  assert.equal(installation('dsh').available,false)
  for (const driver of ['agy','grok','cursor']) {
    const exe = join(root,driver+'.exe')
    writeFileSync(exe,'unsigned fixture')
    const {path}=windowsExecutable(driver,exe)
    await assert.rejects(verifyWindowsExecutableAsync(driver,path))
  }
  assert.throws(()=>windowsExecutable('cursor',join(root,'agent.cmd')))
  assert.throws(()=>windowsExecutable('codex',entry))
})
