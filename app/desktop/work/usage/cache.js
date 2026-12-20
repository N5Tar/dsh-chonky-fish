import { createHash } from 'node:crypto'
import { lstatSync, openSync, closeSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { requireWindowsPrivateFile } from '../../../shared/platform/windows-work-security.js'

const { cacheSchema, maxCacheEntryBytes } = DESKTOP.work.usage
const digest = value => createHash('sha256').update(String(value)).digest('hex')
const anonymize = ({ timestampMs, model, sessionId, totals, speed, reportedCostUsd, dedupeKey }) => ({
  timestampMs, model, sessionId:digest(sessionId), totals, speed, reportedCostUsd,
  dedupeKey: dedupeKey ? digest(dedupeKey) : null,
})

// The cache is disposable and independent of the work DB and its lock. Never
// persist paths, prompt text, account identifiers or live quota snapshots.
export function usageCache(path) {
  let db
  try {
    const file = lstatSync(path, { throwIfNoEntry:false })
    if (!file) closeSync(openSync(path, 'wx', 0o600))
    if (process.platform === 'win32') requireWindowsPrivateFile(path)
    else if (file && (!file.isFile() || file.uid !== process.getuid() || file.nlink !== 1 || file.mode & 0o077)) return
    db = new DatabaseSync(path)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=NORMAL')
    if (db.prepare('PRAGMA user_version').get().user_version !== cacheSchema) {
      db.exec('DROP TABLE IF EXISTS stats; PRAGMA user_version=' + cacheSchema)
    }
    db.exec('CREATE TABLE IF NOT EXISTS stats(id TEXT PRIMARY KEY, version TEXT, data BLOB) STRICT')
    // At most one sanitized provisional answer per time window. Keys bind
    // provider grants, runtime generations, source directories and prices.
    db.exec('CREATE TABLE IF NOT EXISTS summaries(days INTEGER PRIMARY KEY, scope TEXT, data BLOB) STRICT')
    const summary = db.prepare('SELECT data FROM summaries WHERE days=? AND scope=?')
    const remember = db.prepare('INSERT OR REPLACE INTO summaries VALUES(?,?,?)')
    const read = db.prepare('SELECT data FROM stats WHERE id=? AND version=?')
    const write = db.prepare('INSERT OR REPLACE INTO stats VALUES(?,?,?)')
    const remove = db.prepare('DELETE FROM stats WHERE id=?')
    return {
      summary(days, scope) {
        try {
          const row = summary.get(days,digest(scope))
          if (row) return JSON.parse(zstdDecompressSync(row.data,{maxOutputLength:maxCacheEntryBytes}))
        } catch { /* A live scan will replace the unreadable summary. */ }
      },
      remember(days, scope, data) {
        try {
          const bytes = Buffer.from(JSON.stringify(data))
          if (bytes.length <= maxCacheEntryBytes) remember.run(days,digest(scope),zstdCompressSync(bytes))
        } catch { /* Disposable cache. */ }
      },
      get(key,version) {
        try {
          const row = read.get(digest(key), version)
          if (row) return JSON.parse(zstdDecompressSync(row.data,{maxOutputLength:maxCacheEntryBytes}))
        } catch { /* Rebuild corrupt entries from the native source. */ }
      },
      put(key,version,records) {
        const rows = records.map(anonymize)
        try {
          const bytes = Buffer.from(JSON.stringify(rows))
          if (bytes.length <= maxCacheEntryBytes) write.run(digest(key),version,zstdCompressSync(bytes))
        } catch { /* A full disk must not hide live usage. */ }
        return rows
      },
      prune(visited) {
        try {
          const current = new Set([...visited].map(digest))
          for (const row of db.prepare('SELECT id FROM stats').all()) if (!current.has(row.id)) remove.run(row.id)
        } catch { /* Retry during the next scan. */ }
      },
      clear() { db.exec('DELETE FROM stats; DELETE FROM summaries') },
      close() { db.close() },
    }
  } catch { db?.close() }
}
