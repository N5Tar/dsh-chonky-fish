import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import https from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const model = DESKTOP.windows.jevModel
export const totalBytes = model.files.reduce((sum, [, size]) => sum + size, 0)
const unsafe = () => new Error('快速决策模型目录或文件不安全，已停止安装。')
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino

async function inspect(path) {
  try { return await lstat(path, { bigint: true }) }
  catch (e) { if (e.code !== 'ENOENT') throw e }
}

// The work host supplies a dedicated leaf under its existing private data directory.
// Never follow a junction or write to an existing file through a link.
async function directory(dir, create = false) {
  if (!isAbsolute(dir) || dir === dirname(dir) || dir.startsWith('\\\\')) throw unsafe()
  for (let at = dirname(dir); at !== dirname(at); at = dirname(at)) {
    if (!(await inspect(at))?.isDirectory()) throw unsafe()
  }
  if (create) {
    try { await mkdir(dir, { mode: 0o700 }) }
    catch (e) { if (e.code !== 'EEXIST') throw e }
  }
  const stat = await inspect(dir)
  if (stat && !stat.isDirectory()) throw unsafe()
  return stat
}

async function regular(path) {
  const stat = await inspect(path)
  if (stat && (!stat.isFile() || stat.nlink !== 1n)) throw unsafe()
  return stat
}

async function matches(handle, size, digest, signal) {
  const stat = await handle.stat({ bigint: true })
  if (stat.nlink !== 1n || stat.size !== BigInt(size)) return false
  const hash = createHash('sha256')
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) {
    signal.throwIfAborted()
    hash.update(chunk)
  }
  return hash.digest('hex') === digest
}

async function valid(dir, [name, size, digest], signal) {
  signal.throwIfAborted()
  const path = join(dir, name)
  const stat = await regular(path)
  if (!stat || stat.size !== BigInt(size)) return false
  const handle = await open(path, 'r')
  try {
    if (!same(stat, await handle.stat({ bigint: true }))) throw unsafe()
    return await matches(handle, size, digest, signal) && same(stat, await regular(path))
  } finally { await handle.close() }
}

export async function verifyModel(dir, signal = new AbortController().signal) {
  signal.throwIfAborted()
  const folder = await directory(dir)
  if (!folder) return false
  for (const item of model.files) if (!await valid(dir, item, signal)) return false
  return !!same(folder, await directory(dir))
}

// Use an isolated HTTPS agent. No browser cookies, Hugging Face login or bearer tokens.
async function fetchPart(agent, name, size, from, to, signal) {
  let url = new URL(name, model.base)
  const partial = size > model.chunkBytes
  const headers = { 'accept-encoding': 'identity' }
  if (partial) headers.range = 'bytes=' + from + '-' + to
  for (let redirects = 0; redirects <= model.maxRedirects; redirects++) {
    signal.throwIfAborted()
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname)) throw unsafe()
    const response = await new Promise((resolve, reject) =>
      https.get(url, { agent, signal, headers }, resolve).once('error', reject))
    try {
      if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
        url = new URL(response.headers.location, url)
        continue
      }
      const length = to - from + 1
      if (response.statusCode !== (partial ? 206 : 200) ||
        (partial && response.headers['content-range'] !== 'bytes ' + from + '-' + to + '/' + size) ||
        (response.headers['content-length'] && Number(response.headers['content-length']) !== length)) {
        throw Error('模型下载响应不完整。')
      }
      const data = Buffer.allocUnsafe(length)
      let used = 0
      for await (const chunk of response) {
        signal.throwIfAborted()
        if (used + chunk.length > length) throw Error('数据超出预期大小。')
        used += chunk.copy(data, used)
      }
      if (used !== length) throw Error('数据不完整。')
      return data
    } finally {
      // Completed redirects may still have an unread body. Release their
      // connection before the next range competes for the same agent slot.
      if (response.complete) response.resume()
      else response.destroy()
    }
  }
  throw Error('重定向次数超出限制。')
}

async function download(handle, agent, [name, size], signal, count) {
  const group = new AbortController()
  const active = AbortSignal.any([signal, group.signal])
  let offset = 0
  async function copyNext() {
    while (offset < size) {
      active.throwIfAborted()
      const start = offset
      offset = Math.min(size, offset + model.chunkBytes)
      const end = offset - 1
      let data
      for (let i = 0; i < model.attempts; i++) {
        try {
          data = await fetchPart(agent, name, size, start, end,
            AbortSignal.any([active, AbortSignal.timeout(model.timeoutMs)]))
          break
        } catch {
          active.throwIfAborted()
          if (i + 1 === model.attempts) throw Error('从 Hugging Face 下载失败，请检查网络后重试。')
          await delay(500 * (2 ** i), undefined, { signal: active })
        }
      }
      let pos = 0
      while (pos < data.length) {
        active.throwIfAborted()
        const { bytesWritten } = await handle.write(data, pos, data.length - pos, start + pos)
        if (!bytesWritten) throw Error('模型文件写入失败。')
        pos += bytesWritten
      }
      count(data.length)
    }
  }
  const jobs = Array.from({ length: Math.min(model.concurrency, Math.ceil(size/model.chunkBytes)) }, copyNext)
  try { await Promise.all(jobs) }
  finally { group.abort(); await Promise.allSettled(jobs) }
}

export async function installModel(dir, { signal = new AbortController().signal, progress = () => {} } = {}) {
  signal.throwIfAborted()
  const folder = await directory(dir, true)
  const agent = new https.Agent({ keepAlive: true, proxyEnv: process.env, maxSockets: model.concurrency })
  let received = 0
  const report = phase => progress({ phase, received, total: totalBytes })
  const staged = []
  try {
    report('downloading')
    for (const item of model.files) {
      const [name, size, digest] = item
      if (!same(folder, await directory(dir))) throw unsafe()
      if (await valid(dir, item, signal)) {
        received += size
        report('downloading')
        continue
      }
      const path = join(dir, name)
      const temp = path + '.' + randomUUID() + '.part'
      const handle = await open(temp, 'wx+', 0o600)
      try {
        staged.push({ path, temp, stat: await handle.stat({ bigint: true }) })
        await download(handle, agent, item, signal, bytes => {
          received += bytes
          report('downloading')
        })
        await handle.sync()
        report('verifying')
        if (!await matches(handle, size, digest, signal)) throw Error('模型 SHA-256 校验失败，请重试。')
      } finally { await handle.close() }
    }
    // Publish only after all downloads pass. The weight is always last.
    for (const { path, temp, stat } of staged) {
      if (!same(folder, await directory(dir)) || !same(stat, await regular(temp))) throw unsafe()
      await regular(path)
      signal.throwIfAborted()
      await rename(temp, path)
    }
  } finally {
    agent.destroy()
    for (const { temp, stat } of staged) {
      if (same(folder, await directory(dir)) && same(stat, await regular(temp))) await unlink(temp)
    }
  }
}
