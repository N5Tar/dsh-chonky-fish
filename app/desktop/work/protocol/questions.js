// T3 Code v0.1.13: AntigravityProtocol, elicitationForm and CodexAdapterV2.
// Keep native field ids and values here. The work window sees only labels.
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { validAnswers } from '../algorithms/answers.js'
import { isRecord } from './rpc.js'

const limits = DESKTOP.work
const text = value => typeof value === 'string' && value.trim()
const cancel = { action: 'cancel' }
const decline = { action: 'decline' }

function field(id, title, type, entries = [], extra = {}) {
  if (!text(id) || !text(title) || !Array.isArray(entries) || entries.length > limits.maxApprovalOptions) return
  if ((type === 'choice' || type === 'multi') && !entries.length) return
  const values = [], options = []
  for (const entry of entries) {
    const label = text(entry?.label)
    if (!label || !(typeof entry.value === 'string' || typeof entry.value === 'boolean') || values.includes(entry.value)) return
    values.push(entry.value)
    const description = text(entry.description)
    options.push({ label, ...(description && description !== label && { description }) })
  }
  const { other, ...meta } = extra
  return { id, values, other, question: { title: title.trim(), type, required: true, options, ...meta,
    ...(other && { other: true }) } }
}

async function ask(rpc, fields) {
  if (!rpc.options.ask || !fields.length || fields.length > limits.maxApprovalOptions ||
      fields.some(f => !f) || new Set(fields.map(f => f.id)).size !== fields.length) return
  const questions = fields.map(f => f.question)
  const payload = JSON.stringify(questions)
  if (payload.length > limits.maxApprovalChars || /[\u202a-\u202e\u2066-\u2069]/u.test(payload)) return
  const answers = await rpc.options.ask(questions)
  if (!validAnswers(questions, answers, limits.maxDraftChars)) return null
  const pairs = []
  for (const [index, answer] of answers.entries()) {
    if (answer === null) continue
    const { id, values, question, other } = fields[index]
    if (typeof answer === 'string') {
      const numeric = ['integer', 'number'].includes(question.type)
      pairs.push([other || id, numeric ? Number(answer) : answer])
    } else {
      const selected = answer.map(n => values[n])
      pairs.push([id, question.type === 'multi' ? selected : selected[0]])
    }
  }
  return Object.fromEntries(pairs)
}

function acpField(id, property, required, fallback) {
  if (!isRecord(property)) return
  const title = text(property.description) || text(property.title) || fallback
  const extra = { required }
  if (property.type === 'boolean') {
    return field(id, title, 'choice', [{ value: true, label: '是' }, { value: false, label: '否' }], extra)
  }
  if (property.type === 'number' || property.type === 'integer') return field(id, title, property.type, [], extra)
  if (property.type === 'string' && property.enum == null && property.oneOf == null) return field(id, title, 'text', [], extra)
  const multi = property.type === 'array'
  if (!multi && property.type !== 'string') return
  const schema = multi ? property.items : property
  if (!isRecord(schema)) return
  const titled = multi ? schema.anyOf : schema.oneOf
  const values = titled ?? schema.enum
  if (!Array.isArray(values) || values.length > limits.maxApprovalOptions) return
  const options = values.map(item => titled
    ? { value: item?.const, label: text(item?.title) || item?.const, description: item?.description }
    : { value: item, label: item })
  if (multi) {
    const min = property.minItems ?? 0, max = property.maxItems ?? options.length
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || max < 1 || min > Math.min(options.length, max)) return
    Object.assign(extra, { min, max })
  }
  return field(id, title, multi ? 'multi' : 'choice', options, extra)
}

export async function agyForm(rpc, params) {
  const schema = params?.requestedSchema
  if (params?.sessionId !== rpc.identity.sessionId || params.mode !== 'form' ||
      !isRecord(schema?.properties) || (schema.required != null && !Array.isArray(schema.required))) return decline
  const required = new Set(schema.required ?? [])
  const entries = Object.entries(schema.properties)
  if (entries.length > limits.maxApprovalOptions || [...required].some(id => !Object.hasOwn(schema.properties, id))) return decline
  const fields = entries.map(([id, p]) => acpField(id, p, required.has(id), params.message))
  if (fields.some(f => !f)) return decline
  // agy emits q0 and q0_other for a single question with a write-in answer.
  const folded = new Set()
  for (const entry of fields) {
    const { id, question } = entry
    if (question.type !== 'choice' || question.required) continue
    const other = fields.find(f => [id + '__other', id + '_other'].includes(f.id) &&
      f.question.type === 'text' && !f.question.required)
    if (other) {
      entry.other = other.id
      question.other = true
      folded.add(other)
    }
  }
  const content = await ask(rpc, fields.filter(f => !folded.has(f)))
  if (content === undefined) return decline
  return content === null ? cancel : { action: 'accept', content }
}

export async function agyInteraction(rpc, { toolCall, options }) {
  if (!Array.isArray(options) || options.length > limits.maxApprovalOptions) return
  const question = field(toolCall.toolCallId, toolCall.title || '请选择', 'choice',
    options.map(o => ({ label: text(o?.name) || o?.optionId, value: o?.optionId })))
  const result = await ask(rpc, [question])
  return result?.[toolCall.toolCallId]
}

export function handleCodexQuestion(rpc, msg, matches) {
  if (msg.method !== 'item/tool/requestUserInput' || msg.id == null) return false
  const empty = { answers: {} }
  rpc.handle(msg, { result: empty }, async () => {
    const questions = msg.params?.questions
    if (!matches || !Array.isArray(questions) || questions.length > limits.maxApprovalOptions) return empty
    const fields = questions.map(q => {
      const options = q?.options ?? []
      if (!Array.isArray(options) || options.length > limits.maxApprovalOptions) return
      return field(q?.id, q?.question, options.length ? 'choice' : 'text',
        options.map(o => ({ label: o?.label, value: o?.label, description: o?.description })),
        { header: text(q?.header) || '', other: q?.isOther ? q.id : undefined, secret: q?.isSecret === true })
    })
    const content = await ask(rpc, fields)
    if (!content) return empty
    return { answers: Object.fromEntries(Object.entries(content).map(([id, value]) => [id, { answers: [value] }])) }
  })
  return true
}
