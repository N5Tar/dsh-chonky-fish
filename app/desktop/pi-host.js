/**
 * 桌面版的对话驱动。拉起 Pi 的 RPC 进程，交一轮输入，收回助手文字。
 * 不读取、不摘要上下文；压缩由 Pi 自己完成。
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../core/contracts/spec.js'
import { createModulePrompt, DEFAULT_PROMPT_MODULES } from '../../core/modules/persona/modules.js'
import { createPanelSupplement } from '../../core/modules/persona/supplement.js'
import { readProfileOverview } from '../shared/resources/profile-overview.js'

export function defaultSessionDir() {
  return join(homedir(), ...DESKTOP.sharedDataDir, DESKTOP.files.piSessions)
}

/** 与 DSH 鱼鱼会话的 danger-full-access 对齐：工具按启动用户的权限直接执行。 */
export const FULL_ACCESS_NOTICE = '全权限：读文件、改文件和执行命令按启动这个程序的用户权限直接执行，没有沙箱，也不会先弹出确认。'

// 只选当前插件实际提供的能力。记忆说明同时引用文件工具和 fish_skill。
const promptOwners = {
  'personal-profile': ['companion.persona', 'companion.tools'],
  'profile-overview': ['companion.persona'],
  'voice-expression': ['companion.voice'],
  memory: ['companion.memory', 'companion.skills', 'companion.tools'],
}

function activePromptModules(isActive) {
  if (!isActive) return DEFAULT_PROMPT_MODULES
  return DEFAULT_PROMPT_MODULES.filter(({ id }) => {
    const owners = promptOwners[id] || [`companion.${id}`]
    return owners.every(owner => isActive(owner))
  }).map(module => {
    if (module.id !== 'diary' || isActive('companion.schedule')) return module
    // 日记原文包含一段可选日程用法，停用日程后仍保留日记工具说明。
    return { ...module, render: context => module.render(context).split('\n\n').filter(text => !text.includes('fish_schedule')).join('\n\n') }
  })
}

export function personaPrompt(context = {}) {
  const personaActive = !context.isActive || context.isActive('companion.persona')
  const supplement = personaActive && context.statePath
    ? createPanelSupplement({ statePath: context.statePath, defaultProfileDirectory: context.profileDirectory })
    : null
  const panel = supplement ? supplement.readState() : { prompt: '', profileDirectory: context.profileDirectory || '' }
  const modules = createModulePrompt({
    modules: activePromptModules(context.isActive),
    readContext: () => ({
      ...panel,
      profileOverview: personaActive && panel.profileDirectory ? readProfileOverview(panel.profileDirectory, () => {}) : '',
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
  const launchArgs = () => [
    ...argsPrefix,
    '--mode', 'rpc',
    '--session-dir', sessionDir,
    '--append-system-prompt', personaPrompt(personaContext),
  ]
  return {
    command,
    get args() { return launchArgs() },
    sessionDir,
    notice: FULL_ACCESS_NOTICE,
    send(text, { signal } = {}) {
      if (typeof text !== 'string' || text.trim() === '') throw new TypeError('send requires text')
      if (personaContext.isActive && (!personaContext.isActive('companion.pi') || !personaContext.isActive('connections.models'))) {
        throw new Error('桌面 Pi 驱动或模型连接已停用。')
      }
      signal?.throwIfAborted()
      mkdirSync(sessionDir, { recursive: true })
      const child = spawnImpl(command, launchArgs(), {
        cwd: sessionDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        signal,
      })
      let stderr = ''
      let finished = false
      child.stderr?.on('data', chunk => { stderr += chunk.toString('utf8') })
      const settled = readAssistantText(child.stdout)
      const failed = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.stdin.once('error', reject)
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
