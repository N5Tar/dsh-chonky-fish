import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { totalBytes } from '../jev/installer.js'
import { quickDecisions } from '../jev/manager.js'

const config = DESKTOP.windows.jevModel
const command = (manager, action) => manager.handle({ requestId:'settings-1', action })
function blocked(signal) {
  signal.throwIfAborted()
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once:true }))
}

// Real temporary preference files, no network requests or subprocesses.
// The fake install and worker settle in microtasks unless blocked until abort.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'fish-quick-decision-'))
  const model = join(home, config.directory)
  const file = join(home, config.preference)
  const managers = []
  const f = {
    allowed:true, calls:[], backends:[], file, model,
    preference:() => existsSync(file) && JSON.parse(readFileSync(file,'utf8')).enabled,
    start() {
      const manager = quickDecisions(home, () => f.allowed, {
        async probe() { return f.gpu },
        async install(dir, {signal,progress}) {
          assert.equal(dir, model)
          f.calls.push('install')
          f.download = signal
          progress({phase:'downloading', received:42, total:totalBytes})
          if (f.blockDownload) await blocked(signal)
          if (f.failDownload) throw Error('network error: https://host.invalid/?secret=TOKEN')
          progress({phase:'verifying', received:totalBytes, total:totalBytes})
          mkdirSync(dir, {recursive:true})
        },
        async verify(dir, signal) {
          assert.equal(dir, model)
          f.calls.push('verify')
          signal.throwIfAborted()
          return existsSync(dir)
        },
        async launch(dir, signal, lost, backend) {
          assert.equal(dir, model)
          f.calls.push('launch')
          f.backends.push(backend)
          if (backend==='gpu' && f.gpuError) throw Error('driver failed')
          f.lifetime = signal
          if (f.blockLaunch) await blocked(signal)
          if (f.failLaunch) throw Error('cpu process failed')
          let live = true
          f.crash = () => { live = false; lost() }
          return {
            backend,
            get alive() { return live && !signal.aborted },
            async close() { live = false; f.calls.push('close') },
          }
        },
      })
      managers.push(manager)
      return manager
    },
  }
  t.after(async () => {
    for (const m of managers) await m.close()
    rmSync(home, {recursive:true, force:true})
  })
  return f
}

const configure = (manager,mode,idleMinutes) =>
  manager.handle({requestId:'prefs',action:'configure',mode,idleMinutes})

function warm(t, saved, gpu='Discrete GPU') {
  const f=fixture(t)
  mkdirSync(f.model)
  f.gpu=gpu
  writeFileSync(f.file,JSON.stringify({enabled:true,...saved}))
  return {f, m:f.start()}
}

test('old enabled preference preloads GPU, reuses the context and defers a device change until release',async t=>{
  const {f,m}=warm(t)
  await settle()
  assert.equal(m.status().backend,'gpu')
  assert.equal(m.status().mode,'auto')
  assert.equal(m.status().idleMinutes,10)
  const a=await m.acquire()
  a.release()
  const b=await m.acquire()
  assert.equal(b.worker,a.worker)
  assert.equal((await configure(m,'cpu',5)).quickDecision.switching,true)
  assert.equal(b.signal.aborted,false)
  b.release()
  const c=await m.acquire()
  assert.equal(c.worker.backend,'cpu')
  c.release()
  await m.close()
  const restarted=f.start()
  await settle()
  assert.equal(restarted.status().idleMinutes,5)
  assert.equal(restarted.status().backend,'cpu')
  await configure(restarted,'gpu',5)
  await settle()
  await configure(restarted,'auto',5)
  assert.deepEqual(f.backends,['gpu','cpu','cpu','gpu'])
})

test('idle eviction starts on release, survives status polling and shares one concurrent wake',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']})
  const {f,m}=warm(t,{idleMinutes:1})
  const a=await m.acquire()
  t.mock.timers.tick(120000)
  assert.ok(a.worker.alive)
  a.release()
  t.mock.timers.tick(59999)
  assert.equal((await command(m,'status')).quickDecision.running,true)
  t.mock.timers.tick(1)
  assert.equal(m.status().phase,'sleeping')
  assert.ok(m.requested && m.status().enabled && !m.status().running)
  const leases=(await Promise.all([m.acquire(),m.acquire()])).filter(Boolean)
  assert.equal(leases.length,1)
  assert.notEqual(leases[0].worker,a.worker)
  leases[0].release()
  await configure(m,'auto',0)
  t.mock.timers.tick(86400000)
  assert.equal(m.status().running,true)
  assert.deepEqual(f.backends,['gpu','gpu'])
  await configure(m,'auto',1)
  t.mock.timers.tick(1)
  assert.equal(m.status().running,false)
  await command(m,'disable')
  assert.equal(await m.acquire(),undefined)
})

test('GPU initialization failure falls back locally, CPU-only machines skip the GPU',async t=>{
  const {f,m}=warm(t)
  f.gpuError=true
  await settle()
  assert.deepEqual(f.backends,['gpu','cpu'])
  assert.equal(m.status().fallback,true)
  assert.equal(m.status().backend,'cpu')
  const plain=warm(t,{},null)
  await settle()
  assert.deepEqual(plain.f.backends,['cpu'])
  assert.equal(plain.m.status().fallback,false)
  for (const [mode,minutes] of [['gpu',1],['cpu',-1],['cuda',5],['auto','1']]) {
    assert.equal((await configure(plain.m,mode,minutes)).ok,false)
  }
  assert.equal(plain.m.status().mode,'auto')
})

test('install starts a single warm worker without turning on browser decisions', async t => {
  const f = fixture(t), m = f.start()
  assert.equal(m.status().phase, 'absent')
  assert.equal(m.requested, false)
  assert.equal(await m.acquire(), undefined)
  await Promise.all([command(m,'install'), command(m,'install')])
  await settle()
  const {quickDecision:s} = await command(m,'status')
  assert.deepEqual(f.calls, ['install','launch'])
  assert.equal(s.installed && s.running, true)
  assert.equal(s.cancellable, false)
  assert.equal(s.received, totalBytes)
  assert.equal(s.enabled, false)
  assert.equal(f.preference(), false)
  assert.equal(await m.acquire(), undefined)
  await command(m,'enable')
  assert.equal(m.status().enabled, true)
  assert.equal(f.preference(), true)
  assert.deepEqual(f.calls, ['install','launch'])
  const first = await m.acquire()
  assert.ok(first.worker.alive)
  assert.equal(await m.acquire(), undefined)
  first.release()
  const next = await m.acquire()
  first.release()
  assert.equal(await m.acquire(), undefined)
  await command(m,'disable')
  assert.equal(next.signal.aborted, true)
  next.release()
  assert.equal(m.status().running, false)
  assert.equal(f.preference(), false)
})

test('restore verifies locally, waits for startup, and honors a persisted disable', async t => {
  const f = fixture(t)
  mkdirSync(f.model)
  const m = f.start()
  await settle()
  assert.equal(m.status().installed, true)
  assert.deepEqual(f.calls, ['verify'])
  await command(m,'enable')
  const lease = await m.acquire()
  assert.equal(f.preference(), true)
  await m.close()
  assert.equal(lease.signal.aborted, true)
  const restored = f.start()
  assert.equal(restored.requested, true)
  const leases = await Promise.all([restored.acquire(), restored.acquire()])
  assert.equal(leases.filter(Boolean).length, 1)
  assert.equal(restored.status().enabled, true)
  await command(restored,'disable')
  await restored.close()
  const off = f.start()
  await settle()
  assert.equal(off.status().installed, true)
  assert.equal(off.status().running, false)
  assert.deepEqual(f.calls, ['verify','verify','launch','close','verify','launch','close','verify'])
})

test('cancel interrupts a partial download, clears progress and permits retry', async t => {
  const f = fixture(t), m = f.start()
  f.blockDownload = true
  await command(m,'install')
  assert.equal(m.status().received, 42)
  assert.equal(m.status().cancellable, true)
  await command(m,'cancel')
  assert.equal(f.download.aborted, true)
  assert.equal(m.status().cancellable, false)
  assert.equal(m.status().received, 0)
  assert.equal(m.status().phase, 'absent')
  f.blockDownload = false
  await command(m,'install')
  await settle()
  assert.deepEqual(f.calls, ['install','install','launch'])
  assert.equal(m.status().installed, true)
})

test('shutdown cancels downloads and worker startup and refuses later commands', async t => {
  for (const stage of ['blockDownload','blockLaunch']) {
    const f = fixture(t), m = f.start()
    f[stage] = true
    await command(m,'install')
    await settle()
    await m.close()
    assert.equal((f.lifetime ?? f.download).aborted, true)
    assert.equal(m.status().running, false)
    assert.equal((await command(m,'enable')).ok, false)
    assert.equal(await m.acquire(), undefined)
  }
})

test('cancelling during CPU startup preserves verified files without activating the worker', async t => {
  const f = fixture(t), m = f.start()
  f.blockLaunch = true
  await command(m,'install')
  await settle()
  assert.equal(m.status().phase, 'loading')
  assert.equal(m.status().cancellable, true)
  await command(m,'cancel')
  assert.equal(f.lifetime.aborted, true)
  assert.equal(m.status().phase, 'idle')
  assert.equal(m.status().installed, true)
  assert.equal(m.status().enabled, false)
  assert.equal(m.status().cancellable, false)
  f.blockLaunch = false
  await command(m,'enable')
  assert.ok(await m.acquire())
  assert.deepEqual(f.calls, ['install','launch','verify','launch'])
})

test('download and startup errors allow retry, with no private URL in settings', async t => {
  const f = fixture(t), m = f.start()
  f.failDownload = true
  await command(m,'install')
  await settle()
  assert.equal(m.status().phase, 'error')
  assert.equal(m.status().installed, false)
  assert.doesNotMatch(m.status().error, /TOKEN|host\.invalid/)
  f.failDownload = false
  f.failLaunch = true
  await command(m,'install')
  await settle()
  assert.equal(m.status().phase, 'error')
  assert.equal(m.status().installed, true)
  assert.equal(m.status().enabled, false)
  f.failLaunch = false
  await command(m,'enable')
  const lease = await m.acquire()
  assert.deepEqual(f.calls, ['install','install','launch','verify','launch'])
  f.crash()
  assert.equal(lease.signal.aborted, true)
  assert.equal(m.status().phase, 'error')
  assert.equal(m.requested, false)
  assert.equal(await m.acquire(), undefined)
  lease.release()
  await command(m,'enable')
  assert.ok(await m.acquire())
  assert.equal(m.status().error, '')
})

test('permission gates installation and startup and revocation stops a running lease', async t => {
  const f = fixture(t)
  f.allowed = false
  mkdirSync(f.model)
  writeFileSync(f.file, JSON.stringify({enabled:true}))
  const m = f.start()
  await settle()
  assert.equal(m.status().allowed, false)
  for (const action of ['install','enable']) assert.equal((await command(m,action)).ok, false)
  assert.equal(m.requested, false)
  assert.deepEqual(f.calls, ['verify'])
  f.allowed = true
  await command(m,'enable')
  const lease = await m.acquire()
  f.allowed = false
  assert.equal(m.status().enabled, false)
  assert.equal(lease.signal.aborted, true)
  assert.equal(await m.acquire(), undefined)
  assert.equal((await command(m,'disable')).ok, true)
  assert.equal(f.preference(), false)
})

test('reject malformed or injected commands and cancel download if permission is revoked', async t => {
  const f = fixture(t), m = f.start()
  for (const override of [{requestId:'invalid id'}, {action:'run'}, {url:'https://example.invalid'}, {dir:f.model}]) {
    assert.equal((await m.handle({requestId:'id',action:'install',...override})).ok, false)
  }
  assert.deepEqual(f.calls, [])
  f.blockDownload = true
  await command(m,'install')
  f.allowed = false
  assert.equal(m.status().allowed, false)
  await settle()
  assert.equal(f.download.aborted, true)
  assert.deepEqual(f.calls, ['install'])
})

test('restore failure never downloads automatically and repair keeps restart state consistent', async t => {
  const f = fixture(t)
  writeFileSync(f.file, JSON.stringify({enabled:true}))
  const m = f.start()
  await settle()
  assert.equal(m.status().phase, 'error')
  assert.equal(m.status().enabled, false)
  assert.deepEqual(f.calls, ['verify'])
  await command(m,'install')
  await settle()
  const enabled = m.status().enabled
  assert.equal(m.status().installed, true)
  await m.close()
  const restarted = f.start()
  await settle()
  assert.equal(restarted.status().enabled, enabled)
})
