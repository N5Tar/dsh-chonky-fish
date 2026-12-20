import { installAutomation } from './browser-automation.js'
import { copyText } from '../../desktop/ui/work/markdown/actions.js'

const menuLabels = {
  browser: '浏览器', terminal: '终端', files: '文件', keep: '保持打开', copy: '复制路径',
  duplicate: '复制标签页', rename: '重命名', close: '关闭', selected: '关闭选中的标签页',
  others: '关闭其他标签页', right: '关闭右侧标签页', all: '全部关闭',
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}

// The page's viewport tracker hides native overlays for this same listbox.
export function showInspectorMenu({ items, disabled = [], x, y }, labels = menuLabels) {
  return new Promise(resolve => {
    const menu = element('div', 'cf-dropdown-menu is-open win-inspector-menu')
    menu.setAttribute('role', 'listbox')
    menu.popover = 'auto'
    let choice = ''
    for (const id of items) {
      if (!Object.hasOwn(labels, id)) continue
      const button = element('button', 'cf-dropdown-option', labels[id])
      button.type = 'button'
      button.setAttribute('role', 'option')
      button.disabled = disabled.includes(id)
      button.onclick = () => { choice = id; menu.hidePopover() }
      menu.append(button)
    }
    const enabled = [...menu.querySelectorAll('button:enabled')]
    if (!enabled.length) return resolve('')
    menu.onkeydown = event => {
      event.stopPropagation()
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      const index = (enabled.indexOf(document.activeElement) + offset + enabled.length) % enabled.length
      enabled[event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : index].focus()
    }
    menu.ontoggle = event => {
      if (event.newState !== 'closed') return
      menu.remove()
      resolve(choice)
    }
    document.body.append(menu)
    menu.showPopover()
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px'
    enabled[0].focus({ preventScroll: true })
  })
}

const nativePath = path => path.replace(/^\/(?=[a-z]:\/)/i, '').replaceAll('/', '\\')
const denied = () => new Error('只能预览当前项目内可读取的文件和文件夹。')

// Native paths are never submitted to the worker. It rechecks the project
// binding and Win32 handles independently for every relative path request.
function relativePath(root, href) {
  if (typeof href !== 'string' || !/^file:\/\/\/[a-z]:\//i.test(href) || /[\\\x00-\x1f\x7f]|%2f|%5c/i.test(href)) throw denied()
  const url = new URL(href)
  const path = decodeURIComponent(url.pathname).replace(/\/$/, '')
  if (url.host || url.search || !/^\/[a-z]:\//i.test(root) ||
      root.toLowerCase() !== path.slice(0, root.length).toLowerCase() ||
      (path.length > root.length && path[root.length] !== '/')) throw denied()
  const relative = path.slice(root.length + 1)
  if (relative && relative.split('/').some(part => !part || part === '.' || part === '..' || /[:\\\x00-\x1f\x7f]/.test(part))) throw denied()
  return relative
}

function fileHandler(request, getState) {
  function current() {
    // The original work page updates this with workspacePath(project, thread)
    // before mounting a new inspector. Never infer a project from a link.
    const cwd = document.getElementById('directory')?.title
    const state = getState()
    const project = state?.projects?.find(item => !item.scratch && !item.unavailable && item.path === cwd)
    if (project) return project
    const thread = state?.threads?.find(t => t.worktreePath === cwd && !t.worktreeUnavailable && !t.worktreeCleaned)
    if (!thread) throw denied()
    return { path:cwd, id:thread.id }
  }
  return async function postMessage({ action, href, page = 1 }) {
    const local = async input => (await request('local', { input })).data
    if (action === 'chooseFile') {
      const mode = await showInspectorMenu({ items:['file','folder'], x:window.innerWidth - 200, y:90 }, {file:'打开文件',folder:'打开文件夹'})
      return mode ? local({action:'choose',folder:mode === 'folder'}) : ''
    }
    if (!['list','read'].includes(action)) throw denied()
    const preview = async () => {
      const project = current()
      const projectId = project.id
      const list = async url => {
        if (current().id !== projectId) throw denied()
        const { entries } = await request('listFiles', { projectId, path: relativePath(project.path, url) })
        if (current().id !== projectId) throw denied()
        return { kind: 'directory', entries }
      }
      if (action === 'list') return list(href)
      if (action !== 'read') throw denied()
      const path = relativePath(project.path, href)
      if (!path || new URL(href).pathname.endsWith('/')) return list(href)
      try {
        const { text, kind, data } = await request('readFile', { projectId, path })
        if (current().id !== projectId) throw denied()
        if (kind === 'document') return local({action:'document',data,page})
        return kind ? { kind, data } : { kind: 'text', text }
      } catch (error) {
        // Links to directories can omit the trailing slash.
        return list(href).catch(() => { throw error })
      }
    }
    return preview().catch(() => local({action:'selected',href,page}))
  }
}

const sources = '#messages,#agentFeed,#changes,#approvals,#issuePage .issue-note .chat-markdown,dialog.issue-dialog .chat-markdown'

function installLinks(files, browser, request) {
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href],button[data-preview-href],button[data-external-href],code[data-win-preview]')
    if (!link || link.target || link.hasAttribute('download')) return
    const external = link.matches('#inspector button[data-external-href]')
    if (!external && !link.closest(sources)) return
    const href = external ? link.dataset.externalHref : link.dataset.previewHref || link.dataset.winPreview || link.getAttribute('href')
    const file = /^file:\/\/\//i.test(href)
    if (!file && !/^https?:\/\//i.test(href)) return
    event.preventDefault()
    if (!event.isTrusted || event.button !== 0 || !(file ? files : browser)) return
    if (external) {
      request('local', { input: file ? { action:'reveal', href } : { action:'external', url:href } })
        .catch(error => { link.title = error.message })
    } else window.openWorkPreview?.(href, Number(link.dataset.line) || 0)
  }, true)
  if (!files) return
  // The work page already renders file:///C:/... and relative Markdown links.
  // Win32 paths in inline code are left as code by the POSIX Markdown parser.
  function decorate(code) {
    const value = code.textContent
    if (code.closest('pre') || !/^[a-z]:[\\/]/i.test(value) || /[\x00-\x1f\x7f]/.test(value)) {
      delete code.dataset.winPreview
      return
    }
    const url = new URL('file:///')
    const line = /#L\d+(?:C\d+)?(?:-L?\d+)?$/i.exec(value)
    url.pathname = (line ? value.slice(0, line.index) : value).replaceAll('\\', '/').replaceAll('%', '%25')
    if (line) url.hash = line[0]
    code.dataset.winPreview = url.href
  }
  const observer = new MutationObserver(records => {
    for (const { target, addedNodes } of records) {
      const code = (target.nodeType === Node.TEXT_NODE ? target.parentElement : target)?.closest('code')
      if (code) decorate(code)
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (node.matches('code')) decorate(node)
        node.querySelectorAll('code').forEach(decorate)
      }
    }
  })
  for (const root of document.querySelectorAll('#messages,#agentFeed,#changes,#approvals')) {
    observer.observe(root, { childList: true, subtree: true, characterData: true })
  }
}

function installShortcuts() {
  const inspector = document.getElementById('inspector')
  const field = () => inspector.querySelector('.web-address input')
  const blocked = () => inspector.hidden || document.querySelector(
    'dialog:modal,body.show-nav,.win-inspector-menu,#modelMenu:not([hidden]),#branchMenu:not([hidden]),#workspaceMenu:not([hidden]),.dt-menu,.sidebar-popup:not([hidden])')
  function focusAddress() {
    const address = field()
    if (!address) return
    address.focus()
    address.select()
  }
  // Route key presses from the native, unprivileged browser to the owning
  // inspector. Keep the work page's handling of selection and close actions.
  window.windowsBrowserShortcut = key => {
    if (blocked() || !field()) return
    if (key === 'l') focusAddress()
    else if (key === 't' || key === 'w') {
      field().dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true }))
    }
  }
  window.addEventListener('keydown', event => {
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.defaultPrevented ||
        event.repeat || event.isComposing || event.keyCode === 229 || blocked()) return
    const key = event.key.toLowerCase()
    if (key === 'l' && field()) {
      event.preventDefault()
      focusAddress()
    } else if (key === 't' || (key === 'w' && inspector.contains(event.target))) {
      Object.defineProperties(event, { metaKey: { value: true }, ctrlKey: { value: false } })
    }
  }, true)
  function label(button, key) {
    if (!button) return
    button.setAttribute('aria-keyshortcuts', 'Control+' + key)
    button.title = button.getAttribute('aria-label') + ' (Ctrl+' + key + ')'
  }
  const labels = new MutationObserver(() => {
    label(inspector.querySelector('#inspectorTabs [data-action=new]'), 'T')
    for (const button of inspector.querySelectorAll('.inspector-tab[data-active=false] .tab-close[aria-keyshortcuts]')) {
      button.removeAttribute('aria-keyshortcuts')
      button.title = button.getAttribute('aria-label')
    }
    label(inspector.querySelector('.inspector-tab[data-active=true] .tab-close'), 'W')
    label(field(), 'L')
  })
  for (const id of ['inspectorTabs', 'inspectorActions']) labels.observe(document.getElementById(id), {
    childList: true, subtree: true, attributes: true, attributeFilter: ['data-active', 'aria-label'],
  })
}

export function createInspectorAdapter({ request: send, getState, grants, webview }) {
  async function request(type, fields) {
    const reply = await send(type, fields)
    if (reply.ok === false) throw new Error(reply.error || '无法完成此操作。')
    return reply
  }
  const files = grants.includes('work.files')
  const browser = grants.includes('work.browser')
  installLinks(files, browser, request)
  if (files || browser) installShortcuts()
  const handlers = {
    workTabMenu: { async postMessage(body) {
      const choice = await showInspectorMenu(body)
      if (choice === 'copy' && files) await copyText(nativePath(body.path))
      return choice
    } },
  }
  if (files) {
    const postMessage = fileHandler(request, getState)
    handlers.workFiles = { postMessage, async thumbnail(href) {
      const result = await postMessage({action:'read', href})
      if (result.kind !== 'image') throw denied()
      return result.data
    } }
  }
  if (browser && grants.includes('work.browser.automation')) {
    handlers.workBrowser = handlers.workAutomation = installAutomation(request, webview)
  } else if (browser) handlers.workBrowser = { async postMessage({ action, tab, url, x, y, width, height, viewportWidth, viewportHeight }) {
    switch (action) {
      case 'show': return request('browser', { action, tab, url, x, y, width, height, viewportWidth, viewportHeight })
      case 'navigate': return request('browser', { action, tab, url })
      case 'back': case 'forward': case 'reload': case 'stop': case 'hide': case 'close':
        return request('browser', { action, tab })
      default: throw new Error('此浏览器操作不可用。')
    }
  } }
  return handlers
}
