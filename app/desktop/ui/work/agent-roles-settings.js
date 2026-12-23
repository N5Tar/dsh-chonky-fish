import { onLocaleChange, t } from '../i18n.js'
import { element } from './timeline.js'

const BUILTIN = new Set(['coding', 'ui', 'review', 'fast'])
const PROVIDERS = { codex: 'Codex', agy: 'Antigravity', cursor: 'Cursor', grok: 'Grok', dsh: 'DeepSeek' }
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh']

const SVG_NS = 'http://www.w3.org/2000/svg'

const ROLE_ICONS = {
  coding: [['path', { d: 'm8 9-4 3 4 3m8-6 4 3-4 3m-5 4 2-14' }]],
  ui: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M12 3a9 9 0 0 0 0 18 2.5 2.5 0 0 0 2.5-2.5c0-.6-.2-1.1-.6-1.5a1.5 1.5 0 0 1 1.1-2.5H17a4 4 0 0 0 4-4' }],
    ['circle', { cx: '8.5', cy: '10', r: '1' }],
    ['circle', { cx: '12', cy: '7.5', r: '1' }],
    ['circle', { cx: '15.5', cy: '10', r: '1' }],
  ],
  review: [
    ['path', { d: 'M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6Z' }],
    ['path', { d: 'm9.5 12 1.8 1.8 3.5-3.6' }],
  ],
  fast: [['path', { d: 'M13 2 4 14h7l-1 8 9-12h-7Z' }]],
  custom: [
    ['rect', { x: '4', y: '6', width: '16', height: '12', rx: '3' }],
    ['path', { d: 'M9 11h.01M15 11h.01M9.5 15h5M12 2v4' }],
  ],
}

const GLYPH_ICONS = {
  pin: [['path', { d: 'M12 17v5M7 4h10v3l-2 1v4l2 2v1H7v-1l2-2V8L7 7Z' }]],
  auto: [['path', { d: 'm12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z' }]],
  reset: [['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5' }]],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  warn: [['path', { d: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z' }]],
}

function svgIcon(shapes, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  if (className) svg.setAttribute('class', className)
  for (const [tag, attrs] of shapes) {
    const node = document.createElementNS(SVG_NS, tag)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    svg.append(node)
  }
  return svg
}

function providerLogo(driver) {
  if (!driver) return null
  const tpl = document.getElementById('sidebar-' + driver)?.content
  if (!tpl) return null
  const wrap = element('span', '', 'ar-provider-logo')
  wrap.setAttribute('aria-hidden', 'true')
  wrap.append(tpl.cloneNode(true))
  return wrap
}

export function mountAgentRolesSettings(root, workspace) {
  let snapshot = { roles: [], providers: [], maxRoles: 8 }
  let selectedId = ''
  let pending = false
  let error = ''
  let confirmReset = false
  let focusTitleNext = false
  let dropdowns = []

  const providerName = provider => provider?.name || PROVIDERS[provider?.driver] || provider?.driver || provider?.id || ''

  function destroyDropdowns() {
    for (const handle of dropdowns) handle?.destroy?.()
    dropdowns = []
  }

  function enhance(select) {
    const api = window.ChonkyFishUI?.enhanceSelect
    if (typeof api !== 'function') return null
    const handle = api(select)
    if (handle) dropdowns.push(handle)
    return handle
  }

  function option(value, label) {
    const item = document.createElement('option')
    item.value = value
    item.textContent = label
    return item
  }

  function findProvider(providerId) {
    return snapshot.providers.find(item => item.id === providerId) || null
  }

  function routeSummary(role) {
    if (!role.providerId) return { driver: '', text: t('agentRoles.defaultProvider'), unavailable: false }
    const provider = findProvider(role.providerId)
    const driver = provider?.driver || role.providerId.split('.')[0]
    const unavailable = !provider || !provider.enabled || !provider.available
    const parts = [provider ? providerName(provider) : role.providerId]
    if (role.model) {
      const found = provider?.models?.find(item => item.id === role.model)
      parts.push(found?.name || role.model)
    }
    if (role.effort && driver === 'codex' && role.model) parts.push(role.effort)
    return { driver, text: parts.join(' · '), unavailable }
  }

  function updateProvider(row, providerId, preserveUnknown = false) {
    row.providerId = providerId
    const provider = findProvider(providerId)
    const modelSelect = row.modelSelect
    const models = provider?.models || []
    const previous = row.model
    const hasPrevious = !!previous && models.some(model => model.id === previous)
    modelSelect.replaceChildren(option('', t('agentRoles.defaultModel')),
      ...models.map(model => option(model.id, model.name || model.id)))
    if (previous && !hasPrevious && preserveUnknown) {
      modelSelect.append(option(previous, previous + ' · ' + t('agentRoles.unavailable')))
      row.model = previous
    } else {
      row.model = hasPrevious ? previous : ''
    }
    modelSelect.value = row.model
    modelSelect.disabled = pending || !providerId

    row.effortSelect.replaceChildren(option('', t('agentRoles.defaultEffort')))
    const model = models.find(item => item.id === row.model)
    const efforts = Array.isArray(model?.efforts)
      ? model.efforts.map(value => typeof value === 'string' ? value : value.id).filter(Boolean)
      : EFFORTS
    const isCodex = provider?.driver === 'codex' || (!provider && providerId.startsWith('codex'))
    const effortEnabled = isCodex && !!row.model
    if (effortEnabled) {
      row.effortSelect.append(...efforts.map(value => option(value, value)))
      if (model?.defaultEffort && !efforts.includes(model.defaultEffort)) {
        row.effortSelect.append(option(model.defaultEffort, model.defaultEffort))
      }
      if (preserveUnknown && row.effort && !efforts.includes(row.effort) && row.effort !== model?.defaultEffort) {
        row.effortSelect.append(option(row.effort, row.effort))
      }
    }
    row.effort = effortEnabled && (efforts.includes(row.effort) || (preserveUnknown && !!row.effort)) ? row.effort : ''
    row.effortSelect.value = row.effort
    row.effortSelect.disabled = pending || !effortEnabled
    if (row.effortRow) row.effortRow.classList.toggle('is-muted', !effortEnabled)
    if (row.modelRow) row.modelRow.classList.toggle('is-muted', !providerId)
    if (row.logoSlot) {
      const logo = providerLogo(provider?.driver || (providerId ? providerId.split('.')[0] : ''))
      row.logoSlot.replaceChildren(...(logo ? [logo] : []))
      row.logoSlot.hidden = !logo
    }
    row.modelDropdown?.sync?.()
    row.effortDropdown?.sync?.()
  }

  function ensureSelection() {
    if (!snapshot.roles.length) { selectedId = ''; return null }
    const hit = snapshot.roles.find(item => item.id === selectedId)
    if (hit) return hit
    selectedId = snapshot.roles[0].id
    return snapshot.roles[0]
  }

  async function request(input, { silent = false, selectId = '' } = {}) {
    if (pending) return
    pending = true
    error = ''
    if (!silent) render()
    try {
      const result = await workspace.agentRoles(input)
      if (result && Array.isArray(result.roles)) {
        snapshot = result
        if (selectId && result.roles.some(item => item.id === selectId)) selectedId = selectId
      }
    } catch (cause) {
      error = cause?.message || t('agentRoles.failed')
    }
    pending = false
    render()
  }

  function roleBadgeIcon(id) {
    const icon = element('span', '', 'ar-role-icon')
    icon.dataset.role = BUILTIN.has(id) ? id : 'custom'
    icon.append(svgIcon(ROLE_ICONS[id] || ROLE_ICONS.custom))
    return icon
  }

  function statusGlyph(locked) {
    const glyph = element('span', '', 'ar-lock-glyph ' + (locked ? 'is-pinned' : 'is-auto'))
    glyph.title = locked ? t('agentRoles.fixed') : t('agentRoles.following')
    glyph.append(svgIcon(locked ? GLYPH_ICONS.pin : GLYPH_ICONS.auto))
    return glyph
  }

  function render() {
    destroyDropdowns()
    const current = ensureSelection()
    const pane = element('div', '', 'agent-roles')

    const header = element('header', '', 'agent-roles-head')
    const heading = element('div', '', 'ar-head-copy')
    const titleRow = element('div', '', 'ar-head-title')
    titleRow.append(element('h2', t('agentRoles.title')),
      element('span', `${snapshot.roles.length} / ${snapshot.maxRoles}`, 'ar-count'))
    heading.append(titleRow, element('p', t('agentRoles.help')))

    const actions = element('div', '', 'agent-role-actions')
    const reset = element('button', '', 'cf-btn is-ghost is-sm ar-action-btn')
    reset.type = 'button'
    reset.disabled = pending
    reset.append(svgIcon(GLYPH_ICONS.reset), element('span', t('agentRoles.reset')))
    reset.addEventListener('click', () => { confirmReset = !confirmReset; render() })

    const add = element('button', '', 'cf-btn is-sm ar-action-btn ar-add-btn')
    add.type = 'button'
    add.disabled = pending || snapshot.roles.length >= snapshot.maxRoles
    add.append(svgIcon(GLYPH_ICONS.plus), element('span', t('agentRoles.add')))
    add.addEventListener('click', () => {
      const id = 'role-' + Math.random().toString(36).slice(2, 8)
      focusTitleNext = true
      confirmReset = false
      request({ action: 'save', role: { id, title: t('agentRoles.newRole'), providerId: '', model: '', effort: '', whenToUse: '', locked: 1 } }, { selectId: id })
    })
    actions.append(reset, add)
    header.append(heading, actions)
    pane.append(header)

    if (confirmReset) {
      const confirm = element('div', '', 'agent-role-confirm')
      confirm.setAttribute('role', 'alert')
      confirm.append(svgIcon(GLYPH_ICONS.warn, 'ar-warn-icon'),
        element('span', t('agentRoles.confirmReset')))
      const confirmActions = element('div', '', 'ar-confirm-actions')
      const cancel = element('button', t('agentRoles.cancel'), 'cf-btn is-ghost is-sm')
      cancel.type = 'button'
      cancel.addEventListener('click', () => { confirmReset = false; render() })
      const proceed = element('button', t('agentRoles.reset'), 'cf-btn is-primary is-sm')
      proceed.type = 'button'
      proceed.disabled = pending
      proceed.addEventListener('click', () => { confirmReset = false; request({ action: 'reset' }) })
      confirmActions.append(cancel, proceed)
      confirm.append(confirmActions)
      pane.append(confirm)
    }

    if (error) {
      const err = element('div', error, 'agent-role-error')
      err.setAttribute('role', 'alert')
      pane.append(err)
    }

    if (!snapshot.roles.length) {
      const empty = element('div', '', 'agent-role-empty')
      empty.append(svgIcon(ROLE_ICONS.custom), element('p', t('agentRoles.empty')))
      pane.append(empty)
      root.replaceChildren(pane)
      return
    }

    const grid = element('div', '', 'ar-grid')
    const aside = element('aside', '', 'ar-list')
    aside.setAttribute('aria-label', t('agentRoles.title'))
    const navList = element('div', '', 'ar-list-items')

    for (const role of snapshot.roles) {
      const active = current?.id === role.id
      const item = element('button', '', 'ar-item')
      item.type = 'button'
      item.dataset.active = String(active)
      item.setAttribute('aria-current', active ? 'true' : 'false')
      item.addEventListener('click', () => {
        if (selectedId === role.id) return
        selectedId = role.id
        render()
      })

      const copy = element('div', '', 'ar-item-copy')
      const topLine = element('div', '', 'ar-item-top')
      topLine.append(element('strong', role.title || role.id, 'truncate'), statusGlyph(role.locked))

      const summary = routeSummary(role)
      const subLine = element('div', '', 'ar-item-sub' + (summary.unavailable ? ' is-warn' : ''))
      const logo = providerLogo(summary.driver)
      if (logo) subLine.append(logo)
      subLine.append(element('span', summary.text, 'truncate'))

      copy.append(topLine, subLine)
      item.append(roleBadgeIcon(role.id), copy)
      navList.append(item)
    }

    aside.append(navList)

    if (snapshot.roles.length < snapshot.maxRoles) {
      const asideAdd = element('button', '', 'ar-aside-add')
      asideAdd.type = 'button'
      asideAdd.disabled = pending
      asideAdd.append(svgIcon(GLYPH_ICONS.plus), element('span', t('agentRoles.add')))
      asideAdd.addEventListener('click', () => {
        const id = 'role-' + Math.random().toString(36).slice(2, 8)
        focusTitleNext = true
        confirmReset = false
        request({ action: 'save', role: { id, title: t('agentRoles.newRole'), providerId: '', model: '', effort: '', whenToUse: '', locked: 1 } }, { selectId: id })
      })
      aside.append(asideAdd)
    }

    const detail = element('form', '', 'ar-detail')
    const detailHead = element('div', '', 'ar-detail-head')
    const detailIdentity = element('div', '', 'ar-detail-identity')
    const detailMeta = element('div', '', 'ar-detail-meta')
    const titlePreview = element('h3', current.title || current.id, 'truncate')
    const subMeta = element('div', '', 'ar-detail-submeta')
    const slug = element('code', current.id)
    const badge = element('span', current.locked ? t('agentRoles.fixed') : t('agentRoles.following'),
      'ar-status-pill ' + (current.locked ? 'is-pinned' : 'is-auto'))
    subMeta.append(slug, badge)
    detailMeta.append(titlePreview, subMeta)
    detailIdentity.append(roleBadgeIcon(current.id), detailMeta)
    detailHead.append(detailIdentity)

    // Group 1: Basic info
    const infoSection = element('section', '', 'ar-section')
    const infoCard = element('div', '', 'ar-card')

    const nameRow = element('label', '', 'ar-row')
    nameRow.append(element('span', t('agentRoles.name'), 'ar-row-label'))
    const name = document.createElement('input')
    name.className = 'ar-input'
    name.value = current.title || ''
    name.maxLength = 80
    name.setAttribute('aria-label', t('agentRoles.name'))
    name.placeholder = t('agentRoles.name')
    name.required = true
    nameRow.append(name)

    const descRow = element('label', '', 'ar-row ar-row-stack')
    descRow.append(element('span', t('agentRoles.whenToUse'), 'ar-row-label'))
    const description = document.createElement('textarea')
    description.className = 'ar-textarea'
    description.value = current.whenToUse || ''
    description.maxLength = 500
    description.rows = 2
    description.setAttribute('aria-label', t('agentRoles.whenToUse'))
    description.placeholder = t('agentRoles.whenToUse')
    descRow.append(description)

    infoCard.append(nameRow, descRow)
    infoSection.append(infoCard)

    // Group 2: Model routing
    const routeSection = element('section', '', 'ar-section')
    routeSection.append(element('h4', t('agentRoles.provider') + ' · ' + t('agentRoles.model')))
    const routeCard = element('div', '', 'ar-card agent-role-route')

    const providerSelect = document.createElement('select')
    providerSelect.setAttribute('aria-label', t('agentRoles.provider'))
    providerSelect.append(option('', t('agentRoles.defaultProvider')))
    const available = snapshot.providers.filter(provider => provider.enabled && provider.available)
    providerSelect.append(...available.map(provider => option(provider.id, providerName(provider))))
    if (current.providerId && !available.some(provider => provider.id === current.providerId)) {
      providerSelect.append(option(current.providerId, current.providerId + ' · ' + t('agentRoles.unavailable')))
    }
    providerSelect.value = current.providerId || ''

    const modelSelect = document.createElement('select')
    modelSelect.setAttribute('aria-label', t('agentRoles.model'))

    const effortSelect = document.createElement('select')
    effortSelect.setAttribute('aria-label', t('agentRoles.effort'))

    const providerRow = element('div', '', 'ar-row')
    providerRow.append(element('span', t('agentRoles.provider'), 'ar-row-label'))
    const providerControl = element('div', '', 'ar-control')
    const logoSlot = element('span', '', 'ar-control-logo')
    providerControl.append(logoSlot, providerSelect)
    providerRow.append(providerControl)

    const modelRow = element('div', '', 'ar-row')
    modelRow.append(element('span', t('agentRoles.model'), 'ar-row-label'))
    const modelControl = element('div', '', 'ar-control')
    modelControl.append(modelSelect)
    modelRow.append(modelControl)

    const effortRow = element('div', '', 'ar-row')
    effortRow.append(element('span', t('agentRoles.effort'), 'ar-row-label'))
    const effortControl = element('div', '', 'ar-control')
    effortControl.append(effortSelect)
    effortRow.append(effortControl)

    routeCard.append(providerRow, modelRow, effortRow)
    routeSection.append(routeCard)

    const data = {
      providerId: current.providerId || '',
      model: current.model || '',
      effort: current.effort || '',
      modelSelect,
      effortSelect,
      modelRow,
      effortRow,
      logoSlot,
      modelDropdown: null,
      effortDropdown: null,
    }

    const save = element('button', t('agentRoles.save'), 'cf-btn is-primary is-sm ar-save-btn')
    save.type = 'submit'

    function isDirty() {
      return name.value.trim() !== (current.title || '') ||
        description.value.trim() !== (current.whenToUse || '') ||
        data.providerId !== (current.providerId || '') ||
        data.model !== (current.model || '') ||
        data.effort !== (current.effort || '')
    }

    function syncDirty() {
      const dirty = isDirty()
      titlePreview.textContent = name.value.trim() || current.id
      save.disabled = pending || (!dirty && !!current.locked)
      save.classList.toggle('is-dirty', dirty)
    }

    const footer = element('div', '', 'ar-detail-footer')
    const hint = element('small', current.locked ? t('agentRoles.fixedHint') : t('agentRoles.followingHint'), 'ar-hint')
    const footerActions = element('div', '', 'ar-footer-actions')

    if (current.locked) {
      const follow = element('button', t('agentRoles.follow'), 'cf-btn is-ghost is-sm')
      follow.type = 'button'
      follow.disabled = pending
      follow.addEventListener('click', () => request({ action: 'save', role: {
        id: current.id, title: current.title, providerId: current.providerId, model: current.model, effort: current.effort,
        whenToUse: current.whenToUse, locked: 0,
      } }))
      footerActions.append(follow)
    }

    if (!BUILTIN.has(current.id)) {
      const remove = element('button', t('agentRoles.delete'), 'cf-btn is-ghost is-sm ar-delete-btn')
      remove.type = 'button'
      remove.disabled = pending
      remove.addEventListener('click', () => request({ action: 'delete', id: current.id }))
      footerActions.append(remove)
    }

    footerActions.append(save)
    footer.append(hint, footerActions)

    detail.append(detailHead, infoSection, routeSection, footer)
    grid.append(aside, detail)
    pane.append(grid)
    root.replaceChildren(pane)

    // Enhance selects after mounting into DOM so measurements & menus work cleanly.
    const providerDropdown = enhance(providerSelect)
    data.modelDropdown = enhance(modelSelect)
    data.effortDropdown = enhance(effortSelect)
    updateProvider(data, data.providerId, true)
    providerDropdown?.sync?.()
    syncDirty()

    name.addEventListener('input', syncDirty)
    description.addEventListener('input', syncDirty)
    providerSelect.addEventListener('change', () => {
      data.model = ''
      data.effort = ''
      updateProvider(data, providerSelect.value)
      syncDirty()
    })
    modelSelect.addEventListener('change', () => {
      data.model = modelSelect.value
      data.effort = ''
      updateProvider(data, data.providerId)
      syncDirty()
    })
    effortSelect.addEventListener('change', () => {
      data.effort = effortSelect.value
      syncDirty()
    })
    detail.addEventListener('submit', event => {
      event.preventDefault()
      request({ action: 'save', role: {
        id: current.id,
        title: name.value.trim(),
        providerId: data.providerId,
        model: data.model,
        effort: data.effort,
        whenToUse: description.value.trim(),
        locked: 1,
      } })
    })

    if (focusTitleNext) {
      focusTitleNext = false
      name.focus()
      name.select()
    }
  }

  render()
  const unlisten = onLocaleChange(() => render())
  return {
    show(visible) {
      if (visible && !pending) request({ action: 'read' }, { silent: snapshot.roles.length > 0 })
    },
    refresh() { return request({ action: 'read' }) },
    dispose() {
      destroyDropdowns()
      unlisten()
    },
  }
}
