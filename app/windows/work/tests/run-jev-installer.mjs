import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { totalBytes } from '../jev/installer.js'

// Exercise the shipping code with a tiny local manifest, without allowing
// application callers or the workbench renderer to override any source.
const assets = { 'options.json': Buffer.from('{}'), 'weight.gguf': Buffer.from('0123456789abcdef') }
const files = Object.entries(assets).map(([name, bytes]) =>
  [name, bytes.length, createHash('sha256').update(bytes).digest('hex')])

async function fixture(t, change = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'fish-model-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'assets')
  const module = join(root, 'app/desktop/work/jev/installer.mjs')
  await mkdir(join(root, 'app/desktop/work/jev'), { recursive:true })
  await mkdir(join(root, 'core/contracts'), { recursive:true })
  const conf = { ...DESKTOP.work.jevModel, files, chunkBytes:5, attempts:1, concurrency:2 }
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  await writeFile(join(root, 'core/contracts/spec.js'), 'export const DESKTOP = ' + JSON.stringify({ work:{ jevModel:conf }, windows:{ jevModel:conf } }))
  await copyFile(new URL('../../../desktop/work/jev/installer.js', import.meta.url), module)
  const calls = [], updates = []
  t.mock.method(https, 'get', (url, opts, respond) => {
    const name = url.pathname.split('/').pop()
    assert.ok(url.href.startsWith(conf.base))
    assert.ok(!opts.headers.authorization && !opts.headers.cookie && !url.password)
    calls.push(name)
    const bytes = assets[name]
    const range = opts.headers.range?.match(/^bytes=(\d+)-(\d+)$/)
    const data = range ? bytes.subarray(+range[1], +range[2]+1) : bytes
    const reply = {
      statusCode: range ? 206 : 200,
      headers: range ? {'content-range':'bytes '+range[1]+'-'+range[2]+'/'+bytes.length} : {},
      data: Buffer.from(data),
    }
    change(reply, name)
    const value = Object.assign(Readable.from([reply.data]),reply)
    queueMicrotask(() => respond(value))
    return new EventEmitter()
  })
  const api = await import(pathToFileURL(module).href)
  return {root, dir, calls, updates, ...api, install:(options = {}) =>
    api.installModel(dir, { progress:value => updates.push(value), ...options }) }
}

test('production manifest is pinned, only model data is allowed', () => {
  const { base, files } = DESKTOP.windows.jevModel
  assert.match(base, /^https:\/\/huggingface\.co\/turion-ai\/turion-jev-0\.8b-GGUF\/resolve\/[0-9a-f]{40}\/$/)
  assert.equal(totalBytes, 811847565)
  for (const [name, size, digest] of files) {
    assert.match(name,/^[\w.-]+\.(gguf|json)$/)
    assert.match(digest,/^[a-f0-9]{64}$/)
    assert(size>0)
  }
})

test('successful verified install and repair only missing or damaged assets', async t => {
  const { dir, calls, updates, install, verifyModel, totalBytes } = await fixture(t)
  assert.equal(await verifyModel(dir),false)
  await install()
  assert.equal(await verifyModel(dir),true)
  assert.deepEqual(updates.at(-1), {phase:'verifying',received:totalBytes,total:totalBytes})
  assert.ok(updates.every((x,i)=>!i || x.received>=updates[i-1].received))
  assert.equal(calls.length,5)
  calls.length=0
  await install()
  assert.deepEqual(calls,[])
  await writeFile(join(dir,'options.json'),'[]')
  assert.equal(await verifyModel(dir),false)
  await install()
  assert.deepEqual(calls,['options.json'])
  assert.equal(await verifyModel(dir),true)
  assert.deepEqual(await readdir(dir),['options.json','weight.gguf'])
})

test('invalid digest leaves the previous install intact and no partial file', async t => {
  const { dir, install, verifyModel } = await fixture(t,(reply,name)=>{
    if (name==='weight.gguf') reply.data[0] ^= 1
  })
  await mkdir(dir)
  await writeFile(join(dir,'options.json'),'bad')
  await assert.rejects(install(),/SHA-256/)
  assert.equal(await verifyModel(dir),false)
  assert.equal(await readFile(join(dir,'options.json'),'utf8'),'bad')
  assert.deepEqual(await readdir(dir),['options.json'])
})

test('cancel during a partial download, then retry', async t => {
  const {dir,install,verifyModel}=await fixture(t)
  const ctl=new AbortController()
  await assert.rejects(install({signal:ctl.signal,progress:({received})=>{
    if(received>2)ctl.abort()
  }}),{name:'AbortError'})
  assert.deepEqual(await readdir(dir),[])
  await install()
  assert.equal(await verifyModel(dir),true)
})
test('malformed content range is never promoted', async t => {
  const {dir,install}=await fixture(t,reply=>{reply.headers['content-range']='bytes 0-1/99'})
  await assert.rejects(install())
  assert.deepEqual(await readdir(dir),[])
})
test('follow an allowed redirect and drain its body to release the connection', async t => {
  let redirected = false, drained = false
  const { dir, install, verifyModel, calls } = await fixture(t, (reply, name) => {
    if (redirected) return
    redirected = true
    reply.statusCode = 302
    reply.headers.location = name + '?download=1'
    reply.complete = true
    reply.resume = () => { drained = true }
  })
  await install()
  assert.equal(drained, true)
  assert.equal(calls.length, 6)
  assert.equal(await verifyModel(dir), true)
})
test('refuse redirects to unrelated hosts before making a second request', async t => {
  const {dir,install,calls}=await fixture(t,reply=>{
    reply.statusCode=302
    reply.headers.location='https://hf.co.evil.example/path'
  })
  await assert.rejects(install())
  assert.equal(calls.length,1)
  assert.deepEqual(await readdir(dir),[])
})
test('reject linked asset and do not write to the destination of a junction', async t => {
  const {root,dir,install,verifyModel,calls}=await fixture(t)
  const outside=join(root,'protected')
  await writeFile(outside,'{}')
  await mkdir(dir)
  await link(outside,join(dir,'options.json'))
  await assert.rejects(verifyModel(dir))
  await assert.rejects(install())
  assert.equal(await readFile(outside,'utf8'),'{}')
  const linkDir=join(root,'alias')
  await symlink(dir,linkDir,process.platform==='win32'?'junction':'dir')
  await assert.rejects(verifyModel(linkDir))
  assert.equal(calls.length,0)
})
