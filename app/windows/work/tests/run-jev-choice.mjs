import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { chooseAction } from '../../../desktop/work/algorithms/jev-choice.js'
import { parseRequest, proposals } from '../../../desktop/work/algorithms/jev-search.js'

const max = DESKTOP.work.browserControl.jev.maxOptions
const width = max - 1
const defer = Object.freeze({ op: 'defer', label: 'Ask the agent' })
const overflow = () => Object.assign(Error('request too long'), { code: 'JEV_INPUT' })

function proposal(count, suffix = '') {
  const actions = Array.from({ length: count }, (_, i) =>
    Object.freeze({ op: 'navigate', ref: 'link-' + i, label: 'Open ' + i + suffix }))
  return { state: 'Page', question: 'Which link?', choices: Object.freeze([...actions, defer]) }
}

test('the native limit includes defer, with no cutoff on the chosen probability', async () => {
  const p = proposal(width)
  const worker = { async decide(...args) {
    assert.deepEqual(args, [p.state, p.question, p.choices.map(c => c.label)])
    return { index: width - 1, ms: 1.25, probabilities: Array(max).fill(1 / max) }
  } }
  const result = await chooseAction(worker, p)
  assert.equal(result.action, p.choices[width - 1])
  assert.equal(result.ms, 1.25)
  assert.equal((await chooseAction(worker, proposal(0))).action, defer)
})

test('a link beyond the first native batch reaches the model with its original locator', async () => {
  const request = parseRequest('在必应搜索“river fork”，找到对应的 GitLab 项目。')
  const controls = Array.from({ length: max + 3 }, (_, i) => ({
    kind: 'link', name: 'Team ' + i + ' / RiverFork', ref: 'link-' + i,
    href: 'https://gitlab.com/team' + i + '/riverfork',
  }))
  const frame = { url: 'https://www.bing.com/search?q=river+fork', title: '搜索结果', controls }
  const p = proposals(request, frame, { submitted: new Set([request.query]), visited: new Set() })
  assert.equal(p.choices.length, controls.length + 1)
  const target = controls.at(-1)
  const { action } = await chooseAction({ async decide(_state, _question, labels) {
    const index = labels.findIndex(label => label.includes(target.name))
    return { index: index < 0 ? labels.length - 1 : index, ms: 3 }
  } }, p)
  assert.equal(action.href, target.href)
  assert.equal(action.ref, target.ref)
})

test('all candidates compete in source order through multiple rounds, with cumulative latency', async () => {
  const p = proposal(width ** 2 + 2)
  const calls = []
  const signal = new AbortController().signal
  const result = await chooseAction({ async decide(state, question, labels) {
    assert.equal(state, p.state)
    assert.equal(question, p.question)
    assert.ok(labels.length >= 2 && labels.length <= max)
    assert.equal(labels.at(-1), defer.label)
    calls.push(labels.slice(0, -1))
    return { index: labels.length - 2, ms: calls.length }
  } }, p, signal)
  const first = calls.slice(0, width + 1)
  assert.deepEqual(first.flat(), p.choices.slice(0, -1).map(c => c.label))
  assert.deepEqual(calls.slice(width + 1, -1).flat(), first.map(group => group.at(-1)))
  assert.deepEqual(calls.at(-1), [calls.at(-3).at(-1), calls.at(-2).at(-1)])
  assert.equal(result.action, p.choices.at(-2))
  assert.equal(result.ms, calls.length * (calls.length + 1) / 2)
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('a group may defer without hiding later choices, and the final can still defer', async () => {
  const p = proposal(2 * width + 1)
  const calls = []
  const result = await chooseAction({ async decide(_state, _question, labels) {
    calls.push(labels)
    return { index: calls.length === 1 || calls.length === 4 ? labels.length - 1 : 0, ms: 5 }
  } }, p)
  assert.deepEqual(calls[3], [p.choices[width].label, p.choices[2 * width].label, defer.label])
  assert.equal(result.action, defer)
  assert.equal(result.ms, 20)
})

test('context overflow shrinks the batch without losing or shortening any label', async () => {
  const p = proposal(3 * width + 2, '检索'.repeat(110))
  const accepted = []
  let retries = 0
  const result = await chooseAction({ async decide(_state, _question, labels) {
    if (2 * labels.join('\n').length > 2048) {
      retries++
      throw overflow()
    }
    accepted.push(labels.slice(0, -1))
    return { index: labels.length - 2, ms: 2.5 }
  } }, p)
  assert.ok(retries > 0)
  assert.deepEqual(accepted.flat().slice(0, p.choices.length - 1), p.choices.slice(0, -1).map(c => c.label))
  assert.equal(result.action, p.choices.at(-2))
  assert.equal(result.ms, accepted.length * 2.5)
})

test('irreducible context overflow cannot silently pick the first candidate or loop', async () => {
  let attempts = 0
  const result = await chooseAction({ async decide(_state, _question, labels) {
    assert.ok(++attempts <= 3)
    if (labels.length > 2) throw overflow()
    return { index: 0, ms: 2 }
  } }, proposal(2))
  assert.equal(result.action, defer)
  assert.equal(result.ms, 4)
})

test('cancellation returns before native inference finishes and discards its late result', async () => {
  const pending = Promise.withResolvers()
  const controller = new AbortController()
  const p = proposal(width + 1)
  let calls = 0
  const worker = { decide() { calls++; return pending.promise } }
  const decision = chooseAction(worker, p, controller.signal)
  controller.abort()
  await assert.rejects(decision, { name: 'AbortError' })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  pending.resolve({ index: 0, ms: 1 })
  await assert.rejects(chooseAction(worker, p, controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('a simultaneous abort wins and a failed worker or invalid answer is never retried', async () => {
  const p = proposal(width + 1)
  const controller = new AbortController()
  const result = chooseAction({ decide() {
    controller.abort()
    return { index: 0, ms: 1 }
  } }, p, controller.signal)
  await assert.rejects(result, { name: 'AbortError' })
  let attempts = 0
  await assert.rejects(chooseAction({ decide() { attempts++; throw Error('worker stopped') } }, p), /worker stopped/)
  assert.equal(attempts, 1)
  await assert.rejects(chooseAction({ decide() { return { index: max } } }, p), /无效选项/)
})
