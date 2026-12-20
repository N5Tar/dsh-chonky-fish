// Keep the existing React settings panel, including model editing and project
// overrides. The Windows host enforces the allowed operations independently.
function adaptProviders(enabled) {
  const pane = document.querySelector('#workSettings [data-panel="providers"]')
  const unavailable = [
    '.pr-new', '.pr-head [aria-label="添加提供方"]',
    '.pr-account .pr-actions button', '[aria-label="用量访问"]', '.pr-advanced input',
    '.pr-detail > section:not(.pr-models) :is(input, select, button)',
    '.tg :is(input, select, button)',
  ].join(',')
  new MutationObserver(() => {
    for (const control of pane.querySelectorAll(unavailable)) {
      if (!control.disabled) control.disabled = true
      control.title = 'Windows 工作台仅支持本机 Codex 的显示和模型设置。'
    }
    const account = pane.querySelector('.pr-account')
    if (account && !account.querySelector('[data-windows-permissions]')) {
      const note = document.createElement('small')
      note.dataset.windowsPermissions = ''
      note.textContent = enabled
        ? '使用本机 Codex 登录，只读运行。任务可能联网并读取项目外的文件。请在 CLI 中管理账号。'
        : '此处的开关只控制模型选择，执行器权限由插件管理控制。'
      account.append(note)
    }
  }).observe(pane, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
}

const unavailableDetails = {
  openIn: '打开方式', terminal: '终端', scripts: '项目脚本', gitActions: 'Git 操作', servers: '服务器', usage: '用量',
}
const displayOptions = ['environment', 'branch', 'changes', 'agents', 'context']
const threadId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

function detailPreferences() {
  const storageKey = 'WorkThreadDetails'
  function normalize(value) {
    const hidden = displayOptions.filter(key => Array.isArray(value?.hidden) && value.hidden.includes(key))
    const result = { hidden: [...Object.keys(unavailableDetails), ...hidden] }
    for (const [key, closed] of Object.entries(value ?? {})) {
      if (threadId.test(key) && closed === true) result[key] = true
    }
    return result
  }
  let settings
  try { settings = normalize(JSON.parse(localStorage.getItem(storageKey))) }
  catch { settings = normalize() }

  // The panel updates its own copy synchronously before calling save, including
  // on "恢复默认显示项". Always keep unsupported rows out of that copy too.
  const prefs = {
    editors: [],
    get settings() { return settings },
    set settings(next) { settings = normalize(next) },
  }
  return {
    async postMessage({ action, key, value }) {
      if (action === 'settings') return prefs
      const valid = key === 'hidden'
        ? Array.isArray(value) && value.every(item => displayOptions.includes(item) || Object.hasOwn(unavailableDetails, item))
        : typeof key === 'string' && threadId.test(key) && typeof value === 'boolean'
      if (action !== 'save' || !valid) throw new Error('此操作在 Windows 工作台不可用。')
      prefs.settings = { ...settings, [key]: value }
      localStorage.setItem(storageKey, JSON.stringify(settings))
      return true
    },
  }
}

export function installWindowsSettings(grants) {
  adaptProviders(grants.includes('work.codex'))
  if (!grants.includes('work.details')) return
  const details = document.getElementById('threadDetails')
  new MutationObserver(() => {
    const folder = details.querySelector('.dt-environment .dt-row > button + button')
    if (folder) {
      folder.disabled = true
      folder.title = '右键点击工作目录可复制完整路径'
    }
  }).observe(details, { childList: true, subtree: true })

  // The details context menu and patch dialog are portals directly under body.
  new MutationObserver(records => {
    for (const { addedNodes } of records) for (const node of addedNodes) {
      if (node.matches?.('.dt-menu')) {
        for (const item of node.querySelectorAll('[role="menuitemcheckbox"]')) {
          if (Object.values(unavailableDetails).includes(item.textContent.trim())) {
            item.disabled = true
            item.title = '此项在 Windows 工作台不可用。'
          }
        }
      } else if (node.matches?.('.dt-dialog')) {
        for (const control of node.querySelectorAll('[aria-label="对比基准"]')) {
          control.disabled = true
          control.title = '仅支持对比 HEAD，显示已跟踪文件的改动。'
        }
      }
    }
  }).observe(document.body, { childList: true })
  return detailPreferences()
}
