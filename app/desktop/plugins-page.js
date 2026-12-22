/** 桌面内置插件的本地管理页。页面只提交意图，原生窗口确认后由宿主保存。 */
import { hostI18n } from './nav.js'
import { escapeHtml, renderPageShell, safeJsonScript } from './pages/page-shell.js'

const groupKeys = {
  desktop: 'companion.plugins.group.desktop',
  work: 'companion.plugins.group.work',
  pet: 'companion.plugins.group.pet',
  companion: 'companion.plugins.group.companion',
  connections: 'companion.plugins.group.connections',
}

const permissionLabels = {
  'work.projects': '选择本机项目文件夹，切换 Git 分支和管理工作树', 'work.drafts': '在本机保存对话和草稿',
  'work.execute': '以全权限运行本机已签名的 CLI', 'work.read': '读取本机文件', 'work.edit': '修改本机文件',
  'work.notify': '向桌宠发送待处理、完成或失败状态',
  'work.issues': '在本机关联会话和保存已发布的内容。引用时只发送议题编号和查询方式，模型可在本轮按需读取共享正文',
  'work.automate': '允许执行器读取和操作当前工作会话的网页、执行页面脚本、截图和上传文件',
  routes: '提供本机接口', 'plugins.manage': '管理插件', power: '阻止休眠',
  'config.write': '修改设置', 'models.manage': '管理模型', 'models.use': '调用模型',
  'mcp.manage': '管理 MCP', 'mcp.use': '为工作会话接入已分配的 MCP 工具', network: '访问网络', process: '启动进程',
  'state.write': '写入陪伴资料', 'wallet.write': '修改账本', 'profile.read': '读取个人档案',
  'full-access': '本机全权限', 'session.write': '写入会话', 'chat.read': '读取对话',
  'chat.deliver': '投递消息', 'chat.send': '发送对话', timer: '定时运行',
  tools: '注册工具', 'tools.inspect': '查看工具', 'tools.execute': '执行工具',
  events: '订阅事件', 'skills.write': '修改技能', 'diary.write': '写入日记',
  'memory.write': '写入记忆', perception: '采集前台活动', migration: '导入导出资料',
  onboarding: '初始化资料', microphone: '使用麦克风', 'native.avatar': '显示桌宠',
  'native.input': '接收快捷输入',
}

const statusMeta = {
  active: ['companion.plugins.status.active', 'is-ok'],
  readonly: ['companion.plugins.status.readonly', 'is-accent'],
  disabled: ['companion.plugins.status.disabled', ''],
  blocked: ['companion.plugins.status.blocked', 'is-warn'],
  failed: ['companion.plugins.status.failed', 'is-danger'],
  invalid: ['companion.plugins.status.invalid', 'is-warn'],
}

const extraCss = `
  .plugin-list > h2 { margin: 4px 0 9px 4px; font-size: 14px; }
  .plugin-list > h2 span { color: var(--cf-ink-tertiary); font-weight: 500; margin-left: 6px; }
  .plugin-copy { min-width: 0; overflow-wrap: anywhere; font-size: 12px; line-height: 1.6; color: var(--cf-ink-secondary); }
  .plugin-name { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; margin-bottom: 3px; }
  .plugin-name strong { color: var(--cf-ink); font-size: 14px; }
  .plugin-copy .issue { color: var(--cf-danger); }
  .plugin-copy .impact { color: var(--cf-warn); }
  .plugin-copy summary { cursor: pointer; color: var(--cf-accent); width: fit-content; }
  .plugin-copy summary:focus-visible { outline: 2px solid var(--cf-accent); outline-offset: 2px; }
  .plugin-copy details { margin-top: 3px; }
  .plugin-row[hidden] { display: none; }
  .plugin-row > button { flex-shrink: 0; min-width: 62px; }
  .plugin-row > small { text-align: center; color: var(--cf-ink-secondary); min-width: 62px; }
  .plugin-filters { display: flex; align-items: center; gap: 10px; }
  .plugin-filters > .cf-dropdown, .plugin-filters > select { flex: none; width: 134px; }
  .plugin-filters input { flex: 1; min-width: 0; }
  .plugin-filters output { color: var(--cf-ink-secondary); font-size: 12px; white-space: nowrap; }
  @media (max-width: 520px) {
    .plugin-filters { flex-wrap: wrap; }
    .plugin-filters input { flex-basis: 100%; }
    .plugin-row { padding: 12px; gap: 10px; }
  }
`

// 只标出已选择启用的依赖方。取消某项待重启变更后，下一次渲染会重新计算。
function affectedPlugins(plugins, id) {
  const affected = new Set([id])
  for (const key of affected) {
    for (const item of plugins) {
      if (item.enabled && item.requires.includes(key)) affected.add(item.id)
    }
  }
  return plugins.filter(item => item.id !== id && affected.has(item.id))
}

function pluginRow(plugin, plugins, byId, shell, t) {
  const name = escapeHtml(plugin.title)
  const sep = t('composer.listSeparator')
  const names = keys => keys.map(key => escapeHtml(byId.get(key)?.title || key)).join(sep)
  const affected = plugin.enabled && !plugin.required ? affectedPlugins(plugins, plugin.id) : []
  const missing = plugin.requires.filter(key => !byId.get(key)?.enabled)
  const canChange = plugin.enabled || !missing.length
  const action = plugin.pendingRestart ? t('companion.plugins.action.undo') : plugin.enabled ? t('companion.plugins.action.disable') : t('companion.plugins.action.enable')
  const pending = plugin.pendingRestart ? (plugin.enabled ? t('companion.plugins.pendingEnable') : t('companion.plugins.pendingDisable')) : ''
  const status = plugin.status === 'disabled' && plugin.error ? 'invalid' : plugin.status
  const [labelKey, tone] = statusMeta[status] || statusMeta.failed
  const label = t(labelKey)
  const filter = plugin.error || ['blocked', 'failed', 'invalid'].includes(status) ? 'issue' : status
  return `<div class="cf-group-row plugin-row" data-status="${escapeHtml(filter)}" data-pending="${!!pending}">
    <div class="plugin-copy">
      <div class="plugin-name">
        <strong>${name}</strong>
        <span class="cf-pill ${tone}"><span class="cf-pill-dot"></span>${escapeHtml(label)}</span>
        ${pending ? `<span class="cf-pill is-warn">${escapeHtml(pending)}</span>` : ''}
      </div>
      ${plugin.error ? `<div class="issue">${escapeHtml(plugin.error)}</div>` : ''}
      <div>${escapeHtml(t('companion.plugins.permissionsPrefix'))}${plugin.permissions.map(key => escapeHtml(shell?.permissionLabels?.[key] || permissionLabels[key] || key)).join(sep) || escapeHtml(t('companion.plugins.noExtraPermissions'))}</div>
      ${plugin.includes?.length ? `<div>${escapeHtml(t('companion.plugins.includesPrefix'))}${names(plugin.includes.map(item => item.id))}</div>` : ''}
      ${plugin.permissions.includes('work.execute') ? '<div class="impact">执行器沿用本机登录，默认以当前用户的全权限运行，无需逐次确认即可执行命令、读写项目外的文件、联网并向云端服务发送工作内容。请只打开可信项目。</div>' : ''}
      ${plugin.id === 'work.codex' ? `<div class="impact">${escapeHtml(shell?.codexNotice || '本机 Codex 启用 Computer Use 后可直接查看和操作其他应用，工作台自动允许单次访问。屏幕内容可能发送给模型。')}</div>` : ''}
      ${plugin.permissions.includes('work.notify') ? '<div>默认关闭，在工作台设置。示例「有一步需要你看看。」不含工作内容。</div>' : ''}
      ${plugin.permissions.includes('work.drafts') ? '<div>工作台与宠物陪伴在同一窗口切换，记录分开保存。发送任务需另行启用执行器。</div>' : ''}
      ${plugin.permissions.includes('full-access') ? '<div class="impact">可按当前用户权限直接读写文件和执行命令，无沙箱，执行前不会再请求确认。</div>' : ''}
      ${missing.length ? `<div class="impact">${escapeHtml(t('companion.plugins.requiresPrefix'))}${names(missing)}</div>` : ''}
      ${affected.length ? `<div class="impact">${escapeHtml(t('companion.plugins.affectedPrefix'))}${names(affected.map(item => item.id))}</div>` : ''}
      <details>
        <summary>${escapeHtml(t('companion.plugins.detailsSummary'))}</summary>
        <div>${escapeHtml(t('companion.plugins.idPrefix'))}${escapeHtml(plugin.id)}${plugin.version ? ` · v${escapeHtml(plugin.version)}` : ''}</div>
        <div>${escapeHtml(t('companion.plugins.depsPrefix'))}${names(plugin.requires) || escapeHtml(t('companion.plugins.depsNone'))}</div>
        ${plugin.permissions.length ? `<div>${escapeHtml(t('companion.plugins.permIdsPrefix'))}${plugin.permissions.map(escapeHtml).join(sep)}</div>` : ''}
      </details>
    </div>
    ${plugin.required ? `<small>${escapeHtml(t('companion.plugins.required'))}</small>` : `<button type="button" class="cf-btn is-sm ${plugin.enabled ? 'is-secondary' : 'is-primary'}" disabled
      aria-label="${escapeHtml(action)}${name}" ${canChange ? `data-plugin="${escapeHtml(plugin.id)}" data-enabled="${!plugin.enabled}"` : ''}>${escapeHtml(action)}</button>`}
  </div>`
}

export function pluginsPageHtml({ catalog, notice, hostMode }) {
  const { t } = hostI18n(hostMode)
  const { plugins, revision } = catalog
  const byId = new Map(plugins.map(plugin => [plugin.id, plugin]))
  const groups = new Map()
  for (const plugin of plugins) {
    if (!groups.has(plugin.group)) groups.set(plugin.group, [])
    groups.get(plugin.group).push(plugin)
  }
  const pending = plugins.filter(plugin => plugin.pendingRestart)
  const bodyHtml = `
    <div id="plugin-bridge-note" class="info-banner" role="status">${escapeHtml(t('companion.plugins.bridgeNote', { shell: hostMode?.shell?.name || 'macOS' }))}</div>
    ${catalog.interrupted ? `<div class="readonly-banner" role="status">${escapeHtml(t('companion.plugins.interrupted'))}</div>` : ''}
    ${pending.length ? `<div class="readonly-banner" role="status">${escapeHtml(t('companion.plugins.pendingChanges', { count: pending.length }))}</div>` : ''}
    <div class="plugin-filters">
      <input id="plugin-search" type="search" aria-label="${escapeHtml(t('companion.plugins.searchLabel'))}" placeholder="${escapeHtml(t('companion.plugins.searchPlaceholder'))}">
      <select id="plugin-filter" aria-label="${escapeHtml(t('companion.plugins.filterLabel'))}">
        <option value="">${escapeHtml(t('companion.plugins.filterAll'))}</option>
        <option value="active">${escapeHtml(t('companion.plugins.status.active'))}</option>
        <option value="readonly">${escapeHtml(t('companion.plugins.status.readonly'))}</option>
        <option value="disabled">${escapeHtml(t('companion.plugins.status.disabled'))}</option>
        <option value="issue">${escapeHtml(t('companion.plugins.filterIssue'))}</option>
        <option value="pending">${escapeHtml(t('companion.plugins.filterPending'))}</option>
      </select>
      <output id="plugin-count" aria-live="polite">${escapeHtml(t('companion.plugins.totalCount', { count: plugins.length }))}</output>
    </div>
    ${Array.from(groups, ([group, items]) => `<section class="plugin-list">
      <h2>${escapeHtml(groupKeys[group] ? t(groupKeys[group]) : group)}<span>${items.length}</span></h2>
      <div class="cf-group">${items.map(plugin => pluginRow(plugin, plugins, byId, hostMode?.shell, t)).join('')}</div>
    </section>`).join('')}
    <div class="empty-state" id="plugin-empty" hidden>${escapeHtml(t('companion.plugins.empty'))}</div>`

  const inlineScript = `
    const search = document.getElementById('plugin-search')
    const filter = document.getElementById('plugin-filter')
    const countTemplate = ${safeJsonScript(t('companion.plugins.totalCount'))}
    function updateList() {
      const query = search.value.trim().toLowerCase()
      let total = 0
      for (const group of document.querySelectorAll('.plugin-list')) {
        let visible = 0
        for (const row of group.querySelectorAll('.plugin-row')) {
          const matches = filter.value === 'pending' ? row.dataset.pending === 'true'
            : !filter.value || filter.value === row.dataset.status
          row.hidden = !matches || !row.textContent.toLowerCase().includes(query)
          if (!row.hidden) visible++
        }
        group.hidden = !visible
        group.querySelector('h2 span').textContent = String(visible)
        total += visible
      }
      document.getElementById('plugin-count').textContent = countTemplate.replace('{count}', String(total))
      document.getElementById('plugin-empty').hidden = !!total
    }
    search.addEventListener('input', updateList)
    filter.addEventListener('change', updateList)
    if (typeof ${hostMode?.shell?.webview2 ? 'window.chrome?.webview' : 'window.webkit?.messageHandlers?.desktopPlugins'}?.postMessage === 'function') {
      document.getElementById('plugin-bridge-note').hidden = true
      const revision = ${safeJsonScript(revision)}
      for (const button of document.querySelectorAll('button[data-plugin]')) {
        button.disabled = false
        button.addEventListener('click', () => {
          const id = button.dataset.plugin
          const enabled = button.dataset.enabled === 'true'
          ${hostMode?.shell?.webview2 ? "window.chrome.webview.postMessage({ type: 'plugins.set', id, enabled, revision })" : 'window.webkit.messageHandlers.desktopPlugins.postMessage({ id, enabled, revision })'}
        })
      }
    }
  `
  return renderPageShell({
    activeNav: 'plugins',
    title: t('companion.plugins.title'),
    eyebrow: t('companion.plugins.eyebrow'),
    heading: t('companion.plugins.title'),
    lead: hostMode?.readOnly ? t('companion.plugins.leadReadonly') : t('companion.plugins.lead'),
    bodyHtml, inlineScript, extraCss, notice, hostMode: hostMode?.catalog === catalog ? hostMode : { ...hostMode, catalog },
  })
}
