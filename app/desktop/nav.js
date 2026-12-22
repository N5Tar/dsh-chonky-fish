/**
 * 桌面页面的导航：主页卡片和每页顶部的快捷切换共用这一份。
 * 每项：[id, 标题, 说明, 图标, 独立页地址（可选，缺省为 /page?view=id）]
 */
import { DESKTOP, ROUTES } from '../../core/contracts/spec.js'
import { createI18n } from '../shared/i18n/index.js'

export function hostLocale(hostMode) {
  return hostMode?.localeState?.().resolvedLocale || 'zh-CN'
}

export function hostI18n(hostMode) {
  return createI18n(hostLocale(hostMode))
}

const MENU_I18N_KEY = {
  chat: 'chat', wallet: 'wallet', settings: 'settings', sense: 'sense', diary: 'diary', social: 'social',
  schedule: 'schedule', skills: 'skills', abs: 'abs', preferences: 'preferences', models: 'models',
  mcp: 'mcp', cua: 'cua', plugins: 'plugins', 'ui-kit': 'uiKit',
}

const GROUP_I18N_KEY = {
  '概览': 'companion.group.overview',
  '日常陪伴': 'companion.group.daily',
  '驱动与日程': 'companion.group.drive',
  '系统与接入': 'companion.group.system',
}

export const MENUS = [
  ['chat', '悄悄话', '和鱼鱼说话，实时对话与陪伴', 'chat'],
  ['wallet', '零花钱', '贝壳余额、小卖部与收支账本', 'wallet'],
  ['settings', '人格设定', '名字、补充人格与个人档案目录', 'settings'],
  ['sense', '感知', '鱼鱼从对话里记住的生活事件', 'sense'],
  ['diary', '日记', '鱼鱼自己写下的每日记录', 'diary'],
  ['social', '社交', '钉钉、Discord 与访客会话', 'social'],
  ['schedule', '日程', '鱼鱼给自己排的提醒与到点安排', 'schedule', DESKTOP.routes.schedulePage],
  ['skills', '技能', '鱼鱼学会的技能与经验', 'skills', DESKTOP.routes.skillsPage],
  ['abs', 'ABS 实验台', '内部驱动、行动倾向与时间节律', 'abs', `${DESKTOP.routes.page}?view=abs`],
  ['preferences', '设置', '已加载功能的设置与桌面偏好', 'preferences', DESKTOP.routes.settingsPage],
  ['models', '模型厂商', 'OpenAI 兼容接口，流式 stream 回复', 'models', ROUTES.modelsPage],
  ['mcp', '外部 MCP', 'Google OAuth 与自定义远程/本地工具', 'mcp', ROUTES.mcpPage],
  ['cua', '桌面操控', 'Cua 驱动状态、权限引导与工具开关', 'cua', ROUTES.cuaPage],
  ['plugins', '插件管理', '管理桌面插件、权限与运行状态', 'plugins', DESKTOP.routes.plugins],
  ['ui-kit', '组件库', 'Apple 桌面设计规范与交互组件预览', 'uikit', DESKTOP.routes.uiKitPage],
]
export const VIEWS = ['chat', 'wallet', 'settings', 'sense', 'diary', 'social', 'abs']

export const SIDEBAR_GROUPS = [
  { label: '概览', ids: ['home'] },
  { label: '日常陪伴', ids: ['chat', 'wallet', 'settings', 'sense', 'diary', 'social'] },
  { label: '驱动与日程', ids: ['schedule', 'skills', 'abs'] },
  { label: '系统与接入', ids: ['models', 'mcp', 'cua', 'preferences', 'plugins', 'ui-kit'] },
]

export const MENU_ICONS = {
  plugins: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h5a3 3 0 1 1 6 0h5v5a3 3 0 1 1 0 6v5h-5a3 3 0 1 0-6 0H4v-5a3 3 0 1 0 0-6Z"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7A8.4 8.4 0 0 1 4 11.5a8.5 8.5 0 0 1 4.7-7.6A8.4 8.4 0 0 1 12.5 3h.5a8.5 8.5 0 0 1 8 8v.5Z"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10V7a3 3 0 0 1 3-3h10"/><circle cx="16.5" cy="13" r="1.2" fill="currentColor" stroke="none"/></svg>',
  settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-1.9 1.9-.06-.06A1.65 1.65 0 0 0 16 18.4a1.65 1.65 0 0 0-1 1.52V20h-2.7v-.09A1.65 1.65 0 0 0 11 18.4a1.65 1.65 0 0 0-1.82.33l-.06.06-1.9-1.9.06-.06A1.65 1.65 0 0 0 7.6 15a1.65 1.65 0 0 0-1.52-1H6v-2.7h.09A1.65 1.65 0 0 0 7.6 10a1.65 1.65 0 0 0-.33-1.82l-.06-.06 1.9-1.9.06.06A1.65 1.65 0 0 0 11 6.6a1.65 1.65 0 0 0 1-1.52V5h2.7v.09A1.65 1.65 0 0 0 16 6.6a1.65 1.65 0 0 0 1.82-.33l.06-.06 1.9 1.9-.06.06A1.65 1.65 0 0 0 19.4 10a1.65 1.65 0 0 0 1.52 1H21v2.7h-.09A1.65 1.65 0 0 0 19.4 15Z"/></svg>',
  sense: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3l1.7 5.1L18 10l-5.3 1.9L11 17l-1.7-5.1L4 10l5.3-1.9Z"/><path d="M18.5 15.5l.65 1.85L21 18l-1.85.65-.65 1.85-.65-1.85L16 18l1.85-.65Z"/></svg>',
  diary: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h11a2 2 0 0 1 2 2v16H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z"/><path d="M8 3v18M11 8h6M11 12h6M11 16h4"/></svg>',
  social: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="9" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="10" r="2.4"/><path d="M15.8 18.8a4.2 4.2 0 0 1 5-3.2"/></svg>',
  schedule: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17M8 14h3M8 17h6"/></svg>',
  skills: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5C8 2 4 3 3 4v15c3-2 6-1 9 1 3-2 6-3 9-1V4c-3-2-6-1-9 1Z"/><path d="M12 5v15"/></svg>',
  preferences: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  abs: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l2.5-6.5 4 13L16.5 12H21"/></svg>',
  models: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.2"/><path d="M12 4v4.8M12 15.2V20M4 12h4.8M15.2 12H20"/></svg>',
  mcp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 19.5 7.3v9.4L12 21l-7.5-4.3V7.3L12 3Z"/><path d="M12 12 19.5 7.3M12 12v9M12 12 4.5 7.3"/></svg>',
  cua: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2.2"/><path d="M8 20h8M12 16v4"/><path d="m10.5 8 4.8 2.4-2.1.7-.7 2.1Z"/></svg>',
  uikit: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.8"/><circle cx="17" cy="17" r="3.5"/></svg>',
  home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/></svg>',
}

// 启停选择须重启后生效，页面入口只使用此刻已经加载的贡献。
export function isPluginActive(hostMode, id) {
  return !hostMode?.catalog || hostMode.catalog.active.includes(id)
}

export function isViewActive(hostMode, view) {
  const catalog = hostMode?.catalog
  return !catalog || catalog.plugins.some(plugin => catalog.active.includes(plugin.id) && plugin.views.includes(view))
}

export function activeMenus(hostMode) {
  const { t } = hostI18n(hostMode)
  return MENUS.filter(([view]) => isViewActive(hostMode, view)).map(item => {
    const [id, title, detail, icon, href] = item
    const key = MENU_I18N_KEY[id]
    if (!key) return item
    return [id, t(`companion.menu.${key}.title`), t(`companion.menu.${key}.desc`), icon, href]
  })
}

export function renderNavItems(activeView, hostMode) {
  return activeMenus(hostMode).map(([id, title, _detail, _icon, href]) => {
    const target = href || `${DESKTOP.routes.page}?view=${id}`
    const current = id === activeView ? ' aria-current="page"' : ''
    return `<a class="desktop-nav-pill${id === activeView ? ' is-active' : ''}" href="${target}"${current}>${title}</a>`
  }).join('')
}

export function renderSidebarGroups(activeView, hostMode) {
  const { t } = hostI18n(hostMode)
  const byId = new Map(activeMenus(hostMode).map(item => [item[0], item]))
  return SIDEBAR_GROUPS.map(group => {
    const items = group.ids.map(id => {
      if (id === 'home' && isViewActive(hostMode, id)) {
        const active = activeView === 'home'
        return `<a class="cf-sidebar-item${active ? ' is-active' : ''}" href="${DESKTOP.routes.page}"${active ? ' aria-current="page"' : ''}>${MENU_ICONS.home}<span>${t('companion.nav.home')}</span></a>`
      }
      const row = byId.get(id)
      if (!row) return ''
      const [, title, , iconKey, href] = row
      const target = href || `${DESKTOP.routes.page}?view=${id}`
      const active = id === activeView
      return `<a class="cf-sidebar-item${active ? ' is-active' : ''}" href="${target}"${active ? ' aria-current="page"' : ''}>${MENU_ICONS[iconKey] || ''}<span>${title}</span></a>`
    }).join('')
    if (!items) return ''
    const label = GROUP_I18N_KEY[group.label] ? t(GROUP_I18N_KEY[group.label]) : group.label
    return `<div class="cf-sidebar-group"><div class="cf-sidebar-label">${label}</div>${items}</div>`
  }).join('')
}

