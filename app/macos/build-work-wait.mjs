import { chmodSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

export function buildWorkWait(directory) {
  const outfile = join(directory, DESKTOP.files.workWait)
  buildSync({
    entryPoints: [fileURLToPath(new URL('./work/wait-cli.js', import.meta.url))],
    platform: 'node', format: 'esm', bundle: true, outfile,
    banner: { js: '#!' + process.execPath },
    define: {
      __WAIT_TIMEOUT__: String(DESKTOP.work.setupTimeoutMs),
      __TERMINATE_MS__: String(DESKTOP.work.terminateMs),
      __CHUNK__: String(DESKTOP.work.background.maxFrameBytes / 8),
    },
  })
  chmodSync(outfile, 0o755)
  return outfile
}
