import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createScheduleRepository } from '../../../../shared/storage/schedule/repository.js'
import { createScheduleService } from '../../../../../core/modules/schedule/service.js'
import { createScheduleHost } from '../host.js'
import { handleScheduleRequest } from '../http.js'
import { NUDGE_SOURCE } from '../../../../../core/modules/proactive/narration.js'
import { createNudgeMessage } from '../../proactive/delivery.js'

{
  const message = createNudgeMessage('hello', {
    kind: 'chonkyfish-schedule',
    form: 'notice',
    scheduleId: 's1',
    fireId: 'f1',
    title: 't',
  })
  assert.equal(message.source.kind, 'chonkyfish-schedule')
  assert.equal(createNudgeMessage('x').source.kind, NUDGE_SOURCE.kind)
}

const dir = await mkdtemp(join(tmpdir(), 'fish-schedule-host-'))
const path = join(dir, 'schedule.json')
const proactive = join(dir, 'proactive.json')
await writeFile(proactive, JSON.stringify({ version: 2, activeSessionId: 'fish-session' }), 'utf8')

let nowMs = Date.parse('2026-11-23T04:00:00.000Z')
let nextId = 0
const repository = createScheduleRepository({ path })
const service = createScheduleService({
  repository,
  now: () => nowMs,
  idFactory: () => `fixed-id-${++nextId}`,
})

await service.create({
  title: '提醒',
  prompt: '该喝水了',
  recurrence: 'once',
  at: '2099-01-01T12:00',
  timezone: 'Asia/Shanghai',
})

const http = await handleScheduleRequest({ service, method: 'GET' })
assert.equal(http.status, 200)
assert.equal(http.body.items.length, 1)
assert.equal(http.body.items[0].title, '提醒')

const forbidden = await handleScheduleRequest({ service, method: 'POST' })
assert.equal(forbidden.status, 405)

const deliveries = []
let timers = []
const host = createScheduleHost({
  service,
  now: () => nowMs,
  getActiveSessionId: () => 'fish-session',
  deliver: async (sessionId, text, options) => {
    deliveries.push({ sessionId, text, source: options?.source })
    return { ok: true, messageId: 'm1' }
  },
  setTimeoutFn: (fn, ms) => {
    const handle = { ms, fn }
    timers.push(handle)
    return handle
  },
  clearTimeoutFn: (handle) => {
    timers = timers.filter((row) => row !== handle)
  },
})

// Boot 首轮 missSkip（无过点）
await host.scan()
assert.equal(deliveries.length, 0)

// 长等待时定时器按 30s 切片，且系统休眠后墙钟跳过目标时刻时醒来立刻补发（不 missSkip）
{
  const dueAt = new Date(nowMs + 8 * 3600 * 1000).toISOString()
  await repository.update((doc) => {
    doc.items[0] = {
      ...doc.items[0],
      at: dueAt,
      nextFireAt: dueAt,
      enabled: true,
    }
    return doc
  })
  await host.rearm()
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 30_000, '长间隔必须切片不超过 30s')

  // 只过 30s 墙钟：未到点，继续续下一个切片而不误发
  nowMs += 30_000
  timers.shift().fn()
  await Promise.resolve()
  assert.equal(deliveries.length, 0)
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 30_000)

  // 模拟电脑休眠 10 小时醒来，切片到期时核对墙钟已过点并立刻投递
  nowMs += 10 * 3600 * 1000
  timers.shift().fn()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].text, '该喝水了')

  // 为后续测试用例恢复一条未来 once 日程
  await service.create({
    title: '提醒',
    prompt: '该喝水了',
    recurrence: 'once',
    at: '2099-01-01T12:00',
    timezone: 'Asia/Shanghai',
  })
  const createdList = await service.list()
  const latestItem = createdList.items[createdList.items.length - 1]
  await repository.update((doc) => {
    doc.items = [latestItem]
    return doc
  })
}

// 之后再变 due，常规扫描应投递（不再 missSkip）
await repository.update((doc) => {
  doc.items[0] = {
    ...doc.items[0],
    at: new Date(nowMs - 1000).toISOString(),
    nextFireAt: new Date(nowMs - 1000).toISOString(),
    enabled: true,
  }
  return doc
})

await host.scan()
assert.equal(deliveries.length, 2)
assert.equal(deliveries[1].text, '该喝水了')
assert.equal(deliveries[1].source.kind, 'chonkyfish-schedule')
assert.equal(deliveries[1].source.form, 'notice')

const after = (await service.list()).items[0]
assert.equal(after.enabled, false)
assert.equal(after.nextFireAt, null)

host.close()
await rm(dir, { recursive: true, force: true })
console.log('schedule host: ok')
