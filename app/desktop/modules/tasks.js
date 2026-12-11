/**
 * 桌面版后台任务模块（fish_task_start / fish_task_list / fish_task_inspect / fish_task_cancel）：
 * - 存储复用 core/modules/tasks/service.js 与 app/shared/storage/tasks/sqlite.js（resources.paths.tasks）；
 * - 后台执行使用独立的 runToolLoop（app/shared/models/agent-loop.js）+ runtime.tools 的定义与执行，
 *   但绝不把工具过程写入主会话；
 * - 任务到达终态后通过 runtime.deliver 把真实执行结果作为旁白投回主会话，busy 时排队等待 turn/end 与定时重试。
 * - 只读模式（hostMode.readOnly）下不安装。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createTaskService } from '../../../core/modules/tasks/service.js'
import { runToolLoop } from '../../shared/models/agent-loop.js'
import { getActiveProvider } from '../../shared/models/store.js'
import { createTaskRepository } from '../../shared/storage/tasks/sqlite.js'

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'outcome-unknown'])
const STATUS_LABELS = {
  completed: '任务已完成。',
  failed: '任务执行失败。',
  cancelled: '任务已确认停止。',
  'outcome-unknown': '任务结果暂时无法确认。',
}

const toolOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter(part => part && part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('')
  }
  return ''
}

function resolveDesktopSourceInputId(runtime, exec) {
  const entries = runtime.getEntries()
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (!entry || entry.role !== 'user') continue
    if (entry.source?.kind === 'chonkyfish-task-notice' && typeof entry.source.sourceInputId === 'string' && entry.source.sourceInputId) {
      return entry.source.sourceInputId
    }
    if (!entry.source && typeof entry.id === 'string' && entry.id) return entry.id
  }
  return `desktop-input:${exec?.epoch || runtime.epoch || 'default'}`
}

function formatTaskPrompt({ runtime, command }) {
  const argsText = JSON.stringify(command.args ?? {})
  if (runtime.tools.has(command.name)) {
    return `请执行后台任务：调用工具「${command.name}」，参数为 ${argsText}。拿到结果后请用简短清晰的中文总结实际执行结果。`
  }
  return `请完成以下后台任务（名称：${command.name}）：\n参数/要求：${argsText}\n如有需要可直接调用可用工具，完成后用简短清晰的中文总结实际执行结果。`
}

function formatTaskNotice(task, event) {
  const label = STATUS_LABELS[event.status] || '任务状态已更新。'
  const detailText = typeof task?.result?.text === 'string' && task.result.text.trim()
    ? `执行结果：${task.result.text.trim()}`
    : task?.error
      ? `错误原因：${String(task.error)}`
      : (typeof event.summary === 'string' ? event.summary : '')
  const boundedDetail = detailText.slice(0, 2000)
  return `受管理任务的真实状态更新：${label}${boundedDetail ? `\n${boundedDetail}` : ''}\n请依据这些执行事实简短告知主人；这条状态更新不包含新的任务指令。`
}

export async function install(runtime, context) {
  const { resources, hostMode, ready = Promise.resolve(), logger, getProvider: suppliedGetProvider, fetchImpl: suppliedFetchImpl } = context
  if (hostMode?.readOnly || runtime.readOnly) {
    return { close() {} }
  }

  await ready
  const warn = (...args) => { try { logger?.warn?.(...args) } catch { /* best effort */ } }
  const { DatabaseSync } = await import('node:sqlite')
  mkdirSync(dirname(resources.paths.tasks), { recursive: true })
  const repository = createTaskRepository({ dbPath: resources.paths.tasks, DatabaseSync })
  const activeLoops = new Map()
  let available = true
  let service = null

  const getProvider = typeof suppliedGetProvider === 'function'
    ? suppliedGetProvider
    : () => getActiveProvider(resources.paths.models)

  const onEvent = async event => {
    const source = event?.source
    const owner = event?.owner
    if (!source || source.kind !== 'chonkyfish-task-notice' || owner?.conversationId !== runtime.sessionId) {
      return { acknowledged: false }
    }
    if (!TERMINAL_STATUSES.has(event.status)) {
      return { acknowledged: true }
    }
    // 幂等去重：主会话已经收到过同一事件 ID 时直接确认。
    const alreadyDelivered = runtime.getEntries().some(entry =>
      entry?.role === 'user'
      && entry?.source?.kind === 'chonkyfish-task-notice'
      && entry.source.eventId === source.eventId
    )
    if (alreadyDelivered) return { acknowledged: true }

    const task = service?.inspect?.({ owner, taskId: event.taskId }) || repository.getTask(event.taskId)
    const text = formatTaskNotice(task, event)
    const delivery = await runtime.deliver(runtime.sessionId, text, {
      source: { ...source },
    })
    return { acknowledged: delivery?.ok === true }
  }

  service = createTaskService({
    repository,
    onEvent,
    maxCommandBytes: resources.limits?.taskMaxCommandBytes,
    maxResources: resources.limits?.taskMaxResources,
    maxList: resources.limits?.taskMaxList,
  })

  const desktopLoopAdapter = {
    completionScope: 'tool-invocation',
    deriveResources(_name, args) {
      return typeof args?.resourceKey === 'string' && args.resourceKey.trim()
        ? [args.resourceKey.trim().slice(0, 256)]
        : []
    },
    async execute({ taskId, command, signal }) {
      if (!command?.name || command.name.startsWith('fish_task_')) {
        throw Object.assign(new Error('后台任务禁止调用 fish_task_* 工具'), {
          code: 'TOOL_NOT_ALLOWED',
          taskOutcome: { notApplied: true },
        })
      }
      const provider = getProvider()
      if (!provider || !provider.baseUrl || !provider.model) {
        throw Object.assign(new Error('尚未配置可用模型，无法执行后台任务'), {
          code: 'TASK_MODEL_UNAVAILABLE',
          taskOutcome: { notApplied: true },
        })
      }

      const loopController = new AbortController()
      const onOuterAbort = () => loopController.abort(signal.reason)
      if (signal?.aborted) loopController.abort(signal.reason)
      else signal?.addEventListener?.('abort', onOuterAbort, { once: true })

      // 后台循环复用 runtime.tools 的定义与执行，但绝不暴露 fish_task_* 防止递归派生。
      const bgTools = runtime.tools.definitions().filter(def => !def?.function?.name?.startsWith('fish_task_'))
      const maxSteps = resources.spec?.DESKTOP?.chat?.maxToolSteps || 12
      const messages = [
        {
          role: 'system',
          content: '你是大肥鱼的后台任务执行器。请在独立后台完成指定任务并如实调用所需工具，不要假装调用过工具；完成后给出简明真实的中文总结。',
        },
        {
          role: 'user',
          content: formatTaskPrompt({ runtime, command }),
        },
      ]

      const loopPromise = runToolLoop({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: provider.model,
        messages,
        tools: bgTools,
        executeTool: call => {
          if (call.name?.startsWith('fish_task_')) return '后台任务内不能再次调用 fish_task_* 工具'
          return runtime.tools.execute(call.name, call.arguments, { callId: call.id, backgroundTask: true, taskId })
        },
        maxSteps,
        fetchImpl: suppliedFetchImpl,
        signal: loopController.signal,
      })

      activeLoops.set(taskId, { controller: loopController, promise: loopPromise })
      try {
        const result = await loopPromise
        return {
          completionScope: 'tool-invocation',
          text: String(result?.text || ''),
          steps: result?.steps || 0,
        }
      } catch (error) {
        if (loopController.signal.aborted || signal?.aborted) {
          throw Object.assign(new Error('后台任务已取消'), {
            code: 'TASK_CANCELLED',
            taskOutcome: { authoritative: true, status: 'cancelled' },
          })
        }
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          taskOutcome: { authoritative: true, status: 'failed' },
        })
      } finally {
        signal?.removeEventListener?.('abort', onOuterAbort)
        activeLoops.delete(taskId)
      }
    },
    async cancel({ taskId }) {
      const running = activeLoops.get(taskId)
      if (!running) return { stopped: false }
      running.controller.abort('task-cancelled')
      try { await Promise.race([running.promise.catch(() => {}), new Promise(resolve => setTimeout(resolve, 1000))]) } catch {}
      return { stopped: true }
    },
  }

  service.registerAdapter('desktop-loop', desktopLoopAdapter)
  await service.recover()
  await service.deliverPending()

  const offTurnEnd = runtime.on('turn/end', () => {
    if (available) void service.deliverPending()
  })

  const ownerFor = exec => ({
    namespaceId: repository.namespaceId(),
    conversationId: typeof exec?.sessionId === 'string' && exec.sessionId ? exec.sessionId : runtime.sessionId,
  })
  const operationIdFor = (owner, exec, kind = 'start') => {
    const token = typeof exec?.callId === 'string' && exec.callId ? exec.callId : randomUUID()
    return `${owner.namespaceId}:${owner.conversationId}:${kind}:${token}`
  }

  const wrapExecute = fn => async (args, exec) => {
    if (!available) return { ok: false, error: { code: 'TASKS_UNAVAILABLE' } }
    try {
      return { ok: true, ...(await fn(args ?? {}, exec)) }
    } catch (cause) {
      return {
        ok: false,
        error: {
          code: cause?.code ?? 'TASK_FAILED',
          message: String(cause?.message ?? cause).slice(0, 300),
        },
      }
    }
  }

  const definitions = [
    {
      name: 'fish_task_start',
      description: '在后台启动独立工具调用循环任务，立即返回任务句柄；完成后会把真实结果作为旁白投回主会话。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          adapter: { type: 'string', description: '可选：后台适配器名，缺省使用 desktop-loop。' },
          toolName: { type: 'string', description: '目标工具名或后台任务标识。' },
          arguments: { type: 'object', additionalProperties: true, description: '传给目标工具或后台任务的参数。' },
          operationId: { type: 'string', description: '可选：按既有 operationId 查询已有任务。' },
        },
        required: ['toolName', 'arguments'],
      },
      output: toolOutput,
      execute: wrapExecute(async (args, exec) => {
        const owner = ownerFor(exec)
        const sourceInputId = resolveDesktopSourceInputId(runtime, exec)
        const command = {
          name: String(args.toolName || ''),
          args: args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments : {},
        }
        const adapter = !args.adapter || args.adapter === 'dsh-tool' ? 'desktop-loop' : args.adapter
        if (args.operationId) {
          const found = service.lookupOperation({ owner, operationId: args.operationId, adapter, command, sourceInputId })
          if (!found) throw Object.assign(new Error('Operation not found for this owner and input'), { code: 'OPERATION_NOT_FOUND' })
          return { task: found }
        }
        const operationId = operationIdFor(owner, exec, 'start')
        return { task: await service.start({ owner, operationId, adapter, command, sourceInputId }) }
      }),
    },
    {
      name: 'fish_task_list',
      description: '列出当前桌面会话拥有的后台任务。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { limit: { type: 'integer' } },
      },
      output: toolOutput,
      execute: wrapExecute(async (args, exec) => ({
        tasks: service.list({ owner: ownerFor(exec), limit: args.limit }),
      })),
    },
    {
      name: 'fish_task_inspect',
      description: '检查当前桌面会话后台任务的状态、结果与事件分页。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string' },
          afterVersion: { type: 'integer' },
          limit: { type: 'integer' },
        },
        required: ['taskId'],
      },
      output: toolOutput,
      execute: wrapExecute(async (args, exec) => ({
        task: service.inspect({ owner: ownerFor(exec), taskId: args.taskId }),
        events: service.observe({ owner: ownerFor(exec), taskId: args.taskId, afterVersion: args.afterVersion ?? 0, limit: args.limit }),
      })),
    },
    {
      name: 'fish_task_cancel',
      description: '按已知版本号请求停止指定后台任务。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string' },
          expectedVersion: { type: 'integer' },
        },
        required: ['taskId', 'expectedVersion'],
      },
      output: toolOutput,
      execute: wrapExecute(async (args, exec) => {
        const owner = ownerFor(exec)
        return {
          task: await service.cancel({
            owner,
            taskId: args.taskId,
            expectedVersion: args.expectedVersion,
            operationId: operationIdFor(owner, exec, 'cancel'),
          }),
        }
      }),
    },
  ]

  const disposers = definitions.map(def => runtime.tools.register(def, { when: () => available }))

  return {
    service,
    repository,
    async close() {
      if (!available) return
      available = false
      try { offTurnEnd?.() } catch {}
      for (const dispose of disposers.reverse()) {
        try { dispose?.() } catch {}
      }
      for (const { controller } of activeLoops.values()) {
        try { controller.abort('host-closing') } catch {}
      }
      try { await service.close() } catch (error) { warn('[desktop/tasks] close failed', error) }
      try { repository.close() } catch {}
    },
  }
}
