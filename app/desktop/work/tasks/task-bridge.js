import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { turnToolBridge } from '../turn-tool-bridge.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { WorkError } from '../database.js'
import { redactSecrets } from '../memories/algorithms/redact.js'

const { files } = DESKTOP
const denied = '任务工具当前不可用或本轮已结束。'
const commands = new Set(['current', 'list', 'sync', 'read', 'create', 'dispatch', 'retry', 'cancel', 'bind', 'unbind', 'comment', 'report', 'env.check', 'env.install'])
const safeErrors = new Map([
  ['INSTALL_UNAVAILABLE', '当前无法安装 GitHub CLI，请在任务中心查看环境。'],
  ['INVALID_ARGS', '任务参数无效，请检查命令和 JSON 参数。'],
  ['TASK_NOT_FOUND', '找不到指定任务，请先运行 list 或 current。'],
  ['TASK_CONFLICT', '任务状态已变化，请重新读取后重试。'],
  ['DISPATCH_LOCKED', '当前任务会话不能递归派发、重试或取消任务。'],
  ['BIND_REQUIRES_WORKTREE', '挂钩任务需要当前项目中的独立功能分支工作树。'],
  ['REPORT_NOT_ALLOWED', '当前任务或轮次不允许上报该状态。'],
  ['AUTH_REQUIRED', '当前项目的远端账号未验证或与 assignee 不一致。'],
])
function safeError(error) {
  if (safeErrors.has(error?.code)) return safeErrors.get(error.code)
  if (error instanceof WorkError) return '任务操作未获准，请检查当前项目、任务状态和会话绑定后重试。'
  // Sanitize before any diagnostic/fallback handling; never return provider or OS error text.
  const safeDetail = redactSecrets(typeof error?.message === 'string' ? error.message : '')
  try { console.error('[FishTask]', safeDetail || 'unknown error') } catch {}
  return '任务工具遇到内部错误，请检查工作台状态后重试。'
}

export async function taskBridge(tool) {
  const bridge = await turnToolBridge(tool, { filename: files.workTask, prefix: files.taskTempPrefix, socketName: files.taskSocket,
    variable: 'CHONKYFISH_TASK', commands, denied, safeError })
  if (bridge) {
    const envTool = join(dirname(tool), files.workEnv)
    if (existsSync(envTool)) bridge.environment.CHONKYFISH_ENV = envTool
  }
  return bridge
}
