import { writeFileSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'

export function buildWorkTask(directory) {
  const outfile = join(directory, DESKTOP.files.workTask)
  const built = buildSync({
    entryPoints: [fileURLToPath(new URL('./task-cli.js', import.meta.url))], platform: 'node', format: 'esm', bundle: true, write: false,
    banner: { js: process.platform === 'win32' ? '' : '#!' + process.execPath },
    define: { __TASK_TIMEOUT__: String(DESKTOP.work.setupTimeoutMs), __TASK_REQUEST_BYTES__: String(DESKTOP.work.maxRequestBytes),
      __TASK_RESPONSE_BYTES__: String(DESKTOP.work.maxResponseBytes) },
  })
  writeFileSync(outfile, built.outputFiles[0].contents, { mode: 0o755 })
  return outfile
}
