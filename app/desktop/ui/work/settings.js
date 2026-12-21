import { mountMcpPanel } from '../mcp-panel.js'
import { mountCuaPanel } from '../cua-panel.js'
import { createSettingsShell } from '../settings/shell.js'
import { providerPanel } from './provider-panel.jsx'
import { mountQuickDecision } from './quick-decision.js'
import { element, get } from './timeline.js'

const labels = {
  clean: '可清理', linked: '空闲', running: '使用中', shared: '多会话共用', draft: '草稿使用中',
  dirty: '有本地文件改动', locked: '已锁定', unavailable: '目录不可用', detached: '未关联分支',
  project: '已作为项目打开', changed: '状态已变化',
}

export function createWorkSettings(workspace, beforeOpen) {
  const entry = get('settings'), dialog = get('workSettings'), list = get('treeList')
  const refresh = get('refreshWorktrees'), feedback = get('treeFeedback')
  const all = get('selectWorktrees'), clean = get('cleanWorktrees')
  let pending = false, choices = [], limit = 0

  const general = dialog.querySelector('[data-panel=general]')
  const chat = dialog.querySelector('[data-panel=chat]')
  const providers = providerPanel(dialog.querySelector('[data-panel=providers]'), workspace)
  const trees = dialog.querySelector('[data-panel=worktrees]')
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
  const shell = createSettingsShell({
    entry, dialog, beforeOpen,
    onSelect(id) {
      providers.show(id === 'providers')
      quick?.show(id === 'quickDecision')
      if (id === 'worktrees') scan()
    },
    afterClose() {
      providers.show(false)
      quick?.show(false)
      const target = entry.offsetWidth && !entry.disabled ? entry : get('menu').offsetWidth ? get('menu') : get('new')
      target.focus({ preventScroll: true })
    },
  })
  const notice = get('settingsNotice')
  notice.append(...Array.from(get('notice').options, option => option.cloneNode(true)))
  notice.addEventListener('change', () => workspace.action('setNotice', notice.value))
  const mode = get('followUpMode')
  mode.addEventListener('change', () => workspace.action('setFollowUpMode', mode.value))
  function sync({ ready, busy, state }) {
    get('followUpSetting').hidden = !state.followUpMode
    mode.disabled = !ready || busy
    mode.value = state.followUpMode || 'steer'
    notice.value = state.noticeLevel || 'off'
    notice.disabled = !ready || busy
    general.dataset.available = String(!!state.noticeEnabled)
    chat.dataset.available = String(!!state.followUpMode)
    trees.dataset.available = String(!!state.supportsWorktrees && ready)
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
    clean.textContent = count ? '清理所选（' + count + '）' : '清理所选'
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
    const branch = element('strong', tree.branch || '分离的 HEAD', 'truncate')
    branch.title = branch.textContent
    const path = element('span', tree.path, 'tree-path')
    details.append(branch, path)
    const state = element('div', '', 'tree-state')
    const tone = tree.status === 'dirty' || tree.status === 'unavailable' ? 'is-warn' : tree.canClean ? 'is-ok' : ''
    state.append(element('span', labels[tree.status] || '不可清理', 'cf-pill ' + tone),
      element('small', tree.threadCount ? tree.threadCount + ' 个会话' : '无关联会话'))
    const button = element('button', '清理', 'cf-btn is-ghost is-sm')
    const name = [tree.projectName, branch.textContent, tree.path].join(' · ')
    box.setAttribute('aria-label', '选择 ' + name)
    button.setAttribute('aria-label', '清理 ' + name)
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
      empty.append(get('worktree-icon').content.cloneNode(true), element('strong', '暂无工作树'),
        element('span', '新建会话时选择「新工作树」，首次发送后会显示在这里。'))
      content.append(empty)
    }
    if (skippedProjects) feedback.append(element('div', skippedProjects + ' 个项目未能检查。', 'tree-warning'))
    limit = maxSelection ?? choices.length
    get('selectWorktreesLabel').textContent = choices.length > limit ? '选择前 ' + limit + ' 个可清理项' : '全选可清理项'
    get('treeCount').textContent = '共 ' + worktrees.length + ' 个 · ' + choices.length + ' 个可清理'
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
    get('treeCount').textContent = '正在检查…'
    list.replaceChildren(element('div', '正在读取本机工作树…', 'trees-empty'))
    controls()
    const result = await workspace.listWorktrees()
    pending = false
    if (dialog.open) {
      if (result?.ok) renderList(result)
      else {
        get('treeCount').textContent = ''
        list.replaceChildren(element('div', result?.error || '读取工作树失败，请刷新重试。', 'trees-empty tree-warning'))
      }
      list.scrollTop = scrollTop
    }
    controls()
  }

  async function remove(trees) {
    if (pending || !dialog.open || !trees.length) return
    pending = true
    const notice = element('div', '正在处理 ' + trees.length + ' 个工作树…')
    feedback.prepend(notice)
    controls()
    const result = await workspace.cleanWorktrees(trees.map(tree => tree.id))
    pending = false
    notice.remove()
    if (result?.cancelled || !dialog.open) return controls()
    feedback.replaceChildren()
    if (result?.ok) {
      if (result.removed) feedback.append(element('div', '已清理 ' + result.removed + ' 个工作树。', 'tree-success'))
      const names = new Map(trees.map(t => [t.id, t.projectName + ' / ' + (t.branch || t.path)]))
      for (const failure of result.failures) {
        feedback.append(element('div', (names.get(failure.id) || '工作树') + ' · ' + failure.error, 'tree-warning'))
      }
    } else feedback.append(element('div', result?.error || '清理失败，请检查工作树状态。', 'tree-warning'))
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
