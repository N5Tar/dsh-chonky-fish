/**
 * 桌面版的对话驱动。拉起 Pi 的 RPC 进程，交一轮输入，收回助手文字。
 * 不读取、不摘要上下文；压缩由 Pi 自己完成。
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createModulePrompt } from '../../core/modules/persona/modules.js'
import { createPanelSupplement } from '../../core/modules/persona/supplement.js'
import { readProfileOverview } from '../shared/resources/profile-overview.js'

export function defaultSessionDir() {
  return join(homedir(), '.chonkyfish', 'desktop', 'pi-sessions')
}

/** 与 DSH 鱼鱼会话的 danger-full-access 对齐：工具按启动用户的权限直接执行。 */
export const FULL_ACCESS_NOTICE = '全权限：读文件、改文件和执行命令按启动这个程序的用户权限直接执行，没有沙箱，也不会先弹出确认。'

export function personaPrompt(context = {}) {
  const supplement = context.statePath
    ? createPanelSupplement({ statePath: context.statePath, defaultProfileDirectory: context.profileDirectory })
    : null
  const panel = supplement ? supplement.readState() : { prompt: '', profileDirectory: context.profileDirectory || '' }
  const modules = createModulePrompt({
    readContext: () => ({
      ...panel,
      profileOverview: panel.profileDirectory ? readProfileOverview(panel.profileDirectory, () => {}) : '',
      memoryRoot: context.memoryRoot,
      memoryEnabled: context.memoryEnabled !== false,
      dingtalk: context.dingtalk,
    }),
  })
  return modules.read({}) + (supplement ? supplement.read() : '')
}

export function createPiHost({
  command = 'pi',
  argsPrefix = [],
  sessionDir = defaultSessionDir(),
  personaContext = {},
  spawnImpl = spawn,
} = {}) {
  const args = [
    ...argsPrefix,
    '--mode', 'rpc',
    '--session-dir', sessionDir,
    '--append-system-prompt', personaPrompt(personaContext),
  ]
  return {
    command,
    args,
    sessionDir,
    notice: FULL_ACCESS_NOTICE,
    send(text) {
      if (typeof text !== 'string' || text.trim() === '') throw new TypeError('send requires text')
      mkdirSync(sessionDir, { recursive: true })
      const child = spawnImpl(command, args, {
        cwd: sessionDir,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stderr = ''
      let finished = false
      child.stderr?.on('data', chunk => { stderr += chunk.toString('utf8') })
      const settled = readAssistantText(child.stdout)
      const failed = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', code => {
          if (!finished && code && code !== 0) reject(new Error(stderr.trim() || `pi exited ${code}`))
        })
      })
      child.stdin.write(JSON.stringify({ id: '1', type: 'prompt', message: text }) + '\n')
      return Promise.race([settled, failed]).finally(() => {
        finished = true
        child.stdin.end()
        child.kill()
      })
    },
  }
}

function assistantText(message) {
  if (!message || message.role !== 'assistant') return ''
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
}

function readAssistantText(stdout) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    let text = ''
    const take = line => {
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (!line) return false
      const record = JSON.parse(line)
      if (record.type === 'response' && record.command === 'prompt' && record.success === false) {
        reject(new Error(record.error || 'prompt rejected'))
        return true
      }
      if (record.type === 'message_end') text += assistantText(record.message)
      if (record.type === 'agent_settled') {
        if (record.aborted) reject(new Error('pi aborted'))
        else resolve({ text })
        return true
      }
      return false
    }
    stdout.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        try {
          if (take(line)) return
        } catch (error) {
          reject(error)
          return
        }
        index = buffer.indexOf('\n')
      }
    })
    stdout.on('error', reject)
    stdout.on('end', () => reject(new Error('pi closed before the reply settled')))
  })
}
