import { draftSummary } from '../../work/algorithms/composer.js'
import { requiresNewTurn } from '../../work/algorithms/follow-up.js'
import { currentLocale, t } from '../i18n.js'
import { shortcutLabel } from './algorithms/shortcut.js'
import { element } from './elements.js'

const get = id => document.getElementById(id)
const icons = {
  update: 'm4 12 5 5L20 6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  steer: 'm15 14 5-5-5-5M4 20v-7a4 4 0 0 1 4-4h12',
  queue: 'M3 6h14M3 12h9M3 18h9M16 16h6m-3-3v6',
  edit: 'm15 5 4 4M4 20l5-1L21 7a3 3 0 0 0-4-4L5 15Z',
  remove: 'M6 6l12 12M18 6 6 18',
}
const actionName = action => t({ update: 'composer.updateQueued', send: 'composer.send', steer: 'composer.steer', queue: 'composer.queue' }[action])
const stateLabel = state => t('followUp.' + state)

function mode({ state, thread, draft, running, editing }, alternate) {
  if (editing) return 'update'
  if (!running) return 'send'
  if (thread.canSteer === false || requiresNewTurn(draft)) return 'queue'
  return (state.followUpMode === 'queue') !== alternate ? 'queue' : 'steer'
}

export function createFollowUpControls(workspace, composing, refresh, selection) {
  const editor = get('draft'), send = get('send'), panel = get('followUps')
  let modifier = false, previous = ''

  function submit(alternate = false) {
    const view = workspace.view()
    if (!view.canSend || composing()) return
    if (view.editing) workspace.action('manageFollowUp', { id: view.editing.id, action: 'update' })
    else if (view.running) workspace.action('followUp', mode(view, alternate))
    else workspace.action('startTurn')
  }

  function render(view) {
    const { thread, draft, ready, busy, state, running, canSend, editing } = view
    const active = running && !!state.followUpMode && thread.status !== 'cancelling'
    const primary = mode(view, false), alternate = mode(view, true)
    const action = modifier ? alternate : primary
    send.hidden = !editing && running && (!active || !draft.trim())
    send.disabled = !canSend || composing()
    if (send.dataset.action !== action) {
      send.dataset.action = action
      send.querySelector('path').setAttribute('d', icons[action])
    }
    send.setAttribute('aria-label', actionName(action))
    const mod = shortcutLabel('⌘Enter').replace('Enter', '')
    send.title = primary !== alternate
      ? t('composer.sendAltTitle', { primary: actionName(primary), alternate: actionName(alternate), mod })
      : t('composer.sendTitle', { primary: actionName(primary) })
    editor.placeholder = editing ? t('composer.placeholder.editQueued') : active ? (primary === 'steer' ? t('composer.placeholder.steer') : t('composer.placeholder.queue'))
      : running ? t('composer.placeholder.running') : thread?.isDraft ? t('composer.placeholder.draft') : t('composer.placeholder.continue')

    const items = thread?.followUps || []
    const key = JSON.stringify([currentLocale(), thread?.id, editing?.id, items.map(item => [item.id, item.state, item.text]), ready, busy, !!draft, active, thread?.canSteer])
    if (key === previous) return
    previous = key
    panel.hidden = !items.length
    panel.replaceChildren(...items.map(item => {
      const row = element('div', '', 'follow-up')
      row.dataset.state = item.state
      const text = element('span', draftSummary(item.text), 'truncate')
      text.title = text.textContent
      row.append(element('small', item === editing ? t('followUp.editing') : stateLabel(item.state)), text)
      function button(type, icon, title, disabled = false) {
        const node = element('button', '', 'tool-icon')
        node.title = title
        node.setAttribute('aria-label', title)
        node.disabled = disabled || !ready || busy
        const svg = send.querySelector('svg').cloneNode(true)
        svg.querySelector('path').setAttribute('d', icons[icon])
        node.append(svg)
        node.onclick = () => workspace.action('manageFollowUp', { id: item.id, action: type })
        row.append(node)
      }
      if (item === editing) {
        button('discard', 'remove', t('followUp.cancelEdit'))
        return row
      }
      if (active && item.state === 'queued' && thread.canSteer !== false && !requiresNewTurn(item.text)) {
        button('promote', 'steer', t('followUp.promote'))
      }
      if (item.state !== 'steering') {
        if (!editing) {
          const queued = item.state === 'queued'
          button('edit', 'edit', queued ? t('followUp.editQueued') : draft ? t('followUp.clearDraftFirst') : t('followUp.restoreToInput'), !queued && !!draft)
        }
        button('remove', 'remove', t('followUp.remove'))
      }
      return row
    }))
  }

  function setModifier(next) {
    if (modifier === next) return
    modifier = next
    if (workspace.view().running) refresh(workspace.view())
  }
  window.addEventListener('keyup', event => setModifier(event.metaKey))
  window.addEventListener('blur', () => setModifier(false))
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || composing() || event.keyCode === 229 || document.querySelector('dialog:modal')) return
    setModifier(event.metaKey)
    const inEditor = event.target === editor || event.target.id === 'citedDraft'
    const edit = event.altKey && event.key === 'ArrowUp' && inEditor && selection().end === 0
    if (event.key === 'Escape' && inEditor && workspace.view().editing) {
      event.preventDefault()
      workspace.action('manageFollowUp', { id: workspace.view().editing.id, action: 'discard' })
      return
    }
    const promote = event.key === 'Enter' && ((event.ctrlKey && !event.shiftKey && !event.metaKey && !event.altKey &&
      (inEditor || !event.target.closest?.('input,textarea,select,[contenteditable]'))) ||
      (event.metaKey && event.shiftKey && !event.altKey && !event.ctrlKey))
    if (!edit && !promote) return
    const view = workspace.view()
    const queued = view.thread?.followUps?.filter(item => item.state === 'queued') || []
    const item = edit ? queued.at(-1) : queued[0]
    if (!item || (edit && view.editing) || item === view.editing || (promote && (view.thread.canSteer === false || requiresNewTurn(item.text)))) return
    event.preventDefault()
    if (!event.repeat) workspace.action('manageFollowUp', { id: item.id, action: edit ? 'edit' : 'promote' })
  })
  return { render, submit }
}
