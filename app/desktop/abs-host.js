/**
 * 桌面端 ABS 宿主适配器。
 * 对接 core/modules/abs/service.js 所需的全部宿主契约（与 app/shared/adapters/abs/browser-evidence.js 同形）：
 *   - environment()：基于当前桌面会话与 runtime.tools.has('web_search') 报告能力；
 *   - surfaceAction()：经 chat.deliver() 以旁白投递到桌面会话，不冒充主人；
 *   - 观测与活动事件：订阅 runtime 的 turn/start、turn/end、tool/call、tool/result、message，
 *     以及经 recordOwnerMessage() 上报的主人消息，产出 owner_message / exploration / activity_* 事件；
 *   - action selection lookup：支持 ABS service 注册与核验动作选择记录。
 */
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, resolve } from 'node:path'
import { ABS_ACTION_INTENTS, ABS_NO_FEEDBACK_INTENTS } from '../../core/modules/abs/actions.js'
import { DESKTOP, PERSONAL_PROFILE_CDP_TOOL } from '../../core/contracts/spec.js'
import { browseEvidenceKey, shellWords } from '../shared/adapters/abs/browser-evidence.js'
import { platform } from '../shared/platform/index.js'

const ABS_ACTION_SOURCE = 'chonkyfish-abs-action'
const ACTION_INTENTS = new Set(ABS_ACTION_INTENTS)
const NO_FEEDBACK_INTENTS = new Set(ABS_NO_FEEDBACK_INTENTS)
const OBSERVED_TOOL_NAMES = new Set(['web_search', 'read', 'read_image', 'write', 'edit', 'bash'])
const SEQ_EPOCH_MS = 1700000000000

const TURN_ERROR_CODES = new Map([
  ['TRANSPORT', 'TRANSPORT'],
  ['TRANSPORT_TIMEOUT', 'TIMEOUT'],
  ['TIMEOUT', 'TIMEOUT'],
  ['ETIMEDOUT', 'TIMEOUT'],
  ['QUOTA', 'QUOTA'],
  ['RATE_LIMIT', 'RATE_LIMIT'],
  ['RATE_LIMITED', 'RATE_LIMIT'],
  ['AUTH', 'AUTH'],
  ['UNAUTHORIZED', 'AUTH'],
  ['INVALID_REQUEST', 'INVALID_REQUEST'],
])

const nonEmptyText = value => typeof value === 'string' && value.trim().length > 0

function httpUrl(value) {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

function tryParseJson(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function resolveMaybeRelative(raw, workdir) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const value = raw.trim()
  if (isAbsolute(value)) return resolve(value)
  if (typeof workdir === 'string' && isAbsolute(workdir)) return resolve(workdir, value)
  return resolve(value)
}

function isAbsOwnPath(path, absDir) {
  if (!path) return false
  if (absDir && platform.isWithin(absDir, path)) return true
  return /(?:^|[\\/])chonkyfish[\\/]abs(?:[\\/]|$)/.test(path)
}

function extractHttpUrls(text) {
  if (typeof text !== 'string' || !text) return []
  const matches = text.match(/https?:\/\/[^\s<>"')\]`]+/g) || []
  const seen = new Set()
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?]+$/, '')
    if (httpUrl(cleaned)) seen.add(cleaned)
  }
  return [...seen]
}

function isToolResultError(resultText, parsed) {
  if (resultText && typeof resultText === 'object') {
    if (resultText.isError === true || resultText.ok === false) return true
  }
  if (typeof resultText === 'string') {
    if (/^(工具执行失败：|没有这个工具：|工具参数不是合法 JSON：)/.test(resultText)) return true
    if (/^工具 .+ 当前不可用$/.test(resultText)) return true
  }
  if (parsed && typeof parsed === 'object') {
    if (parsed.isError === true || parsed.ok === false) return true
    if (typeof parsed.exitCode === 'number' && parsed.exitCode !== 0) return true
    if (typeof parsed.error === 'string' && parsed.error.trim()) return true
    if (parsed.error && typeof parsed.error === 'object') return true
  }
  return false
}

function mapTurnErrorCode(error) {
  const code = String(error?.code ?? '').toUpperCase()
  if (TURN_ERROR_CODES.has(code)) return TURN_ERROR_CODES.get(code)
  const status = Number(error?.status)
  if (status === 429) return 'RATE_LIMIT'
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 400 || status === 422) return 'INVALID_REQUEST'
  if (status === 408 || status === 504) return 'TIMEOUT'
  return 'MODEL_ERROR'
}

function turnDiagnostic(error, turn) {
  if (!turn.inputSeen || !turn.stepSeen) {
    return {
      phase: 'not_executed',
      code: error?.name === 'AbortError' ? 'ABORTED' : 'NOT_EXECUTED',
    }
  }
  const phase = turn.toolCalls === 0 ? 'before_tools' : turn.calls.size > 0 ? 'during_tools' : 'after_tools'
  if (!error) return null
  if (error?.name === 'AbortError') {
    return { phase: turn.toolCalls === 0 ? 'not_executed' : phase, code: 'ABORTED' }
  }
  return { phase, code: mapTurnErrorCode(error) }
}

function hasVisibleAssistantText(entry) {
  if (!entry || entry.role !== 'assistant' || !entry.visible || entry.error) return false
  if (typeof entry.content === 'string') return nonEmptyText(entry.content)
  if (Array.isArray(entry.content)) {
    return entry.content.some(part => part?.type === 'text' && nonEmptyText(part.text))
  }
  return false
}

function resolveCdpPath(configuredCdpPath, args) {
  if (configuredCdpPath) return configuredCdpPath
  const words = shellWords(typeof args?.command === 'string' ? args.command : '')
  if (!words || words.length !== 5) return null
  const script = words[1]
  const suffix = PERSONAL_PROFILE_CDP_TOOL.join('/')
  const winSuffix = PERSONAL_PROFILE_CDP_TOOL.join('\\')
  if (script === suffix || script.endsWith('/' + suffix) || script.endsWith('\\' + winSuffix)) {
    return resolveMaybeRelative(script, args?.workdir)
  }
  return null
}

/**
 * 创建桌面端 ABS 宿主适配器。
 *
 * @param {{ chat?: any, sessionId?: string, resources?: any }} [options]
 */
export function createDesktopAbsHost({ chat, sessionId = DESKTOP.sessionId, resources = null } = {}) {
  const observationListeners = new Set()
  const activityListeners = new Set()
  const pendingReviews = new Map()
  const unsubscribes = []

  const absDir = typeof resources?.paths?.abs === 'string'
    ? resolve(resources.paths.abs)
    : typeof resources?.paths?.proactive === 'string'
      ? resolve(dirname(resources.paths.proactive), 'abs')
      : null
  const memoryRoot = typeof resources?.paths?.memory === 'string' ? resolve(resources.paths.memory) : null
  const workspaceRoot = typeof resources?.paths?.workspace === 'string' ? resolve(resources.paths.workspace) : null
  const configuredCdpPath = typeof resources?.paths?.personalProfile === 'string'
    ? resolve(resources.paths.personalProfile, ...PERSONAL_PROFILE_CDP_TOOL)
    : null

  let actionLookup = null
  let closed = false
  let seq = 0
  let turnCounter = 0
  let activeTurn = null

  function nextSeq() {
    const base = Math.max(1, (Date.now() - SEQ_EPOCH_MS) * 100)
    seq = Math.max(seq + 1, base)
    return seq
  }

  function boundSessionId() {
    if (closed) return null
    if (typeof chat?.sessionId === 'string' && chat.sessionId.trim()) return chat.sessionId.trim()
    return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null
  }

  function emitObservation(observation) {
    if (closed) return
    for (const listener of observationListeners) {
      try { listener(observation) } catch { /* listener error must not break desktop host */ }
    }
  }

  function emitActivity(activity) {
    if (closed) return
    for (const listener of activityListeners) {
      try { listener(activity) } catch { /* listener error must not break desktop host */ }
    }
  }

  function emitExploration(observation) {
    emitObservation(observation)
    emitActivity(observation)
  }

  function emitLocal(turn, observation) {
    if (NO_FEEDBACK_INTENTS.has(turn?.action?.intent)) emitActivity(observation)
    else emitExploration(observation)
  }

  function attributionFor(turn) {
    if (!turn?.reviewId) return 'unlinked'
    if (turn.mixed) return 'mixed'
    return turn.inputSeen ? 'self_review' : 'mixed'
  }

  function trustedAction(selectionId, sid, messageId, sourceIntent) {
    if (typeof actionLookup?.find !== 'function' || !nonEmptyText(selectionId) || !nonEmptyText(messageId)) return null
    let selection
    try {
      selection = actionLookup.find({ selectionId, sessionId: sid, messageId })
    } catch {
      return null
    }
    if (
      !selection ||
      selection.sessionId !== sid ||
      selection.messageId !== messageId ||
      selection.selectionId !== selectionId ||
      selection.intent !== sourceIntent ||
      !['reserved', 'enqueued', 'unknown'].includes(selection.dispatchStatus)
    ) {
      return null
    }
    return selection
  }

  function searchAvailable() {
    return typeof chat?.tools?.has === 'function' ? chat.tools.has('web_search') === true : false
  }

  function createTurnRecord(sid) {
    turnCounter += 1
    return {
      turn: turnCounter,
      sessionId: sid,
      calls: new Map(),
      toolCalls: 0,
      stepSeen: true,
      reviewId: null,
      actionSelectionId: null,
      action: null,
      inputSeen: false,
      mixed: false,
    }
  }

  function onTurnStart(payload = {}) {
    if (closed) return
    const sid = (typeof payload?.sessionId === 'string' && payload.sessionId.trim()) || boundSessionId()
    if (!sid) return
    const turn = createTurnRecord(sid)
    activeTurn = turn
    const source = payload?.source && typeof payload.source === 'object' ? payload.source : null
    if (source?.kind === ABS_ACTION_SOURCE) {
      const pending = source.messageId ? pendingReviews.get(source.messageId) : null
      clearTimeout(pending?.timer)
      if (source.messageId) pendingReviews.delete(source.messageId)
      const selection = trustedAction(source.selectionId, sid, source.messageId, source.intent)
      turn.action = {
        selection,
        selectionId: source.selectionId,
        messageId: source.messageId,
        intent: selection?.intent ?? source.intent,
        reviewId: selection?.reviewId ?? source.reviewId ?? null,
        visibleEmitted: false,
      }
      if (selection) {
        turn.reviewId = selection.reviewId
        turn.actionSelectionId = selection.selectionId
      }
      // 桌面端 chat.deliver() 在入队前已将旁白写入 session.entries。
      turn.inputSeen = true
      const nowIso = new Date().toISOString()
      const attribution = turn.reviewId ? 'self_review' : 'unlinked'
      emitActivity({
        kind: 'activity_turn',
        phase: 'claimed',
        reviewId: turn.reviewId ?? null,
        sessionId: sid,
        turn: turn.turn,
        claimStatus: 'claimed',
        inputStatus: 'pending',
        turnStatus: 'pending',
        attribution,
        at: nowIso,
      })
      if (turn.reviewId) {
        emitActivity({
          kind: 'activity_turn',
          phase: 'input',
          reviewId: turn.reviewId,
          sessionId: sid,
          turn: turn.turn,
          claimStatus: 'claimed',
          inputStatus: 'appended',
          turnStatus: 'pending',
          attribution: 'self_review',
          at: nowIso,
        })
        emitActivity({
          kind: 'activity_turn',
          phase: 'step',
          reviewId: turn.reviewId,
          sessionId: sid,
          turn: turn.turn,
          claimStatus: 'claimed',
          inputStatus: 'appended',
          turnStatus: 'pending',
          attribution: 'self_review',
          at: nowIso,
        })
      }
    }
  }

  function onMessage(entry) {
    if (closed || !activeTurn || !entry) return
    if (
      activeTurn.action?.selection &&
      activeTurn.inputSeen &&
      activeTurn.stepSeen &&
      !activeTurn.mixed &&
      !activeTurn.action.visibleEmitted &&
      hasVisibleAssistantText(entry)
    ) {
      activeTurn.action.visibleEmitted = true
      emitActivity({
        kind: 'activity_visible',
        selectionId: activeTurn.action.selectionId,
        reviewId: activeTurn.reviewId,
        sessionId: activeTurn.sessionId,
        turn: activeTurn.turn,
        at: entry.at || new Date().toISOString(),
      })
    }
  }

  function onToolCall(call = {}) {
    if (closed) return
    const callId = nonEmptyText(call?.id) ? call.id : nonEmptyText(call?.callId) ? call.callId : null
    const name = nonEmptyText(call?.name) ? call.name : null
    if (!callId || !name) return
    if (!activeTurn) {
      const sid = boundSessionId()
      if (!sid) return
      activeTurn = createTurnRecord(sid)
    }
    const turn = activeTurn
    let args = {}
    if (OBSERVED_TOOL_NAMES.has(name)) {
      try {
        args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments ?? {}
      } catch {
        args = {}
      }
    }
    const callSeq = nextSeq()
    const at = new Date().toISOString()
    turn.toolCalls += 1
    turn.calls.set(callId, { seq: callSeq, name, args, at })
    emitActivity({
      kind: 'activity_attempt',
      sessionId: turn.sessionId,
      turn: turn.turn,
      reviewId: turn.reviewId ?? null,
      attribution: attributionFor(turn),
      seq: callSeq,
      callId,
      activity: name,
      at,
    })
  }

  function onToolResult(call = {}, resultText = '') {
    if (closed || !activeTurn) return
    const turn = activeTurn
    const callId = nonEmptyText(call?.id) ? call.id : nonEmptyText(call?.callId) ? call.callId : null
    const recorded = callId ? turn.calls.get(callId) : null
    if (!recorded) return
    turn.calls.delete(callId)

    const resultSeq = nextSeq()
    const at = new Date().toISOString()
    const parsed = tryParseJson(resultText)
    const isError = isToolResultError(resultText, parsed)

    if (recorded.name === 'bash' && !isError) {
      const outputText = typeof parsed?.stdout === 'string'
        ? parsed.stdout
        : typeof parsed?.output === 'string'
          ? parsed.output
          : typeof resultText === 'string'
            ? resultText
            : ''
      const effectiveCdpPath = resolveCdpPath(configuredCdpPath, recorded.args)
      // The evidence parser interprets backslashes as POSIX escapes. Normalize
      // only the known Windows script argument, never the expression or output.
      let evidenceArgs = recorded.args
      if (platform.name === 'win32' && configuredCdpPath && typeof recorded.args?.command === 'string') {
        const command = recorded.args.command.replace(/^(\s*python3?\s+)("[^"]+"|\S+)(?=\s)/, (raw, prefix, script) => {
          if (script !== configuredCdpPath && script !== '"' + configuredCdpPath + '"') return raw
          return prefix + script.replaceAll('\\', '/')
        })
        evidenceArgs = { ...recorded.args, command }
      }
      const evidenceKey = browseEvidenceKey(evidenceArgs, outputText, effectiveCdpPath)
      if (evidenceKey) {
        emitLocal(turn, {
          kind: 'exploration',
          result: 'local_content_found',
          activity: 'browse',
          evidenceKey,
          sessionId: turn.sessionId,
          seq: resultSeq,
          turn: turn.turn,
          reviewId: turn.reviewId ?? null,
          attribution: attributionFor(turn),
          callId,
          callSeq: recorded.seq,
          resultSeq,
          at,
          sources: 0,
        })
        return
      }
    }

    if (recorded.name !== 'web_search') {
      const meta = parsed?.meta ?? parsed ?? {}
      const rawPath = meta?.path ?? recorded.args?.path ?? recorded.args?.file_path ?? null
      const path = typeof rawPath === 'string' && rawPath.trim() ? resolveMaybeRelative(rawPath, workspaceRoot) : null
      if (path && isAbsOwnPath(path, absDir)) return

      let evidence = null
      const memory = memoryRoot !== null && path !== null && platform.isWithin(memoryRoot, path)
      if (!isError) {
        if (recorded.name === 'read') {
          if (
            Array.isArray(meta?.lines) &&
            meta.lines.every(line => line && typeof line.text === 'string') &&
            meta.lines.some(line => nonEmptyText(line.text))
          ) {
            evidence = meta.lines.map(line => line.text).join('\n')
          } else if (path && !parsed && nonEmptyText(resultText)) {
            evidence = resultText
          }
        } else if (recorded.name === 'read_image') {
          const fromContent = Array.isArray(meta?.content)
            ? meta.content.find(part => part?.type === 'image' && nonEmptyText(part.attachment?.attachmentId) && part.attachment.bytes > 0)
            : null
          const attachment = fromContent?.attachment ?? meta?.attachment ?? null
          if (nonEmptyText(attachment?.attachmentId) && Number(attachment?.bytes) > 0) {
            evidence = attachment.attachmentId
          } else if (nonEmptyText(meta?.attachmentId) && Number(meta?.bytes) > 0) {
            evidence = meta.attachmentId
          }
        } else if (['write', 'edit'].includes(recorded.name)) {
          const allowedTarget = workspaceRoot || memoryRoot
            ? Boolean(path && (memory || (workspaceRoot && platform.isWithin(workspaceRoot, path))))
            : Boolean(path)
          if (allowedTarget) {
            const diffs = Array.isArray(meta?.diffs) ? meta.diffs : []
            const changed = diffs.filter(
              diff => diff && typeof diff.oldText === 'string' && typeof diff.newText === 'string' && diff.oldText !== diff.newText,
            )
            if (changed.length > 0) {
              evidence = changed.map(diff => diff.newText).join('\n')
            } else if (recorded.name === 'write' && nonEmptyText(recorded.args?.content)) {
              evidence = recorded.args.content
            } else if (recorded.name === 'edit') {
              const oldText = recorded.args?.oldText ?? recorded.args?.old_string
              const newText = recorded.args?.newText ?? recorded.args?.new_string
              if (nonEmptyText(newText) && newText !== oldText) evidence = newText
            }
          }
        }
      }

      const verified = evidence !== null && evidence.trim().length > 0
      const observation = {
        kind: 'exploration',
        result: isError ? 'failed' : verified ? 'local_content_found' : 'unverified_activity',
        sessionId: turn.sessionId,
        seq: resultSeq,
        turn: turn.turn,
        reviewId: turn.reviewId ?? null,
        attribution: attributionFor(turn),
        callId,
        callSeq: recorded.seq,
        resultSeq,
        at,
        sources: 0,
        activity: recorded.name,
        ...(verified
          ? { evidenceKey: createHash('sha256').update(`${recorded.name}:${path || ''}:${evidence}`).digest('hex') }
          : {}),
      }
      if (OBSERVED_TOOL_NAMES.has(recorded.name)) emitLocal(turn, observation)
      else emitActivity(observation)
      return
    }

    if (isError) {
      emitLocal(turn, {
        kind: 'exploration',
        result: 'failed',
        sessionId: turn.sessionId,
        seq: resultSeq,
        turn: turn.turn,
        reviewId: turn.reviewId ?? null,
        attribution: attributionFor(turn),
        callId,
        callSeq: recorded.seq,
        resultSeq,
        at,
        sources: 0,
        activity: recorded.name,
      })
      return
    }

    const meta = parsed?.meta ?? parsed
    if (meta && Array.isArray(meta.sources)) {
      const valid = meta.sources.every(
        source =>
          source &&
          httpUrl(source.url) &&
          ['title', 'snippet', 'publishedAt'].every(key => source[key] === undefined || typeof source[key] === 'string'),
      )
      if (!valid) return
      emitLocal(turn, {
        kind: 'exploration',
        result: meta.sources.length > 0 ? 'explore_content_found' : 'explore_no_usable_content',
        sessionId: turn.sessionId,
        seq: resultSeq,
        turn: turn.turn,
        reviewId: turn.reviewId ?? null,
        attribution: attributionFor(turn),
        callId,
        callSeq: recorded.seq,
        resultSeq,
        at,
        sources: meta.sources.length,
        activity: recorded.name,
      })
      return
    }

    if (typeof resultText === 'string') {
      const urls = extractHttpUrls(resultText)
      emitLocal(turn, {
        kind: 'exploration',
        result: urls.length > 0 ? 'explore_content_found' : 'explore_no_usable_content',
        sessionId: turn.sessionId,
        seq: resultSeq,
        turn: turn.turn,
        reviewId: turn.reviewId ?? null,
        attribution: attributionFor(turn),
        callId,
        callSeq: recorded.seq,
        resultSeq,
        at,
        sources: urls.length,
        activity: recorded.name,
      })
    }
  }

  function onTurnEnd(payload = {}) {
    if (closed || !activeTurn) return
    const turn = activeTurn
    activeTurn = null
    if (!turn.reviewId) return
    const error = payload?.error ?? null
    const completed = !error && turn.inputSeen && turn.stepSeen
    const diagnostic = turnDiagnostic(error, turn)
    const turnStatus = completed ? 'completed' : error && error?.name !== 'AbortError' && turn.inputSeen && turn.stepSeen ? 'failed' : 'unknown'
    emitActivity({
      kind: 'activity_turn',
      phase: 'ended',
      reviewId: turn.reviewId,
      sessionId: turn.sessionId,
      turn: turn.turn,
      claimStatus: 'claimed',
      inputStatus: turn.mixed ? 'mixed' : turn.inputSeen ? 'appended' : 'not_appended',
      turnStatus,
      turnDiagnostic: diagnostic,
      attribution: turn.mixed ? 'mixed' : 'self_review',
      at: new Date().toISOString(),
    })
  }

  if (typeof chat?.on === 'function') {
    for (const [event, handler] of [
      ['turn/start', onTurnStart],
      ['message', onMessage],
      ['tool/call', onToolCall],
      ['tool/result', onToolResult],
      ['turn/end', onTurnEnd],
    ]) {
      const stop = chat.on(event, handler)
      if (typeof stop === 'function') unsubscribes.push(stop)
    }
  }

  return {
    boundSessionId,
    setActionSelectionLookup(lookup) {
      actionLookup = lookup ?? null
    },
    getActionSelectionLookup() {
      return actionLookup
    },
    subscribeObservation(callback) {
      observationListeners.add(callback)
      return () => observationListeners.delete(callback)
    },
    subscribeActivity(callback) {
      activityListeners.add(callback)
      return () => activityListeners.delete(callback)
    },
    recordOwnerMessage() {
      if (closed) return
      const sid = boundSessionId()
      if (!sid) return
      emitObservation({
        kind: 'owner_message',
        sessionId: sid,
        seq: nextSeq(),
        ...(activeTurn ? { turn: activeTurn.turn } : {}),
        at: new Date().toISOString(),
        sourceKind: 'user',
      })
    },
    async environment() {
      if (closed) {
        return {
          ownerSession: { available: false, reason: 'host-closed' },
          search: { available: false, reason: 'host-closed' },
        }
      }
      const sid = boundSessionId()
      const searchOk = searchAvailable()
      const search = searchOk ? { available: true } : { available: false, reason: 'search-capability-unavailable' }
      if (!sid) {
        return {
          ownerSession: { available: false, reason: 'no-panel-session' },
          search,
        }
      }
      const busy = typeof chat?.isRunning === 'function' ? Boolean(chat.isRunning()) : false
      return {
        ownerSession: { available: true, sessionId: sid, busy, queueBoundary: 'next-turn' },
        search,
      }
    },
    async surfaceAction({ text: actionText, intent, selectionId, reviewId, messageId = randomUUID(), expectedSessionId, canDeliver }) {
      if (closed) return { accepted: false, definitive: true, status: 'rejected', reason: 'host-closed' }
      if (!nonEmptyText(actionText) || !ACTION_INTENTS.has(intent) || !nonEmptyText(selectionId)) {
        return { accepted: false, definitive: true, status: 'rejected', reason: 'invalid-action' }
      }
      const sid = boundSessionId()
      if (!sid) return { accepted: false, definitive: true, status: 'rejected', reason: 'no-panel-session' }
      if (expectedSessionId && expectedSessionId !== sid) {
        return { accepted: false, definitive: true, status: 'rejected', reason: 'session-binding-changed' }
      }
      const blocked = canDeliver?.()
      if (blocked) return { accepted: false, definitive: true, status: 'rejected', reason: blocked }
      if (typeof chat?.deliver !== 'function') {
        return { accepted: false, definitive: true, status: 'rejected', reason: 'session-controller-unavailable' }
      }
      if (typeof chat.isRunning === 'function' && chat.isRunning()) {
        return { accepted: false, definitive: true, status: 'rejected', reason: 'agent-busy' }
      }

      const pendingTimer = setTimeout(() => pendingReviews.delete(messageId), 30 * 60 * 1000)
      pendingTimer.unref?.()
      pendingReviews.set(messageId, { sessionId: sid, reviewId, selectionId, intent, timer: pendingTimer })

      let delivered
      try {
        // 内部行动是旁白：不冒充主人发言，经会话投递驱动一轮并把鱼鱼回复推到页面。
        delivered = await chat.deliver(sid, actionText, {
          source: {
            kind: ABS_ACTION_SOURCE,
            selectionId,
            intent,
            reviewId,
            messageId,
            policyVersion: 'abs-action-v1',
          },
        })
      } catch {
        return {
          accepted: false,
          definitive: false,
          status: 'unknown',
          reason: 'deliver-outcome-unknown',
          sessionId: sid,
          reviewId,
          selectionId,
          messageId,
        }
      }

      if (!delivered || !delivered.ok) {
        clearTimeout(pendingReviews.get(messageId)?.timer)
        pendingReviews.delete(messageId)
        return {
          accepted: false,
          definitive: true,
          status: 'rejected',
          reason: delivered?.error || 'deliver-failed',
        }
      }

      return {
        accepted: true,
        status: 'accepted',
        sessionId: sid,
        selectionId,
        reviewId,
        messageId,
      }
    },
    close() {
      closed = true
      while (unsubscribes.length) {
        const stop = unsubscribes.pop()
        try { stop() } catch { /* already gone */ }
      }
      for (const pending of pendingReviews.values()) clearTimeout(pending.timer)
      pendingReviews.clear()
      observationListeners.clear()
      activityListeners.clear()
      activeTurn = null
      actionLookup = null
    },
  }
}
