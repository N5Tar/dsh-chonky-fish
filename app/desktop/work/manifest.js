// 陪伴进程和原生入口只读取登记，不加载执行器或工作库。
function entry(id, title, native, permissions, requires = []) {
  return Object.freeze({
    id, title, native, version: '1.0.0',
    permissions: Object.freeze(permissions), requires: Object.freeze(requires),
  })
}

export const workWindow = entry('work.workspace', '工作台', 'work', ['work.projects', 'work.drafts'])
export const workVisual = entry('work.visual', '对话可视化', 'workVisual', [], [workWindow.id])
export const workInspector = entry('work.inspector', '文件与浏览器侧栏', 'workInspector', ['work.read', 'network'], [workWindow.id])
const execution = ['work.execute', 'work.read', 'work.edit', 'network', 'process']
export const providers = Object.freeze({
  codex: entry('work.codex', 'Codex 执行器', 'codex', execution, [workWindow.id]),
  agy: entry('work.agy', 'agy 执行器', 'agy', execution, [workWindow.id]),
})
export const workNotice = entry('work.notice', '鱼鱼工作提醒', 'workNotice', ['work.notify'], [workWindow.id, 'pet.avatar'])
export const workPlugins = Object.freeze([workWindow, workVisual, workInspector, ...Object.values(providers), workNotice])
