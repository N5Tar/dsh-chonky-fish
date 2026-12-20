import { commands } from '../../desktop/work/commands.js'
import { decodeDraft, encodeDraft, drivePath } from '../../desktop/work/algorithms/composer.js'
import { workAutomation, windowsCodexPlugin, workDetails, workBrowser, workBackground, workAttachments, workFiles, workIssues, workNotice, workWindow, windowsWorkPlugins } from '../../desktop/work/manifest.js'
import { bindProject, validateProject } from '../../desktop/work/project.js'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { attachmentSuggestions } from '../../desktop/work/attachment-search.js'
import { preview } from './preview.js'
import { quickDecisions } from './jev/manager.js'
import { browserDecisions } from './jev/index.js'

export { windowsWorkPlugins }
function safeDraft(draft, enabled) {
  if (typeof draft !== 'string') return false
  if (!draft.includes('\x1e')) return true
  // The shared store also verifies the referenced messages and selection bounds.
  try {
    const { text, files, replyTo, citations, issue } = decodeDraft(draft)
    if (files.length && (!enabled(workAttachments) || files.length > DESKTOP.work.composer.maxFiles ||
        files.some(file => !drivePath(file.path) || file.path.length > DESKTOP.work.maxPathChars))) return false
    if (issue && (!enabled(workIssues) || Array.from(issue.title).length > DESKTOP.work.maxTitleChars)) return false
    return encodeDraft(text, files, replyTo, citations, issue) === draft ||
      (!replyTo && encodeDraft(text, files, null, citations, issue) === draft)
  } catch { return false }
}

// Settings, driver identity, approvals and workspace mutations are validated
// by the same desktop services on both systems.
export function windowsWorkspace(workspace, enabled, quick) {
  let reads = 0, closed = false, search
  async function inspectProject(request) {
    const { type, projectId, requestId, path } = request
    const git = type === 'gitPreview', suggest = type === 'suggestFiles'
    const denied = { requestId, ok: false, error: git ? '无法查看此项目的 Git 差异。'
      : '无法预览此项。请检查文件类型、大小、目录位置和插件权限。' }
    if (reads >= DESKTOP.work.maxParallelReads || Object.keys(request).length !== (git ? 3 : suggest ? 5 : 4) ||
        ![projectId, requestId].every(id => typeof id === 'string' && id.length <= DESKTOP.work.maxRequestIdChars &&
          /^[A-Za-z0-9_.:-]+$/.test(id)) || (!git && !suggest && typeof path !== 'string')) return denied
    function current() {
      if (closed || !enabled(workWindow) || !enabled(git ? workDetails : suggest ? workAttachments : workFiles)) throw new Error()
      // A live snapshot revalidates the stored device/inode and all protected
      // roots. Never take an absolute directory or a binding from the renderer.
      const state = workspace.handle({ type: 'snapshot', requestId }).state
      const thread = !git && state.threads.find(t => t.id === projectId && t.worktreePath)
      if (thread) {
        if (thread.worktreeUnavailable || thread.worktreeCleaned || state.projects.find(p => p.id === thread.projectId)?.unavailable) throw new Error()
        return thread.worktreePath
      }
      const item = state.projects.find(row => row.id === projectId)
      if (!item || item.scratch || item.unavailable) throw new Error()
      return item.path
    }
    reads++
    try {
      const policy = { protectedRoots: [] }
      const binding = bindProject(current(), policy)
      if (binding.path !== current()) throw new Error()
      if (suggest) {
        search?.abort()
        search = new AbortController()
      }
      const data = suggest ? { data: await attachmentSuggestions(binding.path, request, search.signal) }
        : git ? { text: await (await import('./git.js')).gitPreview(binding.path) }
        : await preview(binding, path, type === 'readFile')
      if (current() !== binding.path || !validateProject(binding, policy)) throw new Error()
      const reply = { requestId, ok: true, ...data }
      return Buffer.byteLength(JSON.stringify(reply)) <= DESKTOP.work.maxResponseBytes ? reply : denied
    } catch { return denied }
    finally { reads-- }
  }
  function project(reply) {
    const state = reply.state
    if (state) {
      state.supportsWorktrees = enabled(workDetails)
      if (!enabled(workDetails)) delete state.details
    }
    return reply
  }
  return {
    handle(request) {
      if (['listFiles', 'readFile', 'gitPreview', 'suggestFiles'].includes(request.type)) return inspectProject(request)
      if (!enabled(workWindow) || !commands.has(request.type) ||
          ((['loadRefs','listWorktrees','cleanWorktrees','setWorkspace','switchBranch','threadDetails'].includes(request.type) ||
            'deleteWorktree' in request) && !enabled(workDetails)) ||
          ('draft' in request && !safeDraft(request.draft, enabled)) ||
          (request.type === 'stopBackground' && !enabled(workBackground)) ||
          (request.type === 'setNotice' && !enabled(workNotice))) {
        return { requestId: request.requestId, ok: false, error: '此功能在当前工作台不可用或未获授权。' }
      }
      if (request.type === 'quickDecision' && quick) return quick.handle(request)
      const reply = workspace.handle(request)
      return reply instanceof Promise ? reply.then(value => project(value)) : project(reply)
    },
    subscribe(send) {
      workspace.subscribe(value => send(enabled(workWindow) ? project(value) : { type: 'disconnected' }))
    },
    close() { closed = true; search?.abort(); return workspace.close() },
  }
}

// Codex can call the WebView2 tool directly. Other drivers use the shared CLI.
// Codex discovery, launch, session management and MCP stay in workRunner.
export function createQuickDecisions(home, enabled) {
  return quickDecisions(home, () => enabled(workWindow) && enabled(workAutomation) && enabled(workBrowser))
}

export function withWindowsTools(runner, enabled, broker, quick) {
  const run = runner.run
  runner.run = async options => {
    const allowed = () => enabled(workAutomation) && enabled(workBrowser) &&
      enabled(windowsCodexPlugin) && options.canApprove()
    const quickBrowser = broker && quick?.requested && !options.wake && options.canApprove?.()
      ? browserDecisions(options, quick) : undefined
    const turn = quickBrowser ? { ...options, quickBrowser } : options
    const browserTool = broker && options.provider === 'codex' && allowed()
      ? (await import('./browser-tool.js')).browserTool(broker, turn, allowed) : undefined
    try {
      return await run({ ...turn, browserTool })
    } finally { browserTool?.close() }
  }
  return runner
}
