import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { DESKTOP } from '../../../../core/contracts/spec.js'

export function buildWorkAgent(directory) {
  mkdirSync(directory, { recursive: true })
  const skill = new URL('../skills/orchestration/SKILL.md', import.meta.url)
  const outfile = join(directory, DESKTOP.files.workAgent)
  const built = buildSync({
    entryPoints: [fileURLToPath(new URL('./agent-cli.js', import.meta.url))],
    platform: 'node', format: 'esm', bundle: true, write: false,
    banner: { js: process.platform === 'win32' ? '' : '#!' + process.execPath },
    define: {
      __AGENT_GUIDE__: JSON.stringify(readFileSync(skill, 'utf8')),
      __AGENT_MAX_FRAME__: String(DESKTOP.work.crossAgents.maxFrameBytes),
      __AGENT_TIMEOUT__: String(DESKTOP.work.crossAgents.ipcTimeoutMs),
    },
  })
  writeFileSync(outfile, built.outputFiles[0].contents, { mode: 0o755 })
  return outfile
}
