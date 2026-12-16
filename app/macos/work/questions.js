import { validAnswers } from '../../desktop/work/algorithms/answers.js'
import { element } from './elements.js'

// Keep unsent answers in this window only, including across thread switches.
const cards = new Map()
export function pruneQuestions(threads) {
  if (!cards.size) return
  const current = new Set(threads.flatMap(t => (t.approvals ?? []).map(a => a.id)))
  for (const id of cards.keys()) if (!current.has(id)) cards.delete(id)
}

function questionField(card, field, name, limit) {
  const group = element('fieldset')
  const multi = field.type === 'multi'
  const hint = multi ? '（多选 ' + field.min + '–' + field.max + ' 项）' : ''
  const title = (field.header ? field.header + ' · ' : '') + field.title + hint + (field.required ? '' : '（可选）')
  group.append(element('legend', title))
  card.append(group)
  const inputs = field.options.map(option => {
    const label = element('label'), control = element('input')
    control.type = multi ? 'checkbox' : 'radio'
    control.name = name
    const text = element('span', option.label)
    if (option.description) text.append(element('small', option.description))
    label.append(control, text)
    group.append(label)
    return control
  })
  let writeIn
  if (!inputs.length || field.other) {
    writeIn = element('input', '', 'question-answer')
    writeIn.type = field.secret ? 'password' : 'text'
    if (['number', 'integer'].includes(field.type)) writeIn.inputMode = 'decimal'
    writeIn.autocomplete = 'off'
    writeIn.maxLength = limit
    writeIn.placeholder = inputs.length ? '其他，请填写' : '输入回答'
    writeIn.setAttribute('aria-label', title + ' ' + writeIn.placeholder)
    writeIn.addEventListener('input', () => {
      if (writeIn.value.trim()) for (const input of inputs) input.checked = false
    })
    for (const input of inputs) input.addEventListener('change', () => { writeIn.value = '' })
    group.append(writeIn)
  }
  return () => {
    if (writeIn?.value.trim()) return writeIn.value
    const selected = inputs.flatMap((input, i) => input.checked ? [i] : [])
    return selected.length || (multi && field.required) ? selected : null
  }
}

export function questionCard(request, limit, answer) {
  if (cards.has(request.id)) return cards.get(request.id)
  const card = element('section', '', 'approval work-questions')
  const fields = request.questions
  const read = fields.map((field, i) => questionField(card, field, request.id + '-' + i, limit))
  const actions = element('div', '', 'options')
  const cancel = element('button', '取消', 'cf-btn is-ghost is-sm')
  const submit = element('button', '提交回答', 'cf-btn is-primary is-sm')
  const error = element('span')
  error.setAttribute('role', 'status')
  cancel.onclick = () => answer([])
  submit.onclick = () => {
    const answers = read.map(get => get())
    if (!validAnswers(fields, answers, limit)) {
      error.textContent = '请检查必填项、选项数量和回答格式。'
      return
    }
    error.textContent = ''
    answer(answers)
  }
  actions.append(error, cancel, submit)
  card.append(actions)
  cards.set(request.id, card)
  return card
}
