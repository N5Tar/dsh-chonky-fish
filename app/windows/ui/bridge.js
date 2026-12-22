import { createInspectorAdapter, showInspectorMenu } from './inspector-adapter.js'
import { installWindowsSettings } from './settings-adapter.js'

// The document is served from an isolated WebView2 profile. No work ports are
// registered in the companion window, a preview frame or a browser tab.
const webview = window.chrome.webview
const { grants, smoke } = window.windowsWorkbench
delete window.windowsWorkbench
const pending = new Map()
let latest, loaded = false, disconnected = false

function request(type, fields) {
  if (disconnected) return Promise.reject(new Error('工作台连接已断开'))
  const requestId = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject })
    try { webview.postMessage({ ...fields, type, requestId }) }
    catch (e) { pending.delete(requestId); reject(e) }
  })
}

function selection({ projectId, threadId }) {
  const id = value => typeof value === 'string' && /^[a-z0-9_.:-]+$/i.test(value) ? value : null
  return { projectId: id(projectId), threadId: id(threadId) }
}
try { window.initialWorkSelection = selection(JSON.parse(localStorage.getItem('selection') || '{}')) }
catch { /* The page can still open the default project if storage is unavailable. */ }

function postMessage(message) {
  if (message.type === 'rememberSelection') {
    localStorage.setItem('selection', JSON.stringify(selection(message)))
    return
  }
  webview.postMessage(message)
}

const ports = { ...window.webkit?.messageHandlers, work: { postMessage } }
window.webkit = { messageHandlers: ports }
Object.assign(ports, createInspectorAdapter({ request, getState: () => latest, grants, webview }))
ports.workThreadMenu = {
  postMessage: ({ x, y }) => showInspectorMenu({ items: ['rename'], disabled: [], x, y }, { rename: '重命名' }),
}
function nativePort(type) {
  return { async postMessage(input) {
    const reply = await request(type, { input })
    if (!reply.ok) throw new Error(reply.error)
    return reply.data
  } }
}
if (grants.includes('work.terminal')) ports.workTerminal = nativePort('terminal')
if (grants.includes('work.visual')) ports.workVisual = nativePort('visual')
if (grants.includes('work.attachments')) {
  const picker = nativePort('attachment')
  ports.workAttachments = { async postMessage(input) {
    if (input.action === 'pick') {
      const { left, bottom } = document.getElementById('attach').getBoundingClientRect()
      const choice = await showInspectorMenu({ items: ['file', 'folder'], x: left, y: bottom },
        { file: '添加文件', folder: '添加文件夹' })
      return choice ? picker.postMessage({ action: 'pick', folder: choice === 'folder' }) : []
    }
    if (input.action !== 'suggest') return picker.postMessage(input)
    const project = latest?.projects.find(p => !p.scratch && !p.unavailable && p.path === input.root)
    const source = project || latest?.threads.find(t => t.worktreePath === input.root && !t.worktreeUnavailable && !t.worktreeCleaned)
    if (!source) return []
    const reply = await request('suggestFiles', { projectId: source.id, trigger: input.trigger, query: input.query })
    if (!reply.ok) throw new Error(reply.error)
    return reply.data
  } }
}
if (grants.includes('work.cua')) ports.workCua = nativePort('cua')
if (grants.includes('work.dictation')) ports.workDictation = nativePort('dictation')
if (grants.includes('work.mcp')) ports.workMcp = nativePort('mcp')
if (grants.includes('work.browser.automation')) {
  ports.workQuickDecision = { async postMessage({ action, mode, idleMinutes, parallelism }) {
    const reply = await request('quickDecision', { action, mode, idleMinutes, parallelism })
    if (!reply.ok || !reply.quickDecision) throw new Error(reply.error || '无法读取快速决策状态。')
    return reply.quickDecision
  } }
}
const details = installWindowsSettings(grants, nativePort('local'))
if (grants.includes('work.details')) ports.workDetails = details

// The workbench resolves Markdown links as absolute POSIX paths. Keep drive
// letters for display/preview, while the host still uses native paths and IDs.
function displayPath(path) {
  return /^[a-z]:[\\/]/i.test(path) ? '/' + path.replaceAll('\\', '/') : path
}
function prepare(state) {
  for (const project of state.projects ?? []) project.path = displayPath(project.path)
  for (const thread of state.threads ?? []) {
    if (thread.worktreePath) thread.worktreePath = displayPath(thread.worktreePath)
  }
  latest = state
}

webview.addEventListener('message', async ({ data }) => {
  if (data.type === 'speech') return window.workSpeechEvent?.(data)
  if (data.type === 'terminalOutput') return window.workTerminalOutput?.(data.tab, data.chunk)
  if (data.type === 'browser' || data.type === 'appearance') return
  if (data.type === 'flush') {
    try {
      if (await window.flushWorkDrafts()) webview.postMessage({ type: 'flushed' })
      else webview.postMessage({ type: 'flushFailed' })
    } catch { webview.postMessage({ type: 'flushFailed' }) }
    return
  }
  if (data.type === 'browserShortcut') return window.windowsBrowserShortcut?.(data.key)
  if (data.type === 'browserChanged') {
    const { type, ...change } = data
    window.workBrowserChanged?.(change)
    return
  }
  if (data.type === 'disconnected') {
    disconnected = true
    for (const task of pending.values()) task.reject(new Error('工作台连接已断开'))
    pending.clear()
  }
  const task = pending.get(data.requestId)
  if (task) {
    pending.delete(data.requestId)
    task.resolve(data)
    return
  }
  if (data.state) {
    if (data.ok) disconnected = false
    prepare(data.state)
  }
  window.receiveWork(data)
  if (!loaded && data.ok && data.state) {
    loaded = true
    webview.postMessage({ type: 'loaded' })
  }
})

if (smoke) {
  const report = error => webview.postMessage({ type: 'pageError', message: String(error).slice(0, 300) })
  window.addEventListener('error', e => report(e.message))
  window.addEventListener('unhandledrejection', e => report(e.reason))
}

// Only translate shortcuts handled by the workbench. Preserve Windows editing,
// IME composition, and the distinct Ctrl+Enter queue action.
window.addEventListener('keydown', e => {
  if (e.metaKey || e.isComposing || e.keyCode === 229 || e.getModifierState('AltGraph')) return
  if (e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.shiftKey && ['draft', 'citedDraft'].includes(e.target.id)) {
    Object.defineProperties(e, { metaKey: { value: true }, altKey: { value: false } })
    return
  }
  if (!e.ctrlKey || e.target?.closest?.('.terminal-panel')) return
  const draftPaste = e.shiftKey && e.code === 'KeyV' && e.target?.id === 'draft'
  if (['KeyN', 'KeyO', 'KeyS'].includes(e.code) || (e.shiftKey && ['KeyB', 'KeyD', 'KeyG', 'KeyL', 'KeyX', 'Enter'].includes(e.code))
    || draftPaste || (document.getElementById('newThreadPicker').open && /^(KeyP|Digit[1-9])$/.test(e.code))) {
    Object.defineProperties(e, { metaKey: { value: true }, ctrlKey: { value: false } })
  }
}, true)

const send = document.getElementById('send')
send.addEventListener('click', event => {
  if (event.ctrlKey) Object.defineProperty(event, 'metaKey', { value: true })
}, true)
new MutationObserver(() => {
  if (send.title.includes('⌘')) send.title = send.title.replace('⌘Enter', 'Alt+Enter').replace('⌘点击', 'Ctrl+点击')
}).observe(send, { attributes: true, attributeFilter: ['title'] })
document.querySelector('#followUpSetting small').textContent = 'Alt+Enter 使用另一种方式'
for (const input of document.querySelectorAll('textarea[aria-description*="⌘"]')) {
  input.setAttribute('aria-description', input.getAttribute('aria-description').replace('⌘ ', 'Ctrl+'))
}

const shortcuts = value => value.replace(/[⌥⇧⌘]+/g, symbols =>
  'Ctrl+' + (symbols.includes('⇧') ? 'Shift+' : '') + (symbols.includes('⌥') ? 'Alt+' : ''))
for (const button of document.querySelectorAll('#new,#quickNew,#draftScratch,#toggleDetails,#sidebarBranch')) {
  button.title = shortcuts(button.title)
  if (button.hasAttribute('aria-keyshortcuts'))
    button.setAttribute('aria-keyshortcuts', button.getAttribute('aria-keyshortcuts').replaceAll('Meta+', 'Control+'))
}
// The workbench's own full-access label now describes the Windows CLI too.
const picker = document.getElementById('newThreadPicker')
new MutationObserver(() => {
  for (const label of picker.querySelectorAll('.new-thread-shortcut')) {
    if (label.textContent.includes('⌘')) label.textContent = shortcuts(label.textContent)
  }
  for (const button of picker.querySelectorAll('button[title*="⇧⌘P"]')) button.title = shortcuts(button.title)
}).observe(picker, { childList: true, subtree: true })

const external = new MutationObserver(() => {
  for (const button of document.querySelectorAll('#inspector [data-external-href]')) {
    for (const [mac, win] of [['在访达中显示', '在资源管理器中显示']]) {
      if (button.title === mac) button.title = win
      if (button.getAttribute('aria-label') === mac) button.setAttribute('aria-label', win)
      if (button.textContent === mac) button.textContent = win
    }
  }
})
external.observe(document.getElementById('inspector'), { childList: true, subtree: true })
