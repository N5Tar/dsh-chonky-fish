/**
 * 桌面端统一 Apple macOS 窗口外壳 HTML 渲染（纯模板，不处理 HTTP 请求）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ASSETS, DESKTOP } from '../../../core/contracts/spec.js'
import { workWindow } from '../work/manifest.js'
import { isViewActive, renderNavItems, renderSidebarGroups } from '../nav.js'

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
  const safeNotice = escapeHtml(notice)
  const navItems = renderNavItems(activeId, hostMode)
  const work = activeId && activeId !== 'home' && hostMode?.catalog?.active.includes(workWindow.id)
    ? `<button type="button" class="cf-btn is-secondary is-sm" data-open-work="${escapeHtml(activeId)}"${hostMode.shell?.webview2 ? ' data-webview2' : ''} hidden>工作台</button>`
    : ''
  const safeTitle = escapeHtml(title)
  return `<header id="desktop-access-notice" class="cf-toolbar"><div class="cf-toolbar-left">${isViewActive(hostMode, 'home') ? `<a class="desktop-back" href="${DESKTOP.routes.page}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>主页</span></a>` : ''}${safeTitle ? `<span class="cf-toolbar-title">${safeTitle}</span>` : ''}<nav class="desktop-nav" aria-label="快捷切换">${navItems}</nav></div><div class="desktop-right">${rightExtra}${work}<details class="desktop-notice-wrap"><summary title="${safeNotice}"><span class="desktop-notice-dot" aria-hidden="true"></span><span>${escapeHtml(hostMode?.shell?.noticeLabel || '全权限')}</span></summary><div class="desktop-notice-pop" role="note">${safeNotice}</div></details></div></header>`
}

export function renderDesktopSidebar({ activeId, hostMode } = {}) {
  const avatar = isViewActive(hostMode, 'home') ? readAvatarSrc() : ''
  const avatarImg = avatar
    ? `<img class="cf-sidebar-avatar" src="${avatar}" width="30" height="30" alt="大肥鱼头像"/>`
    : `<span class="cf-sidebar-avatar" aria-hidden="true" style="display:grid;place-items:center;">🐟</span>`
  const modePill = hostMode
    ? `<span class="cf-pill ${hostMode.readOnly ? 'is-warn' : 'is-ok'}" title="${escapeHtml(hostMode.reason || '')}" style="width:100%;justify-content:center;"><span class="cf-pill-dot" aria-hidden="true"></span><span>${escapeHtml(hostMode.label || '桌面托管')}</span></span>`
    : ''
  return `<aside class="cf-sidebar" aria-label="桌面导航"><a class="cf-sidebar-brand"${isViewActive(hostMode, 'home') ? ` href="${DESKTOP.routes.page}"` : ''}>${avatarImg}<span class="cf-sidebar-title"><strong>大肥鱼</strong><span>Desktop Studio</span></span></a>${renderSidebarGroups(activeId, hostMode)}${modePill ? `<div class="cf-sidebar-foot">${modePill}</div>` : ''}</aside>`
}

export function renderDesktopWindow({ activeId, title = '', notice = '', hostMode, rightExtra = '', bodyHtml = '' } = {}) {
  return `<div class="cf-window">${renderDesktopSidebar({ activeId, hostMode })}<div class="cf-main">${renderDesktopToolbar({ activeId, hostMode, title, notice, rightExtra })}${bodyHtml}</div></div>`
}

export function renderDesktopDocument({ activeId, title = '', notice = '', hostMode, rightExtra = '', headExtra = '', bodyHtml = '', tailHtml = '' } = {}) {
  const safeTitle = escapeHtml(title)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${safeTitle ? `${safeTitle} · 大肥鱼` : '大肥鱼'}</title>
${desktopUiHeadTags()}
${headExtra}
</head>
<body class="cf-app-body">
${renderDesktopWindow({ activeId, title, notice, hostMode, rightExtra, bodyHtml })}
${tailHtml}
</body>
</html>`
}
