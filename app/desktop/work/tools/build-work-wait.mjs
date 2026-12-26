import { writeFileSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'

export function buildWorkWait(directory, options = {}) {
  const outfile = join(directory, DESKTOP.files.workWait)
  const bg = DESKTOP.work.background
  const built = buildSync({
    entryPoints: [fileURLToPath(new URL('./wait-cli.js', import.meta.url))],
    platform: 'node', format: 'esm', bundle: true, write: false,
    banner: { js: process.platform === 'win32' ? '' : '#!' + process.execPath },
    define: {
      __WAIT_TIMEOUT__: String(DESKTOP.work.setupTimeoutMs),
      __TERMINATE_MS__: String(DESKTOP.work.terminateMs),
      __CHUNK__: String(bg.maxFrameBytes / 8),
      __POST_EXIT_DRAIN_MS__: String(options.postExitDrainMs ?? bg.postExitDrainMs),
      __HEARTBEAT_MS__: String(options.heartbeatIntervalMs ?? bg.heartbeatIntervalMs),
    },
  })
  writeFileSync(outfile, built.outputFiles[0].contents, { mode: 0o755 })
  return outfile
}
