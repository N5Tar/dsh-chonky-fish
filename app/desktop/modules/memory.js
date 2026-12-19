/**
 * 桌面版记忆模块：对齐 DSH adapters/memory/index.js。
 *
 * 职责：
 *   1. 在 memory.enabled 开启时，监听 fish-runtime 的 'message' 事件，把有活动
 *      的桌面会话按 Asia/Shanghai 日期写入 memory/sessions/YYYY-MM-DD.md；
 *   2. 技能插件可用时通过其服务发布内置记忆技能，已有同名技能不覆盖。
 *   3. 只读模式（hostMode.readOnly）下不安装。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseSkillDocument } from '../../../core/modules/memory/core.js'
import { isFishSession } from '../../../core/modules/proactive/identity.js'
import { createActiveSessionWriter } from '../../shared/adapters/memory/active-sessions.js'
import { platform } from '../../shared/platform/index.js'

const SKILL_URL = new URL('../../../core/modules/memory/SKILL.md', import.meta.url)
const MEMORY_SKILL_ID = 'memory'
const INSTALL_REASON = '记忆模块写入首版；已有同名技能不会被覆盖'

function defaultReadSkill() {
  return readFileSync(SKILL_URL, 'utf8')
}

function entryTimeMs(at) {
  if (typeof at === 'number' && Number.isFinite(at)) return at
  if (typeof at === 'string' && at.trim()) {
    const parsed = Date.parse(at)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

function memoryGuide(document) {
  if (!document || document.name !== MEMORY_SKILL_ID) return null
  const guide = document.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
  const heading = /^#\s+(\S.*)$/m.exec(guide)
  const title = (heading?.[1] || '记忆').trim()
  if (!guide || !title) return null
  return { title, description: document.description, guide }
}

async function publishMemorySkill(service, readSkill, { info, warn }) {
  try {
    const guide = memoryGuide(parseSkillDocument(readSkill()))
    if (!guide) {
      warn('[chonkyfish/memory] 记忆 skill 正文无法识别，未写入 fish_skill；会话索引照常写')
      return
    }
    await service.run({
      action: 'create',
      skillId: MEMORY_SKILL_ID,
      title: guide.title,
      description: guide.description,
      guide: guide.guide,
      reason: INSTALL_REASON,
    })
    info('[chonkyfish/memory] 已把记忆技能写入 fish_skill 库，skillId 是 memory')
  } catch (error) {
    if (error?.code === 'CONFLICT') {
      info('[chonkyfish/memory] fish_skill 里已有 memory，保留现有内容，不覆盖')
      return
    }
    warn('[chonkyfish/memory] 记忆技能没有写入 fish_skill；会话索引照常写', error)
  }
}

export async function install(runtime, context = {}) {
  const { resources, hostMode, ready = Promise.resolve(), logger, readSkill = defaultReadSkill, skillsService, io } = context
  const warn = (...args) => { try { logger?.warn?.(...args) } catch { /* best effort */ } }
  const info = (...args) => { try { logger?.info?.(...args) } catch { /* best effort */ } }

  if (hostMode?.readOnly || runtime?.readOnly) {
    return { close: async () => {} }
  }

  await ready
  if (resources.getConfig().memory?.enabled !== true) {
    return { close: async () => {} }
  }

  let closed = false
  let disposed = false

  const writer = createActiveSessionWriter({
    memoryRoot: resolve(resources.paths.memory),
    io,
    warn: error => warn('[chonkyfish/memory] 会话索引写入失败', error),
    isFish: session => isFishSession(session, {
      workspaceRoot: resources.paths.workspace,
      preset: resources.spec.PRESET,
      pathSemantics: platform,
    }),
  })

  const unsubscribe = runtime.on('message', (entry, session) => {
    if (closed || disposed || !entry || typeof entry.role !== 'string') return
    if (entry.role !== 'user' && entry.role !== 'assistant') return
    if (entry.role === 'assistant' && entry.error === true) return
    const type = entry.role === 'user' ? 'user/message' : 'assistant/message'
    const sessionId = session?.sessionId || runtime.sessionId
    const fishSession = {
      id: sessionId,
      header: {
        id: sessionId,
        cwd: resources.paths.workspace,
        agentPreset: resources.spec.PRESET,
        origin: 'desktop',
        delegationDepth: 0,
      },
    }
    writer.handle(fishSession, {
      type,
      time: entryTimeMs(entry.at),
      surfaceOp: 'append',
    })
  })

  if (skillsService && (!context.isActive || context.isActive('companion.skills')) && resources.getConfig().skills?.enabled !== false) {
    await publishMemorySkill(skillsService, readSkill, { info, warn })
  }

  let closing = null
  function close() {
    if (!closing) {
      closing = (async () => {
        closed = true
        disposed = true
        try { unsubscribe() } catch { /* already gone */ }
        await writer.close()
      })()
    }
    return closing
  }

  return { close, writer }
}
