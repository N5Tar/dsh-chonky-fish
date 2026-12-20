import { driverOf, providerId } from '../../work/algorithms/provider-settings.js'
import { element, get, providerLabel } from './timeline.js'
import { effortLabel, modelOptions, selectedOption } from './model-options.js'

const labelOf = (state, id) => state.providers?.[id]?.name || providerLabel[id] || id
const providerButton = id => get('modelGroups').querySelector('[data-cli="' + id + '"]')
const cliDefault = { id: '', name: '跟随 CLI 设置' }

function optionRow(name, selected, isDefault) {
  const row = element('button', '', 'cf-dropdown-option')
  row.classList.toggle('is-selected', selected)
  row.type = 'button'
  row.tabIndex = -1
  row.append(element('span', name, 'cf-dropdown-option-text'))
  if (isDefault && !selected) row.append(element('small', '默认'))
  if (selected) row.append(get('check-icon').content.cloneNode(true))
  return row
}

// As in T3 Code, ordinary levels fill a rising scale. Special levels keep
// their names so e.g. Ultra and Persistent cannot be mistaken for XHigh.
function renderScale({ choice, level }) {
  const glyph = get('effortGlyph')
  const levels = choice?.efforts?.filter(id => !['none', 'off', 'max', 'ultra', 'persistent', 'default'].includes(id)) || []
  const key = JSON.stringify([level, levels])
  if (glyph.dataset.scale === key) return
  glyph.dataset.scale = key
  glyph.replaceChildren()
  delete glyph.dataset.label
  if (!level) return
  if (!levels.includes(level) || levels.length < 2 || levels.length > 7) {
    glyph.textContent = effortLabel(level)
    return
  }
  glyph.dataset.label = effortLabel(level)
  const selected = levels.indexOf(level)
  levels.forEach((_, i) => glyph.append(element('i', '', i <= selected ? 'filled' : '')))
}

export function createModelPicker(workspace) {
  const button = get('modelPicker'), menu = get('modelMenu'), list = get('modelList')
  const search = get('modelSearch'), refresh = get('refreshModels'), groups = get('modelGroups')
  const efforts = get('effortList')
  let providers = Object.keys(providerLabel), groupKey
  function syncGroups(state) {
    const ids = [...new Set([...Object.keys(providerLabel), ...Object.keys(state.providers || {}).filter(providerId)])]
      .filter(id => (!state.providerSettings || state.providers?.[id]) && !state.providers?.[id]?.disabled)
    const next = JSON.stringify(ids.map(id => [id, labelOf(state,id), state.providers?.[id]?.color]))
    if (next === groupKey) return
    groupKey = next
    providers = ids
    if (!ids.includes(group)) group = ids[0]
    groups.replaceChildren(...ids.map(id => {
      const tab = element('button')
      tab.type = 'button'
      tab.setAttribute('aria-pressed', 'false')
      const icon = get('sidebar-' + driverOf(id)).content.firstElementChild.cloneNode(true)
      icon.classList.add('cli-icon')
      icon.setAttribute('aria-hidden', 'true')
      tab.dataset.cli = id
      const label = element('span', labelOf(state, id), 'truncate')
      tab.append(icon, label)
      tab.style.color = state.providers?.[id]?.color || ''
      tab.onclick = () => showGroup(id)
      return tab
    }))
  }
  let current, group, active, signature
  let visible = [], navigated = false

  function place() {
    if (menu.hidden) return
    const rect = button.getBoundingClientRect()
    menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, rect.top - menu.offsetHeight - 7) + 'px'
  }

  function highlight(row, scroll = false) {
    active?.classList.remove('highlight')
    active = row
    if (!row) return search.removeAttribute('aria-activedescendant')
    row.classList.add('highlight')
    search.setAttribute('aria-activedescendant', row.id)
    if (scroll) row.scrollIntoView({ block: 'nearest' })
  }

  function close(focus = false) {
    if (menu.hidden) return
    menu.hidden = true
    button.setAttribute('aria-expanded', 'false')
    highlight(null)
    if (focus) get('draft').focus({ preventScroll: true })
  }

  function focusLevel() {
    const row = efforts.querySelector('[tabindex="0"]') || search
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  }

  function choose(row) {
    if (!row || menu.hidden || !visible.includes(row)) return
    const { provider, model, effort } = row.dataset
    group = provider
    navigated = false
    workspace.action('setModel', { provider, model, effort })
    focusLevel()
  }

  function renderEfforts(state, thread, { choice, level, name }) {
    const focused = efforts.contains(document.activeElement)
    const title = get('effortModel')
    title.textContent = thread.model ? name : labelOf(state, thread.provider)
    title.title = title.textContent
    const levels = choice?.efforts || []
    const children = document.createDocumentFragment()
    if (!levels.length) {
      const info = state.providers?.[thread.provider]
      const note = !thread.model ? '选择具体模型后可查看支持的档位。'
        : choice ? '此模型不支持调整思考强度。'
        : info?.modelsStatus === 'loading' ? '正在读取模型…' : '无法读取此模型的档位。'
      children.append(element('div', note, 'model-note'))
    }
    for (const id of levels) {
      const selected = id === level
      const row = optionRow(effortLabel(id), selected, id === choice.defaultEffort)
      row.setAttribute('role', 'radio')
      row.setAttribute('aria-checked', String(selected))
      row.dataset.effort = id
      if (id === choice.defaultEffort) row.title = effortLabel(id) + '（默认）'
      if (selected || (!levels.includes(level) && id === levels[0])) row.tabIndex = 0
      row.addEventListener('click', () => {
        if (menu.hidden || !efforts.contains(row)) return
        workspace.action('setModel', { provider: thread.provider, model: choice.variants?.get(id) ?? choice.id,
          effort: choice.variants ? '' : id })
        focusLevel()
      })
      children.append(row)
    }
    efforts.replaceChildren(children)
    if (focused) focusLevel()
  }

  const menuState = (state, thread) => JSON.stringify([state.providers, thread.provider, thread.model, thread.effort, thread.isDraft])

  function populate(reset = false) {
    const { state, thread } = workspace.view()
    signature = menuState(state, thread)
    const term = search.value.trim().toLowerCase()
    const selection = selectedOption(state, thread)
    if (reset) navigated = false
    const previous = navigated && active?.dataset
    const children = document.createDocumentFragment()
    visible = []
    groups.hidden = !!term
    const anyLoading = providers.some(p => state.providers?.[p]?.modelsStatus === 'loading')
    refresh.disabled = anyLoading || !providers.some(p => state.providers?.[p]?.available)
    refresh.classList.toggle('loading', anyLoading)
    for (const provider of providers) {
      const tab = providerButton(provider)
      tab.title = labelOf(state, provider)
      tab.setAttribute('aria-pressed', String(group === provider))
      const info = state.providers?.[provider]
      const section = element('div', '', 'model-group')
      section.setAttribute('role', 'group')
      section.setAttribute('aria-label', labelOf(state, provider))
      section.hidden = !term && provider !== group
      if (term) section.append(element('div', labelOf(state, provider), 'cf-sidebar-label'))
      const models = modelOptions(info?.models?.filter(m => !m.hidden))
      let matches = 0
      for (const choice of [cliDefault, ...models]) {
        const { id, name, isDefault, variants } = choice
        if (term && !(labelOf(state, provider) + ' ' + name + ' ' + id).toLowerCase().includes(term)) continue
        const selected = provider === thread.provider && id === (selection.choice?.id ?? thread.model ?? '')
        const row = optionRow((choice.favorite ? '★ ' : '') + name, selected, isDefault)
        row.classList.add('model-row')
        row.id = 'model-' + provider + '-' + matches++
        row.dataset.provider = provider
        row.dataset.model = variants ? (selected ? thread.model : choice.initial) : id
        row.dataset.effort = selected && choice.efforts?.includes(thread.effort) ? thread.effort : choice.defaultEffort || ''
        row.setAttribute('role', 'option')
        row.setAttribute('aria-selected', String(selected))
        row.title = labelOf(state, provider) + ' · ' + (id || '使用执行器的默认模型')
        section.append(row)
        if (!section.hidden) visible.push(row)
      }
      if (!term) {
        let status = ''
        if (info?.checking) status = models.length ? '' : '正在验证本机执行器…'
        else if (!info?.available) status = info?.reason || '执行器未启用，可先保存草稿。'
        else if (info.modelsStatus === 'loading' || info.modelsStatus === 'idle') status = '正在读取模型…'
        else if (info.modelError) status = info.modelError
        else if (!models.length) status = '没有可用的模型，请刷新列表。'
        if (status) {
          const note = element('div', status, 'model-note')
          note.setAttribute('role', 'status')
          section.append(note)
        }
      }
      if (matches) children.append(section)
    }
    if (!visible.length) children.append(element('div', anyLoading ? '正在读取模型…' : '没有匹配的模型', 'model-note'))
    list.replaceChildren(children)
    if (reset) list.scrollTop = 0
    renderEfforts(state, thread, selection)
    place()
    const previousRow = previous && visible.find(r => r.dataset.provider === previous.provider && r.dataset.model === previous.model)
    highlight(previousRow || visible.find(r => r.getAttribute('aria-selected') === 'true') || visible[0], !previousRow)
  }

  function sync({ state, thread, canChooseModel }) {
    syncGroups(state)
    button.disabled = !canChooseModel || !providers.length
    if (!canChooseModel || current !== thread?.id) close()
    current = thread?.id
    if (!thread) return
    const { provider, model = '' } = thread
    const selection = selectedOption(state, thread)
    const { name, level } = selection
    if (button.dataset.provider !== provider) {
      button.dataset.provider = provider
      get('modelIcon').replaceChildren(get('sidebar-' + driverOf(provider)).content.cloneNode(true))
    }
    button.dataset.model = model
    button.dataset.effort = level
    const label = model ? name : labelOf(state, provider) + ' · ' + cliDefault.name
    if (get('modelLabel').textContent !== label) get('modelLabel').textContent = label
    renderScale(selection)
    button.title = [canChooseModel && '选择模型和思考强度', labelOf(state, provider), name, level && effortLabel(level)].filter(Boolean).join(' · ')
    button.setAttribute('aria-label', button.title)
    if (menu.hidden) return
    if (menuState(state, thread) !== signature) populate()
    loadMissing(state)
  }

  function loadMissing(state) {
    if (providers.some(name => {
      const info = state.providers?.[name]
      return info?.available && info.modelsStatus === 'idle' && !info.models?.some(m => !m.custom)
    })) workspace.action('loadModels')
  }

  function showGroup(provider) {
    if (!providerButton(provider) || providerButton(provider).disabled) return
    group = provider
    search.value = ''
    populate(true)
    search.focus({ preventScroll: true })
  }

  button.addEventListener('click', () => {
    if (!menu.hidden) return close(true)
    const { state, thread } = workspace.view()
    menu.hidden = false
    button.setAttribute('aria-expanded', 'true')
    showGroup(providers.includes(thread.provider) ? thread.provider : providers[0])
    loadMissing(state)
  })
  refresh.addEventListener('click', () => {
    search.focus({ preventScroll: true })
    workspace.action('refreshModels')
  })
  search.addEventListener('input', () => populate(true))
  list.addEventListener('pointermove', event => {
    const row = event.target.closest('.model-row')
    if (row && row !== active) { navigated = true; highlight(row) }
  })
  list.addEventListener('click', event => choose(event.target.closest('.model-row')))
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    const { key, target } = event
    if (key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.metaKey || event.altKey || event.ctrlKey) return
    event.stopPropagation()
    const delta = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0
    if (efforts.contains(target)) {
      if (key === 'ArrowLeft') { event.preventDefault(); search.focus(); return }
      const rows = [...efforts.querySelectorAll('button')]
      const i = rows.indexOf(target)
      const match = delta ? rows[i + delta] : key.length === 1 && key.trim() &&
        [...rows.slice(i + 1), ...rows.slice(0, i)].find(row => row.dataset.effort.startsWith(key.toLowerCase()))
      if (match) { event.preventDefault(); match.focus() }
    } else if (groups.contains(target)) {
      if (key === 'ArrowRight') { event.preventDefault(); showGroup(target.dataset.cli) }
      if (delta) { event.preventDefault(); providerButton(providers[(providers.indexOf(target.dataset.cli) + delta + providers.length) % providers.length])?.focus() }
    } else if (target === search) {
      if (key === 'Enter' || (key === 'ArrowRight' && !event.shiftKey && search.selectionStart === search.value.length)) {
        event.preventDefault()
        if (!event.repeat) choose(active)
      } else if (delta) {
        event.preventDefault()
        navigated = true
        if (visible.length) highlight(visible[(visible.indexOf(active) + visible.length + delta) % visible.length], true)
      } else if ((!search.value && key === 'ArrowLeft') || (!groups.hidden && key === 'Tab' && event.shiftKey)) {
        event.preventDefault()
        providerButton(group)?.focus()
      }
    }
  })
  const outside = event => {
    if (!menu.hidden && !button.contains(event.target) && !menu.contains(event.target)) close()
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside)
  window.addEventListener('blur', () => close())
  window.addEventListener('resize', place)
  get('conversation').addEventListener('scroll', place)
  new ResizeObserver(place).observe(get('draftBox'))
  return { sync, close }
}
