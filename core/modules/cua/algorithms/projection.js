/**
 * Cua 桌面操控步骤投影纯算法（无 IO、无宿主依赖）。
 * 将 cua-driver / chonkyfish_cua 工具调用映射为工作台统一的 { kind: 'computer', title, summary, appId }。
 */

const text = value => typeof value === 'string' ? value.trim() : ''

const ACTION_LABELS = new Map(Object.entries({
  list_apps: '列出运行中的应用',
  list_windows: '列出窗口',
  get_window_state: '读取窗口状态',
  get_accessibility_tree: '读取无障碍树',
  screenshot: '截取窗口画面',
  take_screenshot: '截取窗口画面',
  launch_app: '启动应用',
  open_app: '启动应用',
  kill_app: '关闭应用',
  quit_app: '关闭应用',
  bring_to_front: '切换到前台',
  focus_window: '聚焦窗口',
  click: '点击界面元素',
  double_click: '双击界面元素',
  right_click: '右键点击',
  mouse_move: '移动指针',
  drag: '拖拽操作',
  scroll: '滚动视图',
  type_text: '输入文字',
  press_key: '按键',
  hotkey: '触发快捷键',
  wait: '等待界面更新',
}))

function safeAppIdentifier(value, maxLength) {
  const id = text(value)
  if (!id || id.length > maxLength) return undefined
  if (!/^[A-Za-z0-9._-]+$/.test(id) || !id.includes('.')) return undefined
  return id
}

function extractTargetHint(toolName, args) {
  if (!args || typeof args !== 'object') return ''
  if (toolName === 'hotkey') {
    const keys = Array.isArray(args.keys) ? args.keys.filter(k => typeof k === 'string' && k.trim()).join('+') : text(args.hotkey || args.keys)
    return keys ? ` ${keys}` : ''
  }
  if (toolName === 'press_key') {
    const key = text(args.key)
    return key ? ` ${key}` : ''
  }
  const label = text(args.element_label || args.label || args.target || args.window_title || args.title)
  if (label) {
    const clipped = label.length > 28 ? label.slice(0, 28) + '…' : label
    return `「${clipped}」`
  }
  return ''
}

export function isCuaServer(name, serverNames) {
  const normalized = text(name).toLowerCase()
  if (!normalized) return false
  return serverNames.includes(normalized)
}

export function projectCuaCall(item, previous, { serverNames, maxAppIdentifierChars = 128 } = {}) {
  const server = text(item?.server || item?.namespace).replace(/^mcp__|__$/g, '')
  const rawTool = text(item?.tool).replace(/^mcp__/, '')
  let serverPart = server
  let toolName = rawTool
  if (rawTool.includes('__')) {
    const [head, ...rest] = rawTool.split('__')
    if (!serverPart) serverPart = head
    toolName = rest.join('__')
  } else if (rawTool.includes('.')) {
    const [head, ...rest] = rawTool.split('.')
    if (!serverPart) serverPart = head
    toolName = rest.join('.')
  }
  if (!isCuaServer(serverPart, serverNames)) return undefined

  const args = item?.arguments && typeof item.arguments === 'object' ? item.arguments : {}
  const retained = previous?.kind === 'computer' ? previous : undefined
  const appId = safeAppIdentifier(args.bundle_id || args.bundleId || args.app_id || args.appId, maxAppIdentifierChars) || retained?.appId
  const title = text(args.app_name || args.appName || args.application || args.app) || retained?.title || '桌面操控'
  const baseAction = ACTION_LABELS.get(toolName) || (toolName ? `执行 ${toolName}` : '桌面操控')
  const hint = extractTargetHint(toolName, args)
  const summary = `${baseAction}${hint}`
  return { kind: 'computer', title, summary, appId }
}
