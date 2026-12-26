import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('需要在 Windows x64 执行')
const options = { cwd: fileURLToPath(new URL('../../../', import.meta.url)), stdio: 'inherit', windowsHide: true }
for (const test of [
  'app/windows/tests/run-parity.mjs',
  'app/desktop/ui/appearance/tests/run-theme.mjs',
  'app/desktop/ui/welcome/tests/run-welcome.mjs',
  'app/desktop/ui/work/tests/run-work.mjs',
  'app/desktop/ui/work/tests/run-visual-blocks.mjs',
  'app/desktop/work/tests/run-mcp.mjs',
  'app/desktop/work/protocol/tests/run-protocol.mjs',
  'app/shared/platform/tests/run-platform.mjs',
  'app/shared/resources/tests/run-resources.mjs',
  'app/windows/host/tests/run-host.mjs',
  'app/windows/work/tests/run-work.mjs',
  'app/windows/work/tests/run-browser.mjs',
  'app/windows/work/tests/run-tools.mjs',
  'app/windows/work/tests/run-drivers.mjs',
  'app/desktop/work/tests/run-cua.mjs',
  'app/desktop/work/tests/run-git-worktrees.mjs',
  'app/desktop/work/tests/run-details.mjs',
  'app/windows/work/tests/run-git.mjs',
  'app/desktop/work/protocol/tests/run-codex-approval.mjs',
  'app/desktop/work/tests/run-background.mjs',
  'app/desktop/work/tests/run-memories.mjs',
  'app/desktop/work/tests/run-memory-pipeline.mjs',
  'app/desktop/work/tests/run-agent-routing.mjs',
  'app/desktop/work/tests/run-cross-agents.mjs',
  'app/desktop/storage/tests/run-storage.mjs',
  'app/desktop/work/jev/tests/run-jev.mjs',
  'app/desktop/work/jev/tests/run-jev-choice.mjs',
  'app/desktop/work/jev/tests/run-jev-installer.mjs',
  'app/desktop/work/jev/tests/run-jev-interact.mjs',
  'app/desktop/work/jev/tests/run-jev-goal.mjs',
  'app/desktop/work/jev/tests/run-jev-manager.mjs',
  'app/desktop/work/jev/tests/run-jev-parallel.mjs',
  'app/desktop/tests/run-plugins.mjs',
  'app/desktop/tests/run-page.mjs',
  'app/desktop/tests/run-runtime.mjs',
  'app/desktop/tests/run-settings-voice-tasks.mjs',
  'app/desktop/tests/run-abs-proactive.mjs',
]) {
  console.log('\n' + test)
  const preload = ['app/desktop/work/tests/run-git-worktrees.mjs', 'app/desktop/work/tests/run-details.mjs'].includes(test)
    ? ['--import=' + new URL('../work/preload-git.js', import.meta.url).href] : []
  execFileSync(process.execPath, [...preload, test], { ...options, timeout: 120_000 })
}
if (process.argv.includes('--smoke')) {
  const flags = process.argv.slice(2).filter(s => ['--installer', '--codex'].includes(s))
  execFileSync(process.execPath, ['app/windows/tests/run-package.mjs', ...flags], { ...options, timeout: 330_000 })
}
