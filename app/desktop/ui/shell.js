/**
 * 桌面端统一 Apple macOS 窗口外壳 HTML 渲染（纯模板，不处理 HTTP 请求）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ASSETS, DESKTOP } from '../../../core/contracts/spec.js'
import { workWindow } from '../work/manifest.js'
import { hostI18n, hostLocale, isViewActive, renderNavItems, renderSidebarGroups } from '../nav.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')

let cachedAvatar = null
function readAvatarSrc() {
  if (cachedAvatar !== null) return cachedAvatar
  try {
    const assets = JSON.parse(readFileSync(join(root, ASSETS.file), 'utf8'))
    cachedAvatar = typeof assets.avatar === 'string' ? assets.avatar : ''
  } catch {
    cachedAvatar = ''
  }
  return cachedAvatar
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function desktopUiHeadTags() {
  const r = DESKTOP.routes
  return `<link rel="stylesheet" href="${r.uiTokens}"/>\n<link rel="stylesheet" href="${r.uiComponentsCss}"/>\n<script src="${r.uiComponentsJs}" defer></script>`
}

export function renderDesktopToolbar({ activeId, hostMode, title = '', notice = '', rightExtra = '' } = {}) {
  const { t } = hostI18n(hostMode)
  const safeNotice = escapeHtml(notice)
  const navItems = renderNavItems(activeId, hostMode)
  const safeTitle = escapeHtml(title)
  return `<header id="desktop-access-notice" class="cf-toolbar"><div class="cf-toolbar-left">${isViewActive(hostMode, 'home') ? `<a class="desktop-back" href="${DESKTOP.routes.page}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>${t('companion.nav.homeShort')}</span></a>` : ''}${safeTitle ? `<span class="cf-toolbar-title">${safeTitle}</span>` : ''}<nav class="desktop-nav" aria-label="${t('companion.nav.quickSwitch')}">${navItems}</nav></div><div class="desktop-right">${rightExtra}<details class="desktop-notice-wrap"><summary title="${safeNotice}"><span class="desktop-notice-dot" aria-hidden="true"></span><span>${escapeHtml(hostMode?.shell?.noticeLabel || t('companion.nav.fullAccess'))}</span></summary><div class="desktop-notice-pop" role="note">${safeNotice}</div></details></div></header>`
}

export function renderDesktopSidebar({ activeId, hostMode } = {}) {
  const { t } = hostI18n(hostMode)
  const avatar = readAvatarSrc()
  const avatarImg = avatar
    ? `<img src="${avatar}" width="20" height="20" alt=""/>`
    : `<span class="cf-page-switch-fallback" aria-hidden="true">🐟</span>`
  const canOpenChat = activeId !== 'chat' && isViewActive(hostMode, 'chat')
  const companion = canOpenChat
    ? `<a class="cf-seg-btn is-active" aria-current="page" href="${DESKTOP.routes.page}?view=chat">${avatarImg}${t('nav.companion')}</a>`
    : `<span class="cf-seg-btn is-active" aria-current="page">${avatarImg}${t('nav.companion')}</span>`
  const workEnabled = hostMode?.catalog?.active.includes(workWindow.id)
  const workBtn = workEnabled
    ? `<button type="button" class="cf-seg-btn" data-open-work="${escapeHtml(activeId || 'home')}"${hostMode.shell?.webview2 ? ' data-webview2' : ''} hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M8 6V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1M3 12h18M12 11v3"/></svg>${t('nav.work')}</button>`
    : ''
  const switcher = `<nav class="cf-segmented page-switch" aria-label="${t('nav.switchPage')}">${companion}${workBtn}</nav>`
  const modePill = hostMode
    ? `<span class="cf-pill ${hostMode.readOnly ? 'is-warn' : 'is-ok'}" title="${escapeHtml(hostMode.reason || '')}" style="width:100%;justify-content:center;"><span class="cf-pill-dot" aria-hidden="true"></span><span>${escapeHtml(hostMode.label || t('companion.nav.desktopHosted'))}</span></span>`
    : ''
  return `<aside class="cf-sidebar" aria-label="${t('companion.nav.desktopNav')}">${switcher}${renderSidebarGroups(activeId, hostMode)}${modePill ? `<div class="cf-sidebar-foot">${modePill}</div>` : ''}</aside>`
}

export function renderDesktopWindow({ activeId, title = '', notice = '', hostMode, rightExtra = '', bodyHtml = '' } = {}) {
  return `<div class="cf-window">${renderDesktopSidebar({ activeId, hostMode })}<div class="cf-main">${renderDesktopToolbar({ activeId, hostMode, title, notice, rightExtra })}${bodyHtml}</div></div>`
}

export function renderDesktopDocument({ activeId, title = '', notice = '', hostMode, rightExtra = '', headExtra = '', bodyHtml = '', tailHtml = '' } = {}) {
  const { t } = hostI18n(hostMode)
  const locale = hostLocale(hostMode)
  const safeTitle = escapeHtml(title)
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safeTitle ? escapeHtml(t('companion.pageTitle', { title })) : escapeHtml(t('companion.appName'))}</title>
${desktopUiHeadTags()}
${headExtra}
</head>
<body class="cf-app-body">
${renderDesktopWindow({ activeId, title, notice, hostMode, rightExtra, bodyHtml })}
${tailHtml}
</body>
</html>`
}
