/** 在不可见的 WKWebView 中验证交互和布局。消息只发往测试收件箱，不启动执行器。 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildWorkPage } from '../../../desktop/ui/work/build.mjs'
import { petBuildConfig } from '../../native-plugin-config.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP work page WebKit test (macOS only)')
  process.exit(0)
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cf-work-page-')))
const local = name => fileURLToPath(new URL(name, import.meta.url))
try {
  const page = join(root, 'work.html'), binary = join(root, 'work-page')
  buildWorkPage(page)
  writeFileSync(join(root, 'PetBuildConfig.h'), petBuildConfig())
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Werror', '-mmacosx-version-min=14.0', '-framework', 'Cocoa', '-framework', 'WebKit',
    '-I', root, '-I', local('../../Sources/Pet'), local('../../Sources/Pet/WorkVisualStore.m'), local('work-page.m'), '-o', binary,
  ], { stdio: 'inherit' })
  const only = process.argv[2]
  if (only) {
    execFileSync(binary, [page, local(only)], { timeout: 25000, stdio: 'inherit' })
  } else {
  // 仅覆盖测试进程的滚动条偏好，常显滚动条会占用消息区的可用宽度。
  for (const mode of ['WhenScrolling', 'Always']) {
    execFileSync(binary, [page, local('work-page.js'), '-AppleShowScrollBars', mode], { timeout: 25000, stdio: 'inherit' })
  }
  execFileSync(binary, [page, local('background.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('questions.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('usage.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('memories.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('minimap.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('timeline-scroll.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('timeline-selection.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('response-actions.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citations.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citation-mouse.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citation-inline.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citation-stream.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citation-events.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('new-thread.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('thread-rename.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('citation-drafts.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('computer.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('fork-divider.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('details.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('issues.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('task-hub.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('task-hub-races.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('task-hub-comments.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('composer.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('work-issue-reference.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('rich-text.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('link-tooltip.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('visual-page.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('preview-content.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('providers.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('inspector.js')], { timeout: 25000, stdio: 'inherit' })
  execFileSync(binary, [page, local('i18n.js')], { timeout: 25000, stdio: 'inherit' })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
