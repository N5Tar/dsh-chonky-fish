/** 仅供原生工作窗口启动。独立 stdio 控制管道，不注册 HTTP 接口或陪伴工具。 */
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP, HOME_DIR } from '../../../core/contracts/spec.js'
import { desktopDataDirectory, detectSharedHostMode, resolveDefaultDshHome } from '../host-lock.js'
import { createResources } from '../../shared/resources/index.js'
import { setGitProgramResolver } from './git-worktrees.js'
import { workRunner } from './runner.js'
import { createPluginGrantReader } from '../plugin-host.js'
import { workAutomation, workCua, workDetails, workIssues, workMemories, workMcp, workPlugins, workTasks, workWindow } from './manifest.js'
import { createGitHubTaskAdapter } from '../../shared/task-adapters/github.js'
import { createTaskEnvironment } from '../../shared/platform/task-environment.js'
import { createGitHubLoginLauncher } from '../../shared/platform/github-login.js'
import { createQuickDecisions, withQuickDecisions } from './jev/index.js'
import { createStorageService } from '../storage/service.js'
import { openWorkspace } from './store.js'

const invalid = { requestId: '', ok: false, error: '工作请求格式无效或过长。' }
const decoder = new TextDecoder('utf-8', { fatal: true })

export async function serveWorkspace(input, output, workspace, browser) {
  let pieces = [], length = 0, queued
  function write(value) {
    const data = JSON.stringify(value)
    if (Buffer.byteLength(data) > DESKTOP.work.maxResponseBytes || value.type === 'disconnected') {
      input.destroy(new Error('WORK_PIPE_OVERFLOW'))
      return false
    }
    return output.write(data + '\n')
  }
  workspace.subscribe(value => {
    if (output.destroyed || input.destroyed) return
    if (!output.writableNeedDrain) write(value)
    else if (value.type === 'update') queued = value
  })
  output.on('drain', () => {
    if (queued && !output.destroyed) {
      const latest = queued
      queued = null
      write(latest)
    }
  })
  const limit = DESKTOP.work.maxRequestBytes
  for await (const chunk of input) {
    let offset = 0
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset)
      const bytes = chunk.subarray(offset, end === -1 ? chunk.length : end)
      length += bytes.length
      if (length <= limit) pieces.push(bytes)
      if (end === -1) break
      offset = end + 1
      let request = null
      if (length <= limit) {
        try { request = JSON.parse(decoder.decode(Buffer.concat(pieces))) } catch { /* refuse malformed input */ }
      }
      pieces = []
      length = 0
      if (browser && request?.type === 'browserResult') {
        browser.receive(request)
        continue
      }
      const result = request ? workspace.handle(request) : invalid
      // A history lookup can take longer than a cancel or a draft save.
      if (result instanceof Promise) {
        result.then(reply => { if (!input.destroyed && !output.destroyed) write(reply) })
        continue
      }
      if (!write(result) && !input.destroyed) await once(output, 'drain')
    }
  }
}

export async function startWorkHost(platform = {}) {
  if (process.stdin.isTTY || process.argv.length !== 2) throw new Error()
  process.umask(0o077)
  if (platform.gitProgramResolver) setGitProgramResolver(platform.gitProgramResolver)
  // 只解析目录。共享只读策略由陪伴宿主负责，工作进程不探测运行中的应用。
  const homeRoot = platform.resolveHomeRoot?.()
  const mode = detectSharedHostMode({ dshRunning: false, homeRoot })
  const directory = desktopDataDirectory(mode)
  const activated = new Set((process.env.CHONKYFISH_WORK_PLUGINS || '').split(','))
  const enabled = createPluginGrantReader(directory, platform.plugins ?? workPlugins, activated)
  if (!enabled(workWindow)) throw new Error()
  const browser = enabled(workAutomation)
    ? (await import('./browser.js')).browserBroker(request => process.stdout.write(JSON.stringify(request) + '\n'),
      id => process.stdout.write(JSON.stringify({ type: 'browserCancel', id }) + '\n'))
    : null
  const sharedResources = (enabled(workMcp) || enabled(workCua))
    ? createResources({ env: {}, homeRoot: mode.homeRoot }).paths
    : null
  const mcpFile = enabled(workMcp) ? sharedResources.mcp : null
  const cuaFile = enabled(workCua) ? sharedResources.cua : null
  platform.prepareEnvironment?.()
  const runner = workRunner(directory, enabled, process.env.CHONKYFISH_WORK_MUTE === '1',
    browser, mcpFile, cuaFile)
  const quickHome = platform.quickHome ? platform.quickHome({ homeRoot, directory }) : directory
  const quick = enabled(workAutomation) ? createQuickDecisions(quickHome, enabled) : null
  const storageRoots = platform.storageRoots?.({ mode, homeRoot, directory }) || {}
  const storage = createStorageService({
    desktopDir: directory,
    homeRoot: mode.homeRoot,
    sharedWithDsh: mode.sharedWithDsh,
    quickHome,
    ...storageRoots,
    onClearUsageCache: () => runner.resetUsageCache?.(),
  })
  let workspace
  try {
    platform.wrapRunner?.(runner, enabled, browser)
    if (browser && quick) {
      const { browserPool } = await import('./browser-scheduler.js')
      browser.pool = browserPool(() => quick.parallelism)
      browser.reclaim = true
      quick.onCapacityChange = browser.pool.drain
      withQuickDecisions(runner, browser, quick)
    }
    const details = enabled(workDetails) ? (await import('./details/index.js')).createDetails : null
    workspace = openWorkspace({
      details, detailsEnabled: () => enabled(workWindow) && enabled(workDetails),
      issuesEnabled: () => enabled(workIssues),
      tasksEnabled: () => enabled(workWindow) && enabled(workTasks),
      taskAdapters: enabled(workTasks) ? [createGitHubTaskAdapter({ resolveProgram: platform.gitProgramResolver })] : [],
      taskEnvironment: createTaskEnvironment({ resolveProgram: platform.gitProgramResolver }),
      startGitHubLogin: createGitHubLoginLauncher({ resolveProgram: platform.gitProgramResolver }),
      memoriesEnabled: () => enabled(workMemories),
      directory, runner, quick, storage,
      protectedRoots: [
        join(mode.homeRoot, HOME_DIR), join(resolve(resolveDefaultDshHome()), HOME_DIR),
        join(homedir(), ...DESKTOP.sharedDataDir),
        join(quickHome, DESKTOP.work.jevModel.directory),
        ...(platform.protectedRoots?.({ mode, resolveDefaultDshHome }) ?? []),
      ],
    })
    const stop = () => process.stdin.destroy()
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    process.stdout.on('error', stop)
    const activeWorkspace = platform.wrapWorkspace ? platform.wrapWorkspace(workspace, enabled) : workspace
    await serveWorkspace(process.stdin, process.stdout, activeWorkspace, browser)
  } finally {
    await Promise.allSettled([workspace?.close(), quick?.close(), storage.close()])
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startWorkHost().catch(() => {
    process.stderr.write('WORK_HOST_UNAVAILABLE\n')
    process.exitCode = 1
  })
}
