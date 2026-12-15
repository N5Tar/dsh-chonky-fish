import { createReadStream, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import { basename, dirname, join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { initialCodexScanState, parseCodexLine } from './algorithms/codex.js'
import { parseGrokLine } from './algorithms/grok.js'
import { readMetadata, combineDatabases } from './algorithms/antigravity.js'
import { deepseekRecord } from './algorithms/history.js'

const { maxLineBytes } = DESKTOP.work.usage
const paths = DESKTOP.files.usageSources
const cache = new Map()
export function resetHistory() { cache.clear() }
const markers = /"(?:session_meta|turn_context|thread_settings_applied|token_usage_record|token_count)"/
function* walk(root, driver) {
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) }
  catch (e) { if (e.code === 'ENOENT') return; throw e }
  for (const item of entries) {
    const path = join(root, item.name)
    if (item.isDirectory()) yield* walk(path, driver)
    else if (item.isFile() && (driver === 'agy' ? item.name.endsWith('.db')
      : driver === 'grok' ? item.name === paths.grok
      : driver === 'dsh' ? /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(item.name)
      : item.name.endsWith('.jsonl'))) yield path
  }
}

function metadata(path, modified) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; BEGIN')
    return readMetadata(db, basename(path, '.db'), modified)
  } finally { db.close() }
}

async function* chunks(path) {
  if (!path.endsWith('.zstd')) { yield* createReadStream(path, { highWaterMark: DESKTOP.work.usage.readBufferBytes }); return }
  // DSH appends independent Zstd frames. Node only decodes the first frame
  // per call. Stop before an in-progress trailing frame, never repair a log.
  let data = readFileSync(path)
  while (data.length) {
    const { buffer, engine } = zstdDecompressSync(data, { info: true, maxOutputLength: maxLineBytes * 8 })
    if (!engine.bytesWritten) break
    yield buffer
    data = data.subarray(engine.bytesWritten)
  }
}

async function transcript(path, driver) {
  const records = [], state = initialCodexScanState(), session = basename(dirname(path))
  let rest = [], size = 0, skipping = false
  function line(bytes) {
    if (bytes.length > maxLineBytes || !bytes.length) return
    const head = bytes.subarray(0, 512).toString()
    if (driver === 'codex' && !markers.test(head)) return
    if (driver === 'grok' && !bytes.includes('"turn_completed"')) return
    if (driver === 'dsh' && (!head.includes('"assistant/message"') || !bytes.includes('"usage"'))) return
    const text = bytes.toString()
    try {
      const batch = driver === 'codex' ? parseCodexLine(text, state)
        : driver === 'grok' ? parseGrokLine(text) : deepseekRecord(text, session)
      for (const r of batch) records.push(r)
    } catch (e) { if (!(e instanceof SyntaxError)) throw e }
  }
  for await (const chunk of chunks(path)) {
    let pos = 0, end
    while ((end = chunk.indexOf(10, pos)) >= 0) {
      if (!skipping && size + end - pos <= maxLineBytes) {
        const tail = chunk.subarray(pos,end)
        line(size ? Buffer.concat([...rest, tail]) : tail)
      }
      if (size) { rest = []; size = 0 }
      skipping = false
      pos = end + 1
    }
    size += chunk.length - pos
    if (size > maxLineBytes) skipping = true
    if (size && !skipping) rest.push(chunk.subarray(pos))
  }
  if (size && !skipping) line(Buffer.concat(rest))
  return records
}

export async function scan(entries, since, persistent) {
  const visited = new Set(), sources = [], warnings = new Set()
  for (const { id, driver, dirs } of entries) {
    const data = []
    for (const root of dirs) {
      try {
        for (const file of walk(root, driver)) {
          try {
            const path = realpathSync(file), stat = lstatSync(path)
            let wal
            if (driver === 'agy') wal = lstatSync(path + '-wal', { throwIfNoEntry: false })
            const modified = Math.max(stat.mtimeMs, wal?.mtimeMs ?? 0)
            const key = driver + ':' + path
            if (!stat.isFile() || visited.has(key)) continue
            visited.add(key)
            if (modified < since) continue
            const version = [stat.ino,stat.size,stat.ctimeMs,wal?.ctimeMs,wal?.size].join(':')
            if (cache.get(key)?.version !== version) {
              let rows = persistent?.get(key,version)
              if (!rows) {
                if (driver === 'agy') rows = metadata(path, modified)
                else {
                  rows = await transcript(path, driver)
                  if (persistent) rows = persistent.put(key,version,rows)
                }
              }
              cache.set(key, { version, rows })
            }
            data.push(cache.get(key).rows)
          } catch { warnings.add(id) }
        }
      } catch { warnings.add(id) }
    }
    sources.push({ id, driver, records: driver === 'agy' ? combineDatabases(data) : data.flat() })
  }
  for (const key of cache.keys()) if (!visited.has(key)) cache.delete(key)
  if (!warnings.size) persistent?.prune(visited)
  return { sources, warnings: [...warnings] }
}
