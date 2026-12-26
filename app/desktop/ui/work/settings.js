import { mountMcpPanel } from '../mcp-panel.js'
import { mountCuaPanel } from '../cua-panel.js'
import { createSettingsShell } from '../settings/shell.js'
import { onLocaleChange, t } from '../i18n.js'
import { providerPanel } from './provider-panel.jsx'
import { mountMemorySettings } from './memory-settings.jsx'
import { mountMonitor } from './monitor.jsx'
import { mountStorageSettings } from './storage-settings.jsx'
import { mountAgentRolesSettings } from './agent-roles-settings.js'
import { mountQuickDecision } from './quick-decision.js'
import { element, get } from './timeline.js'

const statusKey = status => 'settings.worktrees.status.' + (
  ['clean', 'linked', 'running', 'shared', 'draft', 'dirty', 'locked', 'unavailable', 'detached', 'project', 'changed'].includes(status)
    ? status : 'other'
)

export function createWorkSettings(workspace, beforeOpen) {
  const entry = get('settings'), dialog = get('workSettings'), list = get('treeList')
  const refresh = get('refreshWorktrees'), feedback = get('treeFeedback')
  const all = get('selectWorktrees'), clean = get('cleanWorktrees')
  let pending = false, choices = [], limit = 0

  const general = dialog.querySelector('[data-panel=general]')
  const chat = dialog.querySelector('[data-panel=chat]')
  const memoriesPane = dialog.querySelector('[data-panel=memories]')
  const providers = providerPanel(dialog.querySelector('[data-panel=providers]'), workspace)
  const agentRolesPane = dialog.querySelector('[data-panel=agentRoles]')
  const agentRoles = mountAgentRolesSettings(get('agentRolesSettings'), workspace)
  const trees = dialog.querySelector('[data-panel=worktrees]')
  const monitorPane = dialog.querySelector('[data-panel=monitor]')
  const monitor = mountMonitor(monitorPane, workspace)
  const storagePane = dialog.querySelector('[data-panel=storage]')
  const mcp = dialog.querySelector('[data-panel=mcp]')
  const bridge = window.webkit?.messageHandlers?.workMcp
  if (bridge) {
    mcp.dataset.available = 'true'
    const refresh = mountMcpPanel(mcp, (action, input) => bridge.postMessage({ action, input }))
    mcp.addEventListener('settings-selected', refresh)
  }
  const cua = dialog.querySelector('[data-panel=cua]')
  const cuaBridge = window.webkit?.messageHandlers?.workCua
  if (cua && cuaBridge) {
    cua.dataset.available = 'true'
    const refreshCua = mountCuaPanel(cua, (action, input) => cuaBridge.postMessage({ action, input }))
    cua.addEventListener('settings-selected', refreshCua)
  }
  const quickBridge = window.webkit?.messageHandlers?.workQuickDecision
  const quickPane = dialog.querySelector('[data-panel=quickDecision]')
  const quick = quickBridge && mountQuickDecision(quickPane, input => quickBridge.postMessage(input))
  if (!quickBridge) quickPane.remove()
  let shell
  const memorySettings = mountMemorySettings(get('memorySettings'), workspace, () => shell?.open('providers'))
  const storageSettings = mountStorageSettings(
    get('storageSettings'),
    workspace,
    section => shell?.open(section),
    section => dialog.querySelector(`[data-panel="${section}"]`)?.dataset.available === 'true',
  )
  shell = createSettingsShell({
    entry, dialog, beforeOpen,
    extraSections: [
      ['agentRoles', 'settings.section.agentRoles', '子智能体 分工 agent roles coding ui review provider model effort 自动 跟随 记忆 固定'],
      ['monitor', 'settings.section.monitor', '监控 工具 技能 调用 次数 耗时 tools skills duration calls'],
      ['memories', 'settings.section.memories', '记忆 memories 工作台 会话 偏好 memory summaries 记忆提炼 引用'],
    ],
    onSelect(id) {
      providers.show(id === 'providers')
      agentRoles.show(id === 'agentRoles')
      quick?.show(id === 'quickDecision')
      memorySettings.show(id === 'memories')
      monitor.show(id === 'monitor')
      storageSettings.show(id === 'storage')
      if (id === 'worktrees') scan()
    },
    afterClose() {
      providers.show(false)
      quick?.show(false)
      monitor.show(false)
      storageSettings.show(false)
      const target = entry.offsetWidth && !entry.disabled ? entry : get('menu').offsetWidth ? get('menu') : get('new')
      target.focus({ preventScroll: true })
    },
  })
  window.addEventListener('fish-memory-citation', event => {
    const entry = event.detail
    if (!entry || typeof entry.path !== 'string') return
    shell.open('memories')
    memorySettings.openFile(entry.path, entry.startLine, entry.endLine)
  })
  const language = get('settingsLanguage')
  language?.addEventListener('change', () => workspace.action('setLocale', language.value))
  const notice = get('settingsNotice')
  const noticeGroup = get('noticeSettingsGroup')
  let syncedMemoryStatus, syncedMemoryRevision
  function syncNoticeOptions() {
    const selected = notice.value
    notice.replaceChildren(...Array.from(get('notice').options, option => option.cloneNode(true)))
    if (selected) notice.value = selected
  }
  syncNoticeOptions()
  onLocaleChange(syncNoticeOptions)
  notice.addEventListener('change', () => workspace.action('setNotice', notice.value))
  const mode = get('followUpMode')
  mode.addEventListener('change', () => workspace.action('setFollowUpMode', mode.value))
  function sync({ ready, busy, state }) {
    if (state.memoryStatus !== syncedMemoryStatus || state.revision !== syncedMemoryRevision) {
      syncedMemoryStatus = state.memoryStatus
      syncedMemoryRevision = state.revision
      memorySettings.syncStatus(state.memoryStatus, state.revision)
    }
    get('followUpSetting').hidden = !state.followUpMode
    mode.disabled = !ready || busy
    mode.value = state.followUpMode || 'steer'
    if (language) {
      language.value = state.locale || 'system'
      language.disabled = !ready || busy
    }
    notice.value = state.noticeLevel || 'off'
    notice.disabled = !ready || busy
    if (noticeGroup) noticeGroup.hidden = !state.noticeEnabled
    general.dataset.available = 'true'
    chat.dataset.available = String(!!state.followUpMode)
    memoriesPane.dataset.available = String(!!ready)
    agentRolesPane.dataset.available = String(!!ready)
    trees.dataset.available = String(!!state.supportsWorktrees && ready)
    monitorPane.dataset.available = String(!!ready)
    if (storagePane) storagePane.dataset.available = String(!!ready)
    if (quick) quickPane.dataset.available = String(!!ready)
    providers.sync(ready, state)
    shell.sync()
  }

  function controls() {
    const count = choices.filter(row => row.box.checked).length
    const maximum = Math.min(limit, choices.length)
    all.indeterminate = count > 0 && count < maximum
    all.checked = count > 0 && count === maximum
    all.disabled = pending || !choices.length
    clean.disabled = pending || !count
    clean.textContent = count ? t('settings.worktrees.cleanSelectedCount', { count }) : t('settings.worktrees.cleanSelected')
    refresh.disabled = pending
    list.setAttribute('aria-busy', String(pending))
    for (const { box, button } of choices) {
      box.disabled = pending || (!box.checked && count >= maximum)
      button.disabled = pending
    }
    sync(workspace.view())
  }

  function row(tree) {
    const item = element('div', '', 'tree-row')
    const box = element('input')
    box.type = 'checkbox'
    const details = element('div', '', 'tree-info')
    const branch = element('strong', tree.branch || t('settings.worktrees.detachedHead'), 'truncate')
    branch.title = branch.textContent
    const path = element('span', tree.path, 'tree-path')
    details.append(branch, path)
    const state = element('div', '', 'tree-state')
    const tone = ['dirty', 'unavailable', 'locked', 'running'].includes(tree.status)
      ? 'is-warn' : ['clean', 'linked'].includes(tree.status) ? 'is-ok' : ''
    state.append(element('span', t(statusKey(tree.status)), 'cf-pill ' + tone),
      element('small', tree.threadCount ? t('settings.worktrees.threadCount', { count: tree.threadCount }) : t('settings.worktrees.noThreads')))
    const button = element('button', t('settings.worktrees.clean'), 'cf-btn is-ghost is-sm')
    const name = [tree.projectName, branch.textContent, tree.path].join(' · ')
    box.setAttribute('aria-label', name)
    button.setAttribute('aria-label', t('settings.worktrees.clean') + ' ' + name)
    box.disabled = button.disabled = !tree.canClean
    if (tree.canClean) {
      choices.push({ tree, box, button })
      box.addEventListener('change', controls)
      button.addEventListener('click', () => remove([tree]))
    }
    item.append(box, details, state, button)
    return item
  }

  function renderList({ worktrees, maxSelection, skippedProjects }) {
    const groups = new Map()
    const content = document.createDocumentFragment()
    const projects = workspace.view().state.projects
    for (const tree of worktrees) {
      if (!groups.has(tree.projectId)) groups.set(tree.projectId, [])
      groups.get(tree.projectId).push(tree)
    }
    for (const [projectId, trees] of groups) {
      const group = element('section', '', 'tree-group')
      const title = element('h2')
      const name = trees[0].projectName
      const repeated = projects.some(item => item.name === name && item.id !== projectId)
      title.title = projects.find(p => p.id === projectId)?.path || name
      title.append(get('folder-icon').content.cloneNode(true), element('span', repeated ? title.title : name, 'truncate'),
        element('small', String(trees.length)))
      group.append(title, ...trees.map(row))
      content.append(group)
    }
    if (!worktrees.length) {
      const empty = element('div', '', 'trees-empty')
      empty.append(get('worktree-icon').content.cloneNode(true), element('strong', t('settings.worktrees.empty')),
        element('span', t('settings.worktrees.emptyHint')))
      content.append(empty)
    }
    if (skippedProjects) feedback.append(element('div', t('settings.worktrees.skippedProjects', { count: skippedProjects }), 'tree-warning'))
    limit = maxSelection ?? choices.length
    get('selectWorktreesLabel').textContent = choices.length > limit
      ? t('settings.worktrees.selectFirst', { limit }) : t('settings.worktrees.selectAll')
    get('treeCount').textContent = t('settings.worktrees.count', { total: worktrees.length, cleanable: choices.length })
    list.replaceChildren(content)
  }

  // The native host issues fresh IDs for each scan. A cancelled confirmation
  // keeps them valid, all other outcomes require a fresh inventory.
  async function scan(keepFeedback = false) {
    if (!dialog.open || pending) return
    const scrollTop = keepFeedback ? list.scrollTop : 0
    pending = true
    choices = []
    if (!keepFeedback) feedback.replaceChildren()
    get('treeCount').textContent = t('settings.worktrees.checking')
    list.replaceChildren(element('div', t('settings.worktrees.loading'), 'trees-empty'))
    controls()
    const result = await workspace.listWorktrees()
    pending = false
    if (dialog.open) {
      if (result?.ok) renderList(result)
      else {
        get('treeCount').textContent = ''
        list.replaceChildren(element('div', result?.error || t('settings.worktrees.readFailed'), 'trees-empty tree-warning'))
      }
      list.scrollTop = scrollTop
    }
    controls()
  }

  async function remove(trees) {
    if (pending || !dialog.open || !trees.length) return
    pending = true
    const notice = element('div', t('settings.worktrees.processing', { count: trees.length }))
    feedback.prepend(notice)
    controls()
    const result = await workspace.cleanWorktrees(trees.map(tree => tree.id))
    pending = false
    notice.remove()
    if (result?.cancelled || !dialog.open) return controls()
    feedback.replaceChildren()
    if (result?.ok) {
      if (result.removed) feedback.append(element('div', t('settings.worktrees.cleaned', { count: result.removed }), 'tree-success'))
      const names = new Map(trees.map(t => [t.id, t.projectName + ' / ' + (t.branch || t.path)]))
      for (const failure of result.failures) {
        feedback.append(element('div', (names.get(failure.id) || t('settings.worktrees.title')) + ' · ' + failure.error, 'tree-warning'))
      }
    } else feedback.append(element('div', result?.error || t('settings.worktrees.cleanFailed'), 'tree-warning'))
    await scan(true)
  }

  all.addEventListener('change', () => {
    choices.forEach(({ box }, index) => { box.checked = all.checked && index < limit })
    controls()
  })
  clean.addEventListener('click', () => remove(choices.filter(row => row.box.checked).map(row => row.tree)))
  refresh.addEventListener('click', () => scan())
  return { sync }
}
