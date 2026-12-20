import { drivers } from '../../desktop/work/drivers.js'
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

const ports = { work: { postMessage } }
window.webkit = { messageHandlers: ports }
Object.assign(ports, createInspectorAdapter({ request, getState: () => latest, grants }))
ports.workThreadMenu = {
  postMessage: ({ x, y }) => showInspectorMenu({ items: ['rename'], disabled: [], x, y }, { rename: '重命名' }),
}
const details = installWindowsSettings(grants)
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
  delete state.textGeneration
  delete state.providerRefreshSeconds
  state.providers ??= {}
  for (const id of Object.keys(drivers)) {
    if (id !== 'codex') state.providers[id] = { available: false, disabled: true, enabled: false }
  }
  latest = state
}

webview.addEventListener('message', async ({ data }) => {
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
  if (!e.ctrlKey) return
  if (['KeyN', 'KeyS'].includes(e.code) || (e.shiftKey && ['KeyB', 'Enter'].includes(e.code))
    || (document.getElementById('newThreadPicker').open && /^(KeyP|Digit[1-9])$/.test(e.code))) {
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
for (const button of document.querySelectorAll('#new,#quickNew,#draftScratch,#toggleDetails')) {
  button.title = shortcuts(button.title)
  if (button.hasAttribute('aria-keyshortcuts'))
    button.setAttribute('aria-keyshortcuts', button.getAttribute('aria-keyshortcuts').replaceAll('Meta+', 'Control+'))
}
const permission = document.getElementById('permission')
const controls = new MutationObserver(() => {
  if (permission.textContent.includes('全权限')) permission.textContent = '本机 CLI · 只读'
  if (permission.title.includes('无需逐次确认')) permission.title = grants.includes('work.codex')
    ? '使用本机 Codex 登录状态。只读模式可读取本机文件并联网，项目内容可能发送给模型。'
    : '仅在本机保存草稿。可在插件管理中启用只读 Codex 执行器。'
})
controls.observe(permission, { childList: true, attributes: true, attributeFilter: ['title'] })
const picker = document.getElementById('newThreadPicker')
new MutationObserver(() => {
  for (const label of picker.querySelectorAll('.new-thread-shortcut')) {
    if (label.textContent.includes('⌘')) label.textContent = shortcuts(label.textContent)
  }
  for (const button of picker.querySelectorAll('button[title*="⇧⌘P"]')) button.title = shortcuts(button.title)
}).observe(picker, { childList: true, subtree: true })

const external = new MutationObserver(() => {
  for (const button of document.querySelectorAll('#inspector [data-external-href]')) {
    for (const [mac, win] of [['在访达中显示', '复制文件路径'], ['在默认浏览器中打开', '复制网页地址']]) {
      if (button.title === mac) button.title = win
      if (button.getAttribute('aria-label') === mac) button.setAttribute('aria-label', win)
      if (button.textContent === mac) button.textContent = win
    }
  }
})
external.observe(document.getElementById('inspector'), { childList: true, subtree: true })
