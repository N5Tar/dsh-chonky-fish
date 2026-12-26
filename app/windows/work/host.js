/** Windows 原生工作台进程入口。仅在此处装配 Windows 平台适配并委托共享桌面宿主。 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { requireWindowsDesktopHome } from '../../shared/platform/windows-desktop-home.js'
import { startWorkHost } from '../../desktop/work/host.js'
import { windowsGitTool } from './git.js'
import { windowsWorkPlugins, windowsWorkspace, withWindowsTools } from './session.js'

export function startWindowsWorkHost() {
  return startWorkHost({
    plugins: windowsWorkPlugins,
    resolveHomeRoot: requireWindowsDesktopHome,
    gitProgramResolver: windowsGitTool,
    quickHome: ({ homeRoot }) => homeRoot,
    storageRoots: ({ mode }) => ({
      appearanceDir: join(mode.homeRoot, DESKTOP.appearance.directory),
      attachmentsDir: join(mode.homeRoot, DESKTOP.files.workAttachments),
      cacheDirs: [
        join(mode.homeRoot, DESKTOP.windows.webDataDir),
        join(mode.homeRoot, DESKTOP.windows.workWebDataDir),
        join(mode.homeRoot, DESKTOP.windows.browserWebDataDir),
      ],
    }),
    prepareEnvironment() {
      for (const [id, name] of Object.entries({ ISSUE: DESKTOP.files.workIssue, BROWSER: DESKTOP.files.workBrowser,
        WAIT: DESKTOP.files.workWait, VISUAL: DESKTOP.files.workVisual })) {
        const path = fileURLToPath(new URL('../../../' + name, import.meta.url))
        if (existsSync(path)) process.env['CHONKYFISH_WORK_' + id] = path
      }
      delete process.env.CHONKYFISH_WORK_PANEL
      if ((process.env.CHONKYFISH_WORK_PLUGINS || '').split(',').includes('work.details')) {
        const panel = fileURLToPath(new URL('../../../' + DESKTOP.files.workPanel, import.meta.url))
        if (existsSync(panel)) process.env.CHONKYFISH_WORK_PANEL = panel
      }
      if ((process.env.CHONKYFISH_WORK_PLUGINS || '').split(',').includes('work.tasks')) {
        const task = fileURLToPath(new URL('../../../' + DESKTOP.files.workTask, import.meta.url))
        if (existsSync(task)) process.env.CHONKYFISH_WORK_TASK = task
      } else {
        delete process.env.CHONKYFISH_WORK_TASK
      }
      if ((process.env.CHONKYFISH_WORK_PLUGINS || '').split(',').includes('work.background')) {
        const agent = fileURLToPath(new URL('../../../' + DESKTOP.files.workAgent, import.meta.url))
        if (existsSync(agent)) process.env.CHONKYFISH_WORK_AGENT = agent
        process.env.CHONKYFISH_NODE = process.execPath
      } else {
        delete process.env.CHONKYFISH_WORK_AGENT
        delete process.env.CHONKYFISH_NODE
      }
    },
    wrapRunner: withWindowsTools,
    wrapWorkspace: windowsWorkspace,
    protectedRoots: ({ mode, resolveDefaultDshHome }) => [
      join(homedir(), DESKTOP.files.dshHome),
      resolve(resolveDefaultDshHome()),
      join(mode.homeRoot, DESKTOP.windows.webDataDir),
      join(mode.homeRoot, DESKTOP.windows.workWebDataDir),
      join(mode.homeRoot, DESKTOP.windows.browserWebDataDir),
      join(mode.homeRoot, DESKTOP.appearance.directory),
      join(mode.homeRoot, DESKTOP.files.workAttachments),
    ],
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startWindowsWorkHost().catch(() => {
    process.stderr.write('WORK_HOST_UNAVAILABLE\n')
    process.exitCode = 1
  })
}
