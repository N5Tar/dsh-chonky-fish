import { randomUUID } from 'node:crypto'
import { lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { inspectPrivateDirectory, readPrivateFile } from '../../../shared/platform/private-fs.js'

const { files, work } = DESKTOP

// Callers record fixed outcomes, timings and counts, never prompts or CLI output.
// The work host owns the workspace lock, so only one process writes this file.
export function logMemoryDiagnostic(directory, event) {
  if (!directory) return
  const folder = join(directory, files.workDirectory)
  const path = join(folder, files.workMemoryDiagnostics)
  const temporary = join(folder, files.workMemoryFiles.temporaryPrefix + randomUUID())
  const limit = work.memories.maxDiagnosticsBytes
  try {
    inspectPrivateDirectory(folder)
    const line = JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n'
    const previous = lstatSync(path, { throwIfNoEntry: false }) ? readPrivateFile(path, limit) : ''
    let history = Buffer.from(previous)
    const overflow = history.length + Buffer.byteLength(line) - limit
    if (overflow > 0) {
      const newline = history.indexOf(10, overflow - 1)
      history = newline < 0 ? Buffer.alloc(0) : history.subarray(newline + 1)
    }
    writeFileSync(temporary, Buffer.concat([history, Buffer.from(line)]), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, path)
  } catch {
    // Diagnostic failures never change the outcome of a memory job.
    try { unlinkSync(temporary) } catch {}
  }
}
