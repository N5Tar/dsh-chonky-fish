/**
 * 桌面版社交工具与主会话投递桥接。
 *
 * 复用 page-server 已挂载的 context.social 与 context.peers：
 *   - 鱼鱼主会话可用 `social_send_owner_message`（主动私聊钉钉主人），以及在入站社交消息轮次期间可用的
 *     `SOCIAL_TOOL_NAMES`（`social_list_identities` / `social_list_inbox` / `social_read_messages` / `social_send_message`）；
 *   - 通过 `createMainDeliveryPump` 监听收件箱未读通知，主人私聊投递到桌面主会话（`runtime.deliver`），
 *     正常纯文本最终回复由 `createChannelReply` 自动回投原渠道；若该轮已调用 `social_send_message` 回复则不重复自动回投；
 *   - 不重复注册 `/chonkyfish/social`（已由 page-server 注册）；只读模式（social 为 null）不装任何工具或循环。
 */
import { createChannelReply } from '../../shared/storage/social/index.js'
import { digest, fail, plain, publicError, serial, text } from '../../../core/modules/social/core.js'
import { readJson, writeJson } from '../../shared/storage/social/json.js'
import { createMainDeliveryPump } from '../../../core/modules/social/main-delivery-pump.js'
import { platform } from '../../shared/platform/index.js'
import { createOwnerSendTool, createSocialTools } from '../../shared/adapters/social/tools.js'

const SOURCE = 'chonkyfish-social'
const MAX_DELIVERIES = 256

function validateDeliveriesState(state) {
  if (!plain(state) || state.version !== 1 || !Array.isArray(state.deliveries) || state.deliveries.length > MAX_DELIVERIES) {
    fail('SOCIAL_DELIVERIES_INVALID')
  }
  const keys = new Set()
  for (const row of state.deliveries) {
    const d = row?.delivery
    if (
      !plain(row) || !text(row.key) || !text(row.sessionKey, 2048) || !text(row.identityRevision)
      || !text(row.connectionId) || !text(row.platform) || !plain(row.conversation)
      || !text(row.conversation.id) || !['direct', 'group', 'channel'].includes(row.conversation.type)
      || !text(row.sessionId) || row.key !== digest(JSON.stringify([row.sessionKey, row.identityRevision]))
      || keys.has(row.key) || !plain(d) || !text(d.batchId) || !text(d.messageId)
      || !['attempted', 'acknowledged'].includes(d.status) || !Number.isSafeInteger(d.fromSeq)
      || d.fromSeq < 1 || !Number.isSafeInteger(d.throughSeq) || d.throughSeq < d.fromSeq
    ) {
      fail('SOCIAL_DELIVERIES_INVALID')
    }
    if (d.eventOffset !== undefined && (!Number.isSafeInteger(d.eventOffset) || d.eventOffset < 0)) {
      fail('SOCIAL_DELIVERIES_INVALID')
    }
    if (d.format !== undefined && (d.format !== 'plain-user-v1' || !text(d.contentHash))) {
      fail('SOCIAL_DELIVERIES_INVALID')
    }
    keys.add(row.key)
  }
  return state
}

async function createDesktopSocialBridge({ runtime, service, peers, resources }) {
  const deliveriesFile = resources?.paths?.socialMainDeliveries || null
  const channelRepliesFile = resources?.paths?.socialChannelReplies || null
  const state = deliveriesFile
    ? validateDeliveriesState(await readJson(deliveriesFile, { version: 1, deliveries: [] }))
    : { version: 1, deliveries: [] }

  const queue = serial(32)
  const replies = channelRepliesFile
    ? await createChannelReply({ file: channelRepliesFile, service, syncDirectory: platform.syncDirectory })
    : null

  let closed = false
  let poisoned = false
  let closePromise = null
  let lastError = null
  let turnCounter = 0
  let pendingDelivery = null
  let currentTurn = null
  let activeGrant = null

  function active() {
    if (closed) fail('SOCIAL_BRIDGE_CLOSED')
    if (poisoned) fail('SOCIAL_BRIDGE_STORAGE_UNCERTAIN')
  }

  async function persist() {
    if (!deliveriesFile) return
    try {
      await writeJson(deliveriesFile, state, { syncDirectory: platform.syncDirectory })
    } catch {
      poisoned = true
      fail('SOCIAL_BRIDGE_STORAGE_UNCERTAIN')
    }
  }

  function revokeActiveGrant() {
    if (!activeGrant) return
    try { service.revokeScope(activeGrant.scope) } catch { /* ignore */ }
    activeGrant = null
  }

  function grantTurnScope(row) {
    revokeActiveGrant()
    const scope = service.issueScope({
      sessionId: runtime.sessionId,
      connectionId: row.connectionId,
      conversation: row.conversation,
    })
    if (scope.identityRevision !== row.identityRevision || scope.sessionKey !== row.sessionKey) {
      service.revokeScope(scope)
      fail('SOCIAL_SCOPE_STALE')
    }
    activeGrant = { scope, row }
    return scope
  }

  function toChannelReplyBlocks(entry) {
    if (Array.isArray(entry.tool_calls) && entry.tool_calls.length) {
      return entry.tool_calls.map(call => ({ type: 'tool-call', id: call.id, name: call.function?.name }))
    }
    const contentText = typeof entry.content === 'string'
      ? entry.content
      : Array.isArray(entry.content)
        ? entry.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
        : ''
    return [{ type: 'text', text: contentText }]
  }

  const unsubMessage = runtime.on('message', entry => {
    if (closed || !entry) return
    if (entry.role === 'user' && entry.source?.kind === SOURCE && pendingDelivery && entry.source.deliveryId === pendingDelivery.deliveryId) {
      pendingDelivery.messageId = entry.id
      if (replies) {
        void replies.register({
          sessionId: runtime.sessionId,
          inboundMessageId: entry.id,
          connectionId: pendingDelivery.connectionId,
          conversation: pendingDelivery.conversation,
          identityRevision: pendingDelivery.identityRevision,
          sessionKey: pendingDelivery.sessionKey,
          contentHash: pendingDelivery.contentHash,
          eventOffset: 0,
        })
      }
      return
    }
    if (!currentTurn?.isSocial) return
    if (entry.role === 'user' && !entry.source) {
      currentTurn.mixed = true
      revokeActiveGrant()
      replies?.onEvent(runtime.sessionId, {
        type: 'user/message',
        surfaceOp: 'append',
        data: { id: entry.id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: String(entry.content || '') }] },
      })
      return
    }
    if (entry.role === 'assistant') {
      replies?.onEvent(runtime.sessionId, {
        type: 'assistant/message',
        surfaceOp: 'append',
        data: {
          turn: currentTurn.turn,
          message: { id: entry.id, role: 'assistant', content: toChannelReplyBlocks(entry) },
        },
      })
    }
  })

  const unsubTurnStart = runtime.on('turn/start', ({ source } = {}) => {
    if (closed) return
    turnCounter += 1
    if (source?.kind === SOURCE && pendingDelivery && source.deliveryId === pendingDelivery.deliveryId) {
      const delivery = pendingDelivery
      currentTurn = {
        turn: turnCounter,
        isSocial: true,
        mixed: false,
        sentViaTool: false,
        deliveryMessageId: delivery.messageId,
      }
      try {
        grantTurnScope(delivery.row)
      } catch {
        revokeActiveGrant()
      }
      replies?.onEvent(runtime.sessionId, { type: 'turn/start', data: { turn: turnCounter } })
      replies?.onEvent(runtime.sessionId, {
        type: 'user/message',
        surfaceOp: 'append',
        data: { id: delivery.messageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: delivery.text }] },
      })
    } else {
      currentTurn = { turn: turnCounter, isSocial: false }
      revokeActiveGrant()
    }
  })

  const unsubTurnEnd = runtime.on('turn/end', ({ error } = {}) => {
    if (closed) return
    if (currentTurn?.isSocial) {
      revokeActiveGrant()
      const reasonKind = currentTurn.sentViaTool ? 'interrupted' : (error ? 'error' : 'completed')
      replies?.onEvent(runtime.sessionId, {
        type: 'turn/end',
        data: { turn: currentTurn.turn, reason: { kind: reasonKind } },
      })
    }
    currentTurn = null
  })

  function scopeForAgent() {
    if (closed || poisoned || !activeGrant) return null
    try {
      service.scopedIdentity(activeGrant.scope)
      return activeGrant.scope
    } catch {
      revokeActiveGrant()
      return null
    }
  }

  function markSentViaTool() {
    if (currentTurn?.isSocial) currentTurn.sentViaTool = true
  }

  function entryCommittedInRuntime(delivery) {
    const entries = runtime.getEntries?.() || []
    return entries.some(entry =>
      entry?.role === 'user'
      && (entry.id === delivery.messageId
        || entry.source?.deliveryId === delivery.messageId
        || (entry.source?.kind === SOURCE && entry.source?.batchId === delivery.batchId && entry.source?.connectionId === delivery.connectionId)),
    )
  }

  return {
    inspect() {
      return {
        available: !closed && !poisoned,
        reason: closed ? 'SOCIAL_BRIDGE_CLOSED' : poisoned ? 'SOCIAL_BRIDGE_STORAGE_UNCERTAIN' : undefined,
        mode: 'main-session-auto',
        deliveryFormat: 'plain-user-v1',
        replyMode: 'automatic-final',
        bindingCount: peers?.inspect?.().peerCount ?? 0,
        targetSessionId: runtime.sessionId,
        replies: replies?.inspect?.() ?? [],
        ...(lastError ? { lastError } : {}),
      }
    },
    scopeForAgent,
    markSentViaTool,
    async processReplies(sessionId) {
      active()
      if (sessionId !== undefined && !text(sessionId)) fail('SOCIAL_INVALID_INPUT')
      return replies ? replies.process(sessionId) : { pending: false }
    },
    view(input) {
      input = structuredClone(input)
      return queue(async () => {
        active()
        const probe = service.issueScope({
          sessionId: 'desktop-social-probe',
          connectionId: input.connectionId,
          conversation: input.conversation,
        })
        try {
          const key = digest(JSON.stringify([probe.sessionKey, probe.identityRevision]))
          let row = state.deliveries.find(item => item.key === key)
          if (row?.delivery.status === 'attempted') {
            if (!entryCommittedInRuntime(row.delivery)) fail('SOCIAL_DELIVERY_UNCERTAIN')
            await service.acknowledgeBatch(probe, {
              batchId: row.delivery.batchId,
              sessionKey: row.sessionKey,
              identityRevision: row.identityRevision,
              throughSeq: row.delivery.throughSeq,
            })
            row.delivery.status = 'acknowledged'
            await persist()
          }
          const batch = await service.readBatch(probe, { maxMessages: 1 })
          active()
          if (!batch) return { status: 'empty' }
          if (batch.messages.length !== 1) fail('SOCIAL_REPLY_BATCH_INVALID')
          const incoming = batch.messages[0]
          const ownerMain = incoming.conversation.type === 'direct' && peers?.isOwner(incoming, probe.identityRevision) === true
          if (!ownerMain) {
            return { status: 'pending', reason: 'SOCIAL_PEER_SESSION_UNAVAILABLE' }
          }
          if (runtime.isRunning()) {
            return { status: 'busy', sessionId: runtime.sessionId }
          }
          if (row?.delivery.batchId === batch.batchId) fail('SOCIAL_DELIVERY_UNCERTAIN')
          const identity = service.scopedIdentity(probe)
          const deliveryId = 'social-' + digest(JSON.stringify([key, batch.batchId]))
          const contentHash = digest(JSON.stringify([{ type: 'text', text: incoming.text }]))
          const next = {
            key,
            sessionKey: probe.sessionKey,
            identityRevision: probe.identityRevision,
            connectionId: probe.connectionId,
            platform: identity.platform,
            conversation: probe.conversation,
            sessionId: runtime.sessionId,
            delivery: {
              batchId: batch.batchId,
              messageId: deliveryId,
              fromSeq: batch.fromSeq,
              throughSeq: batch.throughSeq,
              eventOffset: 0,
              format: 'plain-user-v1',
              contentHash,
              status: 'attempted',
            },
          }
          const previousRow = row ? structuredClone(row) : null
          if (!row) {
            if (state.deliveries.length >= MAX_DELIVERIES) {
              const evict = state.deliveries.findIndex(item => item.delivery.status === 'acknowledged')
              if (evict < 0) fail('SOCIAL_DELIVERY_CAPACITY')
              state.deliveries.splice(evict, 1)
            }
            state.deliveries.push(next)
          } else {
            state.deliveries[state.deliveries.indexOf(row)] = next
          }
          row = next
          await persist()
          active()

          pendingDelivery = {
            deliveryId,
            connectionId: row.connectionId,
            conversation: row.conversation,
            identityRevision: row.identityRevision,
            sessionKey: row.sessionKey,
            contentHash,
            text: incoming.text,
            messageId: null,
            row,
          }
          let delivered
          try {
            delivered = await runtime.deliver(runtime.sessionId, incoming.text, {
              source: {
                kind: SOURCE,
                deliveryId,
                batchId: batch.batchId,
                connectionId: row.connectionId,
                platform: identity.platform,
                conversation: row.conversation,
              },
            })
          } finally {
            pendingDelivery = null
          }
          if (!delivered?.ok) {
            if (delivered?.error === 'agent-busy') {
              const idx = state.deliveries.indexOf(row)
              if (idx >= 0) {
                if (previousRow) state.deliveries[idx] = previousRow
                else state.deliveries.splice(idx, 1)
                await persist()
              }
              return { status: 'busy', sessionId: runtime.sessionId }
            }
            fail('SOCIAL_DELIVERY_UNCERTAIN')
          }
          if (delivered.messageId) row.delivery.messageId = delivered.messageId
          await service.acknowledgeBatch(probe, {
            batchId: batch.batchId,
            sessionKey: row.sessionKey,
            identityRevision: row.identityRevision,
            throughSeq: batch.throughSeq,
          })
          row.delivery.status = 'acknowledged'
          await persist()
          lastError = null
          return {
            status: 'viewed',
            sessionId: runtime.sessionId,
            batchId: batch.batchId,
            throughSeq: batch.throughSeq,
            sentAutomatically: false,
          }
        } catch (error) {
          lastError = publicError(error)
          throw error
        } finally {
          service.revokeScope(probe)
        }
      })
    },
    close() {
      if (closePromise) return closePromise
      closed = true
      revokeActiveGrant()
      try { unsubMessage?.() } catch { /* ignore */ }
      try { unsubTurnStart?.() } catch { /* ignore */ }
      try { unsubTurnEnd?.() } catch { /* ignore */ }
      const repliesClosing = replies?.close?.()
      closePromise = Promise.all([repliesClosing, queue(async () => {}, true)]).then(() => {})
      return closePromise
    },
  }
}

export async function install(runtime, context = {}) {
  const social = context.social
  const readOnly = Boolean(context.hostMode?.readOnly ?? runtime.readOnly)
  if (!social || readOnly) {
    return {
      close() {},
    }
  }

  let disposed = false
  const disposers = []
  const bridge = await createDesktopSocialBridge({
    runtime,
    service: social,
    peers: context.peers || null,
    resources: context.resources,
  })
  const pump = createMainDeliveryPump({
    service: social,
    bridge,
    retryMs: context.socialRetryMs ?? 2000,
  })

  const unsubTurnEnd = runtime.on('turn/end', () => {
    if (!disposed) pump.wake()
  })
  disposers.push(unsubTurnEnd)

  disposers.push(runtime.tools.register(createOwnerSendTool({ service: social }), {
    when: () => !disposed,
  }))

  const scopedTools = createSocialTools({
    service: social,
    scopeForAgent: () => (disposed ? null : bridge.scopeForAgent()),
  })
  for (const tool of scopedTools) {
    const wrapped = tool.name === 'social_send_message'
      ? {
        ...tool,
        async execute(args, exec) {
          const result = await tool.execute(args, exec)
          if (result?.ok && (result.result?.status === 'accepted' || result.result?.status === 'unknown')) {
            bridge.markSentViaTool()
          }
          return result
        },
      }
      : tool
    disposers.push(runtime.tools.register(wrapped, {
      when: () => !disposed && Boolean(bridge.scopeForAgent()),
    }))
  }

  return {
    bridge,
    pump,
    close() {
      disposed = true
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* ignore */ }
      }
      return Promise.allSettled([bridge.close(), pump.close()]).then(() => {})
    },
  }
}
