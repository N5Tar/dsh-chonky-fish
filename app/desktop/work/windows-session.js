import { createInstallationMonitor, launchCli } from './cli.js'
import { createTurnExecutor } from './turn-executor.js'
import { createModelCatalog, listModels } from './models.js'
import { defaults, providerModels } from './algorithms/provider-settings.js'
import { decodeDraft, encodeDraft } from './algorithms/composer.js'
import { windowsCodexPlugin, windowsDetailsPlugin, workBrowser, workFiles, workInspector, workIssues, workNotice, workVisual, workWindow } from './manifest.js'
import { bindProject, validateProject } from './project.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { preview } from '../../windows/work/preview.js'
import { issueBudget, issueSnapshot } from '../../windows/work/issues.js'

export const windowsWorkPlugins = Object.freeze([
  workWindow, workVisual, workInspector, windowsCodexPlugin, workFiles, workBrowser, windowsDetailsPlugin, workIssues, workNotice,
])

const commands = new Set([
  'snapshot', 'history', 'historyIndex', 'stepOutput', 'openProject', 'openScratch', 'removeProject', 'pinProject',
  'createThread', 'saveSessionDraft', 'saveDraft', 'moveSessionDraft', 'renameThread', 'deleteThread',
  'markRead', 'setSettled', 'startTurn', 'cancel', 'answer', 'answerQuestions', 'setNotice',
  'agentThread', 'forkThread', 'retryTurn', 'followUp', 'manageFollowUp', 'setFollowUpMode',
  'refreshModels', 'loadModels', 'providerSettings', 'issues', 'threadDetails',
])

function safeDraft(draft, enabled) {
  if (typeof draft !== 'string') return false
  if (!draft.includes('\x1e')) return true
  // The shared store also verifies the referenced messages and selection bounds.
  // Windows has no attachment reader or issue CLI bridge.
  try {
    const { text, files, replyTo, citations, issue } = decodeDraft(draft)
    if (files.length || (issue && (!enabled(workIssues) || Array.from(issue.title).length > DESKTOP.work.maxTitleChars))) return false
    return encodeDraft(text, [], replyTo, citations, issue) === draft ||
      (!replyTo && encodeDraft(text, [], null, citations, issue) === draft)
  } catch { return false }
}

const editable = new Set(['enabled', 'name', 'color', 'customModels', 'hidden', 'favorites', 'modelOrder'])
function safeSettings(input) {
  if (input?.action === 'read' || input?.action === 'refresh') return true
  if (input?.id !== 'codex') return false
  if (input.action === 'scope' || input.action === 'reset') return true
  if (input.action !== 'save' || !input.config) return false
  const basic = defaults('codex')
  return Object.entries(input.config).every(([key, value]) => editable.has(key) ||
    (key === 'environment' ? Array.isArray(value) && !value.length : Object.hasOwn(basic, key) && value === basic[key]))
}

// The private pipe accepts a subset of the desktop protocol. Neither saved
// settings nor a window message may supply a CLI, extra tool, or command line.
export function windowsWorkspace(workspace, enabled) {
  let reads = 0, closed = false
  async function inspectProject(request) {
    const { type, projectId, requestId, path } = request
    const git = type === 'gitPreview'
    const denied = { requestId, ok: false, error: git ? '无法查看此项目的 Git 差异。'
      : '无法预览此项。请检查文件类型、大小、目录位置和插件权限。' }
    if (reads >= DESKTOP.work.maxParallelReads || Object.keys(request).length !== (git ? 3 : 4) ||
        ![projectId, requestId].every(id => typeof id === 'string' && id.length <= DESKTOP.work.maxRequestIdChars &&
          /^[A-Za-z0-9_.:-]+$/.test(id)) || (!git && typeof path !== 'string')) return denied
    function current() {
      if (closed || !enabled(workWindow) || !enabled(git ? windowsDetailsPlugin : workFiles)) throw new Error()
      // A live snapshot revalidates the stored device/inode and all protected
      // roots. Never take an absolute directory or a binding from the renderer.
      const item = workspace.handle({ type: 'snapshot', requestId }).state.projects.find(row => row.id === projectId)
      if (!item || item.scratch || item.unavailable) throw new Error()
      return item.path
    }
    reads++
    try {
      const policy = { protectedRoots: [] }
      const binding = bindProject(current(), policy)
      if (binding.path !== current()) throw new Error()
      const data = git ? { text: await (await import('../../windows/work/git.js')).gitPreview(binding.path) }
        : await preview(binding, path, type === 'readFile')
      if (current() !== binding.path || !validateProject(binding, policy)) throw new Error()
      const reply = { requestId, ok: true, ...data }
      return Buffer.byteLength(JSON.stringify(reply)) <= DESKTOP.work.maxResponseBytes ? reply : denied
    } catch { return denied }
    finally { reads-- }
  }
  function project(reply, type) {
    const state = reply.state
    if (state) {
      state.supportsWorktrees = false
      state.providers = { codex: state.providers.codex }
      if (!enabled(windowsDetailsPlugin)) delete state.details
    }
    if (type === 'providerSettings' && reply.ok) {
      const row = reply.data.find(item => item.id === 'codex')
      // Even if the database predates the Windows workbench, never project
      // custom executables, environment variables or account data to the page.
      const visible = { ...defaults('codex') }
      for (const key of [...editable, 'overrides', 'invalid', 'plugin', 'available', 'checking', 'reason']) {
        if (Object.hasOwn(row, key)) visible[key] = row[key]
      }
      reply.data = [visible]
    }
    return reply
  }
  return {
    handle(request) {
      if (['listFiles', 'readFile', 'gitPreview'].includes(request.type)) return inspectProject(request)
      if (!enabled(workWindow) || !commands.has(request.type) || 'deleteWorktree' in request ||
          ('provider' in request && request.provider !== 'codex') ||
          ('draft' in request && !safeDraft(request.draft, enabled)) ||
          (request.type === 'providerSettings' && !safeSettings(request.input)) ||
          (['startTurn', 'retryTurn', 'followUp'].includes(request.type) && !enabled(windowsCodexPlugin))) {
        return { requestId: request.requestId, ok: false, error: '此功能在当前工作台不可用或未获授权。' }
      }
      const reply = workspace.handle(request)
      return reply instanceof Promise ? reply.then(value => project(value, request.type)) : project(reply, request.type)
    },
    subscribe(send) {
      workspace.subscribe(value => send(enabled(workWindow) ? project(value) : { type: 'disconnected' }))
    },
    close() { closed = true; return workspace.close() },
  }
}

// Keep the shared model and display preferences, never the editable CLI runtime.
export function windowsRunner(enabled, directory) {
  const monitor = createInstallationMonitor()
  let entries, inUse
  function health(id) {
    if (id !== 'codex' || !enabled(windowsCodexPlugin)) {
      return { available: false, reason: '请在插件管理启用 Codex 只读执行器并重启。', model: '' }
    }
    return monitor.inspect(id)
  }
  const catalog = createModelCatalog(health, {
    directory, names: ['codex'], load: (id, signal) => listModels(id, signal, { windowsReadOnly: true }),
  })
  // Display plugins (including details and issues) must never add CLI tools,
  // environment variables or automation sockets to the read-only executor.
  const executor = createTurnExecutor(() => false, null, (id, cwd, signal, tools, runtime) => {
    if (!health(id).available) throw new Error()
    return launchCli(id, cwd, signal, tools, runtime)
  })
  return {
    configure(value) { entries = value.entries; inUse = value.inUse },
    reconfigure(id) { executor.releaseInstance(id) },
    inspect(id) {
      if (id !== 'codex') return health(id)
      const info = catalog.inspect(id)
      return { ...info, models: providerModels(entries?.get(id) ?? defaults(id), info.models) }
    },
    status(id) {
      const info = health(id)
      return { ...info, plugin: id === 'codex' && enabled(windowsCodexPlugin),
        reason: info.available ? '本机 Codex 签名已验证，使用只读模式。' : info.reason }
    },
    checkProviders: monitor.retryHealth, issueBudget,
    refreshModels(notify, onlyMissing) {
      if (entries?.get('codex')?.enabled || inUse?.('codex')) catalog.refreshModels(notify, onlyMissing)
    },
    retryHealth: monitor.retryHealth, onHealthChange: monitor.onHealthChange,
    notices: () => enabled(workNotice),
    release: executor.release,
    async run(options) {
      const info = health(options.instanceId || options.provider)
      if (!info.available) return { status: 'failed', error: info.reason }
      return executor.run({ ...options, issueSnapshot: issueSnapshot(options), windowsReadOnly: true, runtime: { windowsReadOnly: true } })
    },
    async close() { await Promise.allSettled([monitor.close(), catalog.close(), executor.close()]) },
  }
}
