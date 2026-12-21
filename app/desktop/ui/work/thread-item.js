import { element, get, providerLabel, statusLabel } from './timeline.js'
import { projectIdentity, sidebarTime } from './algorithms/sidebar.js'

const clone = id => get(id).content.cloneNode(true)
export function projectMark(project) {
  if (project.scratch) return clone('no-project-icon')
  const { text, color } = projectIdentity(project.name)
  const badge = element('span', text, 'project-mark')
  badge.dataset.color = color
  badge.setAttribute('aria-hidden', 'true')
  return badge
}

function providerStack(item, state) {
  const stack = element('span', '', 'thread-providers')
  const providers = new Set([...(item.usedProviders || []), item.lastProvider])
  providers.delete(item.provider)
  providers.add(item.provider)
  for (const id of providers) {
    const driver = state.providers?.[id]?.driver || id
    if (!Object.hasOwn(providerLabel, driver)) continue
    const icon = clone('sidebar-' + driver)
    icon.firstElementChild.title = state.providers?.[id]?.name || providerLabel[id] || id
    stack.append(icon)
  }
  return stack
}

export function updateClock(node, now) {
  const value = sidebarTime(node.dateTime, node.hasAttribute('data-duration'), now)
  if (node.textContent !== value) node.textContent = value
}

function timestamp({ item, section, time }, failed) {
  const stamp = element('span', '', 'thread-stamp')
  const running = section === 'running'
  const waiting = item.status === 'waiting'
  let label = ''
  if (failed) label = '未保存'
  else if (item.preparingWorktree) label = '准备工作树'
  else if (item.backgroundStopping) label = '停止中'
  else if (item.backgroundWaiting && (!item.startedAt || item.backgroundHolding && item.status === 'running')) label = '等待中'
  else if (running) label = item.status === 'cancelling' ? '停止中' : '运行中'
  else if (waiting) label = item.approvals?.length > 1 ? item.approvals.length + ' 项待确认' : '待确认'
  else if ((section === 'attention' || section === 'active') && item.status === 'completed' && item.unread) {
    stamp.append(clone('sidebar-completed'))
    stamp.title = '已完成，未读'
    label = '完成'
  } else if ((section === 'attention' || section === 'active') && ['failed', 'unknown', 'cancelled'].includes(item.status)) label = statusLabel[item.status]
  if (label) {
    stamp.append(element('span', label))
    stamp.dataset.tone = failed ? 'failed' : running ? 'running' : item.status
  }
  if (time && (!label || running)) {
    const node = element('time')
    node.dateTime = time
    if (running) node.dataset.duration = ''
    updateClock(node, Date.now())
    stamp.append(node)
  }
  return stamp
}

export function threadItem(entry, view, open, settle, issue) {
  const { item, project, section } = entry
  const selected = view.thread?.id === item.id && get('issuePage').hidden
  const draft = section === 'drafts'
  const settled = section === 'settled'
  const pending = draft || (!selected && !!item.draft?.trim())
  const row = element('div', '', 'inbox-entry')
  const button = element('button', '', draft ? 'draft-row' : 'thread')
  button.dataset.threadId = item.id
  if (!draft) {
    button.setAttribute('aria-keyshortcuts', 'F2 Shift+F10')
    button.setAttribute('aria-description', '双击或按 F2 重命名')
  }
  row.dataset.section = section
  if (pending) row.classList.add('has-draft')
  if (selected) button.setAttribute('aria-current', 'page')
  const title = item.title || '新会话'
  const device = view.state.deviceName || '本机'
  button.title = [title, project.path, item.branch, item.worktreePath, view.state.providers?.[item.provider]?.name || providerLabel[item.provider] || item.provider, statusLabel[item.status]].filter(Boolean).join(' · ')
  const top = element('span', '', 'thread-meta')
  if (pending) {
    const pen = get('new').querySelector('svg').cloneNode(true)
    pen.classList.add('draft-mark')
    pen.setAttribute('aria-hidden', 'false')
    pen.setAttribute('aria-label', '含草稿')
    top.append(pen)
  }
  const name = element('span', title, 'thread-title truncate')
  top.append(projectMark(project), settled ? name : element('span', project.name, 'thread-project truncate'))
  if (issue) {
    const mark = element('span', '#' + issue.id, 'thread-issue')
    mark.title = issue.title
    top.append(mark)
  }
  top.append(timestamp(entry, view.failed.includes(item.id)))
  button.append(top)
  if (!settled) button.append(name)
  if (!draft && !settled) {
    const bottom = element('span', '', 'thread-environment')
    bottom.append(clone('sidebar-laptop'), element('span', device, 'truncate'))
    if (item.worktreePath && !project.scratch) {
      const tree = element('span', '', 'worktree-indicator')
      tree.title = [item.worktreeCleaned && '已清理', item.branch, item.worktreePath].filter(Boolean).join(' · ')
      tree.classList.toggle('cleaned', !!item.worktreeCleaned)
      tree.setAttribute('aria-label', '工作树 ' + tree.title)
      tree.append(clone('worktree-icon'))
      bottom.append(tree)
    }
    bottom.append(providerStack(item, view.state))
    button.append(bottom)
  }
  button.addEventListener('click', () => open(project.id, item.id))
  row.append(button)
  if (view.state.supportsSettlement && !item.background && !draft && ['completed','failed','cancelled','unknown'].includes(item.status)) {
    const action = element('button', '', 'settle-thread tool-icon')
    action.title = settled ? '恢复会话' : '收尾'
    action.setAttribute('aria-label', action.title + '「' + title + '」')
    action.append(clone(settled ? 'sidebar-restore' : 'sidebar-settle'))
    action.disabled = !view.ready || view.busy
    action.addEventListener('click', () => settle(item.id, !settled))
    row.append(action)
  }
  return row
}
