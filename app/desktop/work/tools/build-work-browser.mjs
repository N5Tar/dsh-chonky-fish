import { buildSync } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'

export function buildWorkBrowser(directory) {
  const path = join(directory, DESKTOP.files.workBrowser)
  const { browserControl, cancelTimeoutMs } = DESKTOP.work
  const built = buildSync({
    entryPoints: [fileURLToPath(new URL('./browser-cli.js', import.meta.url))],
    // The extensionless executable is also launched from .build inside
    // this repository's ES module package during desktop development.
    platform: 'node', format: 'esm', bundle: true, write: false,
    banner: { js: process.platform === 'win32' ? '' : '#!' + process.execPath },
    define: { __BROWSER_TIMEOUT__: String(browserControl.timeoutMs + cancelTimeoutMs),
      __BROWSER_LIMIT__: String(browserControl.maxBytes) },
  })
  writeFileSync(path, built.outputFiles[0].contents, { mode: 0o755 })
  return path
}
