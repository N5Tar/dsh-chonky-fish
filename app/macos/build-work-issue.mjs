import { chmodSync } from 'node:fs'
import { buildSync } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

export function buildWorkIssue(directory) {
  const outfile = join(directory, DESKTOP.files.workIssue)
  buildSync({
    entryPoints: [fileURLToPath(new URL('./work/issue-cli.js', import.meta.url))],
    platform: 'node', format: 'esm', bundle: true, outfile,
    banner: { js: '#!' + process.execPath },
    define: {
      __ISSUE_TIMEOUT__: String(DESKTOP.work.setupTimeoutMs),
      __ISSUE_REQUEST_BYTES__: String(DESKTOP.work.maxRequestBytes),
      __ISSUE_RESPONSE_BYTES__: String(DESKTOP.work.maxResponseBytes),
    },
  })
  chmodSync(outfile, 0o755)
  return outfile
}
