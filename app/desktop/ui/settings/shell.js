import { dismissOnBackdrop, showDialog } from '../dialog.js'
// One native-panel settings sheet. Each page contributes only the panes it can actually serve.
// Navigation and keyboard behavior follow T3 Code's SettingsSidebarNav.
const paths = {
  search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  general: '<path d="M3 7h4m6 0h8M3 17h8m6 0h4"/><circle cx="10" cy="7" r="3"/><circle cx="14" cy="17" r="3"/>',
  appearance: '<path d="M12 22a10 10 0 1 1 10-10c0 3-2 4-4.5 4H14a2 2 0 0 0-2 3c1 1 2 3 0 3Z"/><circle cx="6" cy="12" r=".7"/><circle cx="9" cy="7" r=".7"/><circle cx="14" cy="6" r=".7"/><circle cx="18" cy="10" r=".7"/>',
  chat: '<path d="M21 15a3 3 0 0 1-3 3H7l-4 3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3ZM7 8h10M7 13h6"/>',
  providers: '<rect x="3" y="7" width="18" height="14" rx="4"/><path d="M12 7V3H8M8 12v3m8-3v3M3 14H1m22 0h-2"/>',
  mcp: '<path d="M9 6v7m6-7v7M6 10h12v4a6 6 0 0 1-12 0v-4ZM12 20v2M9 2v4M15 2v4"/>',
  cua: '<rect x="3" y="4" width="18" height="12" rx="2.2"/><path d="M8 20h8M12 16v4"/><path d="m10.5 8 4.8 2.4-2.1.7-.7 2.1Z"/>',
  quickDecision: '<path d="M13.5 2 4 14h7l-.5 8L20 10h-7Z"/>',
  worktrees: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M6 8v8M6 9c0 5 12 1 12 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
}
const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24">' + paths[name] + '</svg>'
const sections = [
  ['general', '通用', '鱼鱼提醒 工作通知 待我处理 结束'],
  ['appearance', '外观', '主题 皮肤 背景 壁纸 图片 深色 浅色 系统 配色 透明度 玻璃 模糊 遮罩 材质 导入 导出'],
  ['chat', '聊天', '插话 运行中 按键 Enter 发送 排队 下一轮'],
  ['providers', '智能体提供方', '智能体 Codex Antigravity agy Cursor Grok DSH DeepSeek CLI 登录 认证 账号 模型 环境变量 启动参数 运行环境 用量 配额 后台检查 CODEX_HOME API 密钥'],
  ['mcp', 'MCP 服务', '工具 接入 外部连接 HTTP stdio Google 导入 JSON'],
  ['cua', '桌面操控', 'Cua cua-driver 桌面 辅助功能 录屏 无障碍 自动化'],
  ['quickDecision', '快速决策', '内嵌浏览器 网页自动化 本地模型 Turion Jev CPU GPU Metal Vulkan Apple Silicon 显卡 推理设备 闲置 卸载 休眠 预加载 Hugging Face 下载 安装 开启 启用'],
  ['worktrees', '工作树', 'Git Worktree 清理 分支 项目 目录'],
]

export function createSettingsShell({ dialog, entry, beforeOpen, afterClose, onSelect }) {
  dialog.classList.add('fish-preferences')
  dialog.setAttribute('aria-labelledby', 'settingsTitle')
  const panes = Array.from(dialog.children)
  const layout = document.createElement('div')
  layout.className = 'prefs-layout'
  layout.innerHTML = `<aside class="prefs-sidebar">
    <label class="prefs-search">${icon('search')}<input type="search" placeholder="搜索" aria-label="搜索设置" aria-keyshortcuts="/" autocomplete="off"><kbd>/</kbd></label>
    <nav aria-label="设置分类"></nav><div class="prefs-none" hidden>没有匹配的设置</div>
  </aside><div class="prefs-content">
    <div class="prefs-title"><span>设置</span><span>/</span><strong id="settingsTitle"></strong>
      <button type="button" id="closeSettings" aria-label="关闭设置" title="关闭设置（Esc）" autofocus>${icon('close')}</button>
    </div>
    <div class="prefs-body"></div>
  </div>`
  const find = selector => layout.querySelector(selector)
  const nav = find('nav'), search = find('input'), close = find('#closeSettings')
  const items = []
  for (const [id, name, keywords] of sections) {
    const pane = panes.find(p => p.dataset.panel === id)
    if (!pane) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.setting = id
    button.innerHTML = icon(id) + '<span>' + name + '</span>'
    button.onclick = () => select(id)
    if (id === 'providers' || id === 'worktrees') {
      const group = document.createElement('small')
      group.textContent = id === 'providers' ? '智能体' : '代码'
      nav.append(group)
    }
    nav.append(button)
    pane.hidden = true
    find('.prefs-body').append(pane)
    items.push({ id, name, button, pane, keywords: (name + ' ' + keywords).toLowerCase() })
  }
  dialog.append(layout)
  let selected, results = [], cursor = -1
  const available = item => item.pane.dataset.available === 'true'
  function highlight(index) {
    cursor = index
    for (const item of items) item.button.classList.toggle('focused', results[cursor] === item)
    results[cursor]?.button.scrollIntoView({ block: 'nearest' })
  }
  function filter() {
    const query = search.value.trim().toLowerCase()
    results = items.filter(item => available(item) && item.keywords.includes(query))
    for (const item of items) item.button.hidden = !results.includes(item)
    find('.prefs-none').hidden = results.length > 0
    highlight(query && results.length ? 0 : -1)
  }
  function select(id) {
    const next = items.find(item => item.id === id && available(item)) || items.find(available)
    if (!next) return
    const changed = selected !== next
    selected = next
    for (const item of items) {
      item.pane.hidden = item !== next
      if (item === next) item.button.setAttribute('aria-current', 'page')
      else item.button.removeAttribute('aria-current')
    }
    find('#settingsTitle').textContent = next.name
    const query = search.value.trim()
    search.value = ''
    filter()
    if (changed || query) {
      next.pane.dispatchEvent(new CustomEvent('settings-selected', { detail: query }))
      onSelect?.(next.id)
    }
  }
  function sync() {
    entry.hidden = !items.some(available)
    if (!dialog.open) return
    if (entry.hidden) dismiss()
    else if (!selected || !available(selected)) select()
    else filter()
  }
  function open(id) {
    if (dialog.open) return select(id)
    if (!items.some(available) || document.querySelector('dialog:modal')) return
    beforeOpen?.()
    selected = null
    showDialog(dialog, entry)
    select(id)
    close.focus({ preventScroll: true })
  }
  entry.addEventListener('click', () => open())
  dialog.addEventListener('settings-update', sync)
  function dismiss() {
    dialog.close()
    selected = null
    if (afterClose) afterClose()
    else entry.focus({ preventScroll: true })
  }
  dialog.addEventListener('pointerdown', event => {
    const menu = find('details[data-prefs-menu][open]')
    if (menu && !menu.contains(event.target)) menu.open = false
  }, true)
  dismissOnBackdrop(dialog, dismiss)
  close.onclick = dismiss
  search.oninput = filter
  document.addEventListener('keydown', event => {
    if (!dialog.open) {
      if (event.metaKey && !event.ctrlKey && !event.repeat &&
          (event.key === ',' || (event.altKey && event.code === 'KeyA'))) {
        event.preventDefault()
        open(event.altKey ? 'appearance' : undefined)
      }
      return
    }
    if (event.target.closest?.('.cf-dropdown-trigger') && ['Enter',' ','ArrowDown','ArrowUp'].includes(event.key)) return
    event.stopImmediatePropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      const menu = find('details[data-prefs-menu][open]')
      if (menu) { menu.open = false; menu.querySelector('summary').focus() }
      else if (search.value) { search.value = ''; filter() }
      else dismiss()
    } else if (event.key === '/' && !event.composedPath().some(el => el.matches?.('input, textarea, [contenteditable]'))) {
      event.preventDefault()
      search.focus()
    } else if (event.target === search && results.length) {
      if (event.key === 'Enter') {
        event.preventDefault()
        select(results[Math.max(0, cursor)].id)
        selected.button.focus()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        highlight(event.key === 'ArrowDown' ? (cursor + 1) % results.length : (cursor <= 0 ? results.length : cursor) - 1)
      }
    }
  }, true)
  sync()
  return { sync, open }
}
