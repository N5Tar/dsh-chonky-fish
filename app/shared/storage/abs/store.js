import { mkdir, readFile, open, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { FILES } from '../../../../core/contracts/spec.js'
import { createAbsStore as createStore } from '../../../../core/modules/abs/store.js'

const writers = new Set()
export async function createAbsStore({ directory, syncDirectory }) {
  if (typeof directory !== 'string' || !directory.trim()) throw new TypeError('ABS directory required');
  if (typeof syncDirectory !== 'function') throw new TypeError('ABS store requires syncDirectory');
  const root = resolve(directory);
  await mkdir(root, { recursive: true });
  const snapshotPath = join(root, FILES.absSnapshot), auditPath = join(root, FILES.absAudit);
  if (writers.has(root)) throw new Error('ABS store already has a writer in this process');
  writers.add(root);
  // All rename/unlink targets below are explicit children of this verified root.
  async function atomic(path, text) {
    if (![snapshotPath, auditPath].includes(path)) throw new Error('Unexpected ABS write target');
    const temporary = `${path}.tmp`;
    const file = await open(temporary, 'w', 0o600);
    try { await file.writeFile(text); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    // Directory flush is a platform capability (app/shared/platform/): POSIX fsyncs the directory,
    // Windows cannot and keeps the synced file + atomic rename instead.
    await syncDirectory(root);
  }
  async function release() { writers.delete(root); }
  return createStore({
    readSnapshot: () => readFile(snapshotPath, 'utf8'),
    readAudit: () => readFile(auditPath, 'utf8'),
    writeSnapshot: text => atomic(snapshotPath, text),
    writeAudit: text => atomic(auditPath, text),
    release,
  })
}
