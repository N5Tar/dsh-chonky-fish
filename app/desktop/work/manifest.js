import { drivers } from './drivers.js'
import { DESKTOP } from '../../../core/contracts/spec.js'

// 陪伴进程和原生入口只读取登记，不加载执行器或工作库。
function entry(id, title, native, permissions, requires = [], activation = {}) {
  return Object.freeze({
    id, title, native, version: '1.0.0', defaultEnabled: false,
    permissions: Object.freeze(permissions), requires: Object.freeze(requires), ...activation,
  })
}

export const workWindow = entry('work.workspace', '工作台', 'work', ['work.projects', 'work.drafts'], [], { defaultEnabled: true })
export const workMemories = entry('work.memories', '工作台记忆', 'workMemories', ['work.drafts'], [workWindow.id])
const attached = { required: true, follows: workWindow.id, defaultEnabled: true }
const initial = { defaultWith: workWindow.id, defaultEnabled: true }
export const workMcp = entry('work.mcp', '工作台 MCP 接入', 'workMcp', ['mcp.use'],
  [workWindow.id, 'connections.mcp'], { ...initial, introducedAfter: DESKTOP.plugins.preMcpSchema })
export const workCua = entry('work.cua', '工作台桌面操控（Cua）', 'workCua', ['cua.use', 'process'],
  [workWindow.id, 'connections.cua'], { introducedAfter: DESKTOP.plugins.preCuaSchema })
export const workVisual = entry('work.visual', '对话可视化', 'workVisual', [], [workWindow.id], attached)
export const workInspector = entry('work.inspector', '工作台侧栏', 'workInspector', [], [workWindow.id], attached)
export const workFiles = entry('work.files', '文件树与预览', 'workFiles', ['work.read'], [workInspector.id], initial)
export const workBrowser = entry('work.browser', '内嵌浏览器', 'workBrowser', ['network'], [workInspector.id], initial)
export const workAutomation = entry('work.browser.automation', '网页自动化', 'workAutomation',
  ['work.automate', 'work.read'], [workBrowser.id], initial)
const execution = ['work.execute', 'work.read', 'work.edit', 'network', 'process']
export const workTerminal = entry('work.terminal', '内嵌终端', 'workTerminal', execution,
  [workInspector.id], { ...initial, introducedAfter: DESKTOP.plugins.preTerminalSchema })
export const workBackground = entry('work.background', '后台任务与自动续跑', 'workBackground', execution, [workWindow.id],
  { ...initial, introducedAfter: DESKTOP.plugins.preBackgroundSchema })
export const workUsage = entry('work.usage', '智能体用量', 'workUsage', ['work.read', 'network'], [workWindow.id],
  { ...initial, introducedAfter: DESKTOP.plugins.preUsageSchema })
const newProvider = { ...initial, introducedAfter: DESKTOP.plugins.preProvidersSchema }
export const providers = Object.freeze(Object.fromEntries(Object.entries(drivers).map(([id, driver]) => [
  id, entry('work.' + id, (id === 'agy' ? driver.label : driver.name) + ' 执行器', id, execution,
    [workWindow.id], driver.initial ? initial : newProvider),
])))
// The grant fingerprint includes edit and execution. Existing read-only
// grants cannot silently authorize the Windows executor after an upgrade.
export const windowsCodexPlugin = Object.freeze({ ...providers.codex, title: 'Codex 执行器（全权限）' })
const composer = { ...initial, introducedAfter: DESKTOP.plugins.preComposerSchema }
export const workAttachments = entry('work.attachments', '附件与文件引用', 'workAttachments',
  ['work.read', 'work.drafts'], [workWindow.id], composer)
export const workDictation = entry('work.dictation', '工作台语音输入', 'workDictation',
  ['microphone', 'network'], [workWindow.id], composer)
export const workDetails = entry('work.details', '会话详情与项目操作', 'workDetails',
  ['work.read', 'work.edit', 'work.execute', 'process', 'network'], [workWindow.id],
  { ...initial, introducedAfter: DESKTOP.plugins.preDetailsSchema })
export const workIssues = entry('work.issues', '议题', 'workIssues', ['work.issues'], [workWindow.id],
  { ...initial, introducedAfter: DESKTOP.plugins.preIssuesSchema })
export const workTasks = entry('work.tasks', '任务中心', 'workTasks', ['work.tasks', 'work.read', 'work.execute', 'network', 'process'],
  [workWindow.id], { ...initial, introducedAfter: DESKTOP.plugins.preTasksSchema })
export const workNotice = entry('work.notice', '鱼鱼工作提醒', 'workNotice', ['work.notify'], [workWindow.id, 'pet.avatar'])
export const workPlugins = Object.freeze([workWindow, workMemories, workMcp, workCua, workVisual, workInspector, workFiles, workBrowser,
  workAutomation, workBackground, workUsage, ...Object.values(providers), workNotice, workAttachments, workDictation, workDetails, workTerminal, workIssues, workTasks])

// Reuse every desktop capability and its permission fingerprint on Windows.
export const windowsWorkPlugins = Object.freeze(workPlugins.map(plugin =>
  plugin === providers.codex ? windowsCodexPlugin : plugin))
