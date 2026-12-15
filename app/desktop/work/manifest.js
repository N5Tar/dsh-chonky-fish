import { DESKTOP } from '../../../core/contracts/spec.js'

// 陪伴进程和原生入口只读取登记，不加载执行器或工作库。
function entry(id, title, native, permissions, requires = [], activation = {}) {
  return Object.freeze({
    id, title, native, version: '1.0.0', defaultEnabled: false,
    permissions: Object.freeze(permissions), requires: Object.freeze(requires), ...activation,
  })
}

export const workWindow = entry('work.workspace', '工作台', 'work', ['work.projects', 'work.drafts'], [], { defaultEnabled: true })
const attached = { required: true, follows: workWindow.id, defaultEnabled: true }
const initial = { defaultWith: workWindow.id, defaultEnabled: true }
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
export const providers = Object.freeze({
  codex: entry('work.codex', 'Codex 执行器', 'codex', execution, [workWindow.id], initial),
  agy: entry('work.agy', 'agy 执行器', 'agy', execution, [workWindow.id], initial),
  dsh: entry('work.dsh', 'DeepSeek Harness 执行器', 'dsh', execution, [workWindow.id], newProvider),
  grok: entry('work.grok', 'Grok 执行器', 'grok', execution, [workWindow.id], newProvider),
  cursor: entry('work.cursor', 'Cursor 执行器', 'cursor', execution, [workWindow.id], newProvider),
})
const composer = { ...initial, introducedAfter: DESKTOP.plugins.preComposerSchema }
export const workAttachments = entry('work.attachments', '附件与文件引用', 'workAttachments',
  ['work.read', 'work.drafts'], [workWindow.id], composer)
export const workDictation = entry('work.dictation', '工作台语音输入', 'workDictation',
  ['microphone', 'network'], [workWindow.id], composer)
export const workDetails = entry('work.details', '会话详情与项目操作', 'workDetails',
  ['work.read', 'work.edit', 'work.execute', 'process', 'network'], [workWindow.id],
  { ...initial, introducedAfter: DESKTOP.plugins.preDetailsSchema })
export const workNotice = entry('work.notice', '鱼鱼工作提醒', 'workNotice', ['work.notify'], [workWindow.id, 'pet.avatar'])
export const workPlugins = Object.freeze([workWindow, workVisual, workInspector, workFiles, workBrowser,
  workAutomation, workBackground, workUsage, ...Object.values(providers), workNotice, workAttachments, workDictation, workDetails, workTerminal])
