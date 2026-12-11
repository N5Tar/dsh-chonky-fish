/**
 * 桌面页面宿主。页面仍是 app/dsh/ui 里的那一份。
 * 零花钱、人格、感知、日记、社交走原来的模块；悄悄话的一轮对话走 Pi。
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { createResources } from '../shared/resources/index.js'
import { platform } from '../shared/platform/index.js'
import { createDiaryModule } from '../../core/modules/diary/index.js'
import { handleDiaryRequest } from '../../core/modules/diary/http.js'
import { handleEventsRequest } from '../../core/modules/event-engine/delivery/query.js'
import { countEvents, countEventsInWindow, listEvents, listEventsInWindow, maxEventSeqInWindow, openEventDatabase, summarizeEvents } from '../shared/storage/event-engine/sqlite.js'
import { createPeerBindings } from '../../core/modules/social/peer-bindings.js'
import { createSocialService } from '../../core/modules/social/service.js'
import { createSocialHttpHandler } from '../dsh/adapters/social/http.js'
import { createAbsStore } from '../../core/modules/abs/store.js'
import { createAbsService } from '../../core/modules/abs/service.js'
import { createAbsActivityRepository } from '../shared/storage/abs/sqlite.js'
import { createAbsActivitiesHttpHandler, createAbsHttpHandler } from '../dsh/adapters/abs/http.js'
import { normalizeProfileDirectory } from '../../core/modules/persona/profile-directory.js'
import { ABS_ACTION_VIEWS, ASSETS, DEFAULT_PANEL_PROMPT, DESKTOP, PERSONAL_PROFILE_OVERVIEW_FILE, PRESET, ROUTES, STORAGE_KEYS, WORKSPACE_DIR } from '../../core/contracts/spec.js'
import { createConnectionHandler } from '../shared/connections/http.js'
import { getActiveProvider } from '../shared/models/store.js'
import { createDesktopAbsHost } from './abs-host.js'
import { absPageHtml } from './abs-page.js'
import { detectSharedHostMode } from './host-lock.js'
import { createReadOnlyAbsHandlers, createReadOnlySocialHandler } from './readonly-views.js'
import { createPiHost, FULL_ACCESS_NOTICE, personaPrompt } from './pi-host.js'
import { createFishRuntime } from './fish-runtime.js'
import { registerChatRoutes } from './chat-http.js'
import { installDesktopModules } from './modules/index.js'
import { buildVoiceBundle } from './voice-bundle.js'
import { MENUS, MENU_ICONS, VIEWS, renderNavItems } from './nav.js'

const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '0.0.0' }
  catch { return '0.0.0' }
})()

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

let cachedAssets = null
function readAssets() {
  if (!cachedAssets) {
    cachedAssets = JSON.parse(readFileSync(join(root, 'assets/assets.json'), 'utf8'))
  }
  return cachedAssets
}

function clientResources() {
  const assets = readAssets()
  return {
    preset: PRESET,
    workspaceName: WORKSPACE_DIR,
    routes: ROUTES,
    storageKeys: STORAGE_KEYS,
    absActions: ABS_ACTION_VIEWS,
    defaultPanelPrompt: DEFAULT_PANEL_PROMPT,
    profileOverviewFile: PERSONAL_PROFILE_OVERVIEW_FILE,
    assets: { avatar: assets.avatar, poses: assets.poses },
  }
}

function homeHtml(notice, avatarSrc, hostMode = null) {
  const chevron = '<svg class="card-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>'
  const card = ([view, title, detail, iconKey, href]) => {
    const isLink = Boolean(href)
    const badge = isLink ? `<span class="card-badge" data-count-for="${view}" aria-live="polite"></span>` : ''
    return `<a class="home-card" data-view="${view}" href="${href || '/page?view=' + view}">
      <div class="card-head">
        <span class="home-icon icon-${iconKey}" aria-hidden="true">${MENU_ICONS[iconKey] || ''}</span>
        ${badge}
        ${chevron}
      </div>
      <div class="card-copy">
        <span class="home-title">${title}</span>
        <small>${detail}</small>
      </div>
    </a>`
  }
  const places = MENUS.filter(item => !item[4]).map(card).join('')
  const links = MENUS.filter(item => item[4]).map(card).join('')
  const safeNotice = escapeHtml(notice)
  const avatarImg = avatarSrc
    ? `<img class="hero-avatar" src="${avatarSrc}" width="68" height="68" alt="大肥鱼头像"/>`
    : `<div class="hero-avatar hero-avatar-fallback" aria-hidden="true">🐟</div>`
  const miniAvatar = avatarSrc
    ? `<img class="chrome-avatar" src="${avatarSrc}" width="22" height="22" alt=""/>`
    : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>大肥鱼</title>
<style>
  :root {
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
    --ink: #172b46;
    --ink-secondary: #516a87;
    --ink-tertiary: #7b93ae;
    --accent: #2c6db2;
    --accent-strong: #235a96;
    --accent-soft: rgba(44, 109, 178, 0.10);
    --surface: rgba(255, 255, 255, 0.92);
    --surface-solid: #ffffff;
    --ring: rgba(23, 43, 70, 0.075);
    --ring-hover: rgba(44, 109, 178, 0.22);
    --shadow-card: 0 0 0 1px var(--ring), 0 1px 2px rgba(23, 43, 70, 0.04), 0 10px 26px -10px rgba(34, 72, 118, 0.09);
    --shadow-card-hover: 0 0 0 1px var(--ring-hover), 0 4px 10px rgba(23, 43, 70, 0.05), 0 18px 36px -12px rgba(34, 72, 118, 0.14);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", Inter, system-ui, sans-serif;
    font-optical-sizing: auto;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    font-variant-numeric: tabular-nums;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { margin: 0; min-height: 100%; }
  body {
    min-height: 100vh;
    background:
      radial-gradient(64% 46% at 86% 0%, rgba(186, 224, 255, 0.42) 0%, rgba(224, 241, 255, 0.16) 44%, transparent 76%),
      radial-gradient(48% 36% at 12% 10%, rgba(212, 236, 255, 0.34) 0%, transparent 72%),
      linear-gradient(180deg, #fbfdff 0%, #f3f7fc 100%);
  }

  /* Floating translucent macOS chrome */
  .topbar {
    position: sticky;
    top: 0;
    z-index: 40;
    height: 50px;
    padding: 0 22px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    background: rgba(251, 253, 255, 0.78);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    box-shadow: inset 0 -1px 0 rgba(23, 43, 70, 0.065);
  }
  .topbar-brand {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-size: 13.5px;
    font-weight: 640;
    letter-spacing: -0.01em;
    color: var(--ink);
  }
  .chrome-avatar {
    border-radius: 7px;
    object-fit: cover;
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.08);
    display: block;
  }
  .live-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 999px;
    background: rgba(34, 150, 96, 0.09);
    color: #1f744c;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .live-pill.is-readonly {
    background: rgba(196, 136, 32, 0.12);
    color: #8a5a10;
  }
  .live-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #2bb673;
    box-shadow: 0 0 0 3px rgba(43, 182, 115, 0.18);
  }
  .live-pill.is-readonly .live-dot {
    background: #c7881f;
    box-shadow: 0 0 0 3px rgba(199, 136, 31, 0.18);
  }
  .topbar-cta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border-radius: 9px;
    background: var(--accent);
    color: #ffffff;
    font-size: 12.5px;
    font-weight: 600;
    text-decoration: none;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.2);
    transition: transform 160ms var(--ease-out), background-color 150ms ease, box-shadow 180ms ease;
  }
  .topbar-cta:active { transform: scale(0.97); }
  .topbar-cta:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .topbar-cta svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  main {
    width: min(980px, calc(100% - 44px));
    margin: 20px auto 34px;
    display: grid;
    gap: 20px;
  }

  /* Choreography: Lead (Hero) -> Support (Places) -> Support (Links), non-uniform shrinking gaps */
  @keyframes riseIn {
    from {
      opacity: 0;
      transform: translateY(var(--rise, 8px));
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .hero {
    --rise: 8px;
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(260px, 0.95fr);
    gap: 20px;
    align-items: center;
    padding: 20px 24px;
    border-radius: 20px;
    background: var(--surface);
    box-shadow: var(--shadow-card), inset 0 1px 0 rgba(255, 255, 255, 0.85);
    animation: riseIn 220ms var(--ease-out) 0ms both;
  }
  .hero-main {
    display: flex;
    align-items: center;
    gap: 18px;
    min-width: 0;
  }
  .hero-avatar {
    flex: none;
    width: 68px;
    height: 68px;
    border-radius: 20px;
    object-fit: cover;
    background: linear-gradient(150deg, #ebf6ff, #d5eaff);
    box-shadow: 0 0 0 1px rgba(44, 109, 178, 0.14), 0 10px 24px -8px rgba(44, 109, 178, 0.28);
  }
  .hero-avatar-fallback {
    display: grid;
    place-items: center;
    font-size: 30px;
  }
  .hero-copy { min-width: 0; }
  .hero-eyebrow {
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.08em;
    color: var(--ink-tertiary);
    text-transform: uppercase;
    margin-bottom: 4px;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.025em;
    color: var(--ink);
  }
  .lead {
    margin: 6px 0 0;
    color: var(--ink-secondary);
    font-size: 14px;
    line-height: 1.5;
  }

  /* Honest full-access disclosure */
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 11px;
    padding: 13px 15px;
    border-radius: 15px;
    background: rgba(246, 240, 228, 0.72);
    box-shadow: inset 0 0 0 1px rgba(173, 123, 38, 0.18);
    color: #5c4318;
    font-size: 12.5px;
    line-height: 1.58;
  }
  .notice-icon {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 9px;
    display: grid;
    place-items: center;
    background: rgba(196, 136, 32, 0.14);
    color: #9a6412;
  }
  .notice-icon svg {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .notice-body strong {
    display: block;
    font-size: 12px;
    font-weight: 700;
    color: #4b3510;
    margin-bottom: 2px;
    letter-spacing: 0.01em;
  }

  .group-places {
    --rise: 6px;
    animation: riseIn 200ms var(--ease-out) 35ms both;
  }
  .group-links {
    --rise: 4px;
    animation: riseIn 200ms var(--ease-out) 65ms both;
  }
  .section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: 0 2px 10px;
  }
  h2 {
    margin: 0;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.05em;
    color: var(--ink-tertiary);
    text-transform: uppercase;
  }
  .section-hint {
    font-size: 12px;
    color: var(--ink-tertiary);
  }

  nav { display: grid; gap: 11px; }
  .places { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .links { grid-template-columns: repeat(3, minmax(0, 1fr)); }

  .home-card {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 13px;
    min-height: 112px;
    padding: 15px 17px 15px;
    border-radius: 17px;
    background: var(--surface-solid);
    color: var(--ink);
    text-decoration: none;
    box-shadow: var(--shadow-card);
    transition: transform 160ms var(--ease-out), box-shadow 180ms ease, background-color 150ms ease;
  }
  .home-card[data-view="chat"] {
    background: linear-gradient(155deg, #ffffff 0%, #f5faff 100%);
    box-shadow: 0 0 0 1px rgba(44, 109, 178, 0.14), 0 1px 2px rgba(23, 43, 70, 0.04), 0 12px 28px -10px rgba(44, 109, 178, 0.14);
  }
  .home-card:active {
    transform: scale(0.982);
  }
  .home-card:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }

  .card-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .home-icon {
    width: 38px;
    height: 38px;
    border-radius: 11px;
    display: grid;
    place-items: center;
    flex: none;
  }
  .home-icon svg {
    width: 19px;
    height: 19px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .icon-chat { background: #e8f3ff; color: #2669b0; }
  .icon-wallet { background: #fef4e4; color: #b7741d; }
  .icon-settings { background: #eef1fb; color: #4a62a8; }
  .icon-sense { background: #f2edfe; color: #7152b8; }
  .icon-diary { background: #e8f8f0; color: #248259; }
  .icon-social { background: #eaf4fa; color: #25769c; }
  .icon-schedule { background: #eef6ff; color: #2b68b3; }
  .icon-skills { background: #fef2ee; color: #c45735; }
  .icon-abs { background: #eaf6f4; color: #1b7a72; }
  .icon-preferences { background: #f1f3f8; color: #4f637f; }
  .icon-models { background: #ebf2ff; color: #2d5fb3; }
  .icon-mcp { background: #edf7f5; color: #1f7d6e; }

  .card-badge {
    margin-left: auto;
    min-height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--ink-tertiary);
    background: transparent;
    opacity: 0;
    transition: opacity 200ms var(--ease-out), background-color 150ms ease, color 150ms ease;
  }
  .card-badge.is-ready {
    opacity: 1;
    background: rgba(23, 43, 70, 0.055);
    color: var(--ink-secondary);
  }
  .card-badge.is-connected {
    opacity: 1;
    background: rgba(34, 150, 96, 0.11);
    color: #1f744c;
  }

  .card-arrow {
    margin-left: auto;
    width: 15px;
    height: 15px;
    fill: none;
    stroke: var(--ink-tertiary);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.55;
    transition: transform 180ms var(--ease-out), opacity 150ms ease, stroke 150ms ease;
  }
  .card-badge + .card-arrow { margin-left: 0; }

  .card-copy {
    display: grid;
    gap: 4px;
  }
  .home-title {
    font-size: 16px;
    font-weight: 650;
    letter-spacing: -0.015em;
    line-height: 1.25;
    color: var(--ink);
  }
  small {
    color: var(--ink-secondary);
    font-size: 12.5px;
    line-height: 1.5;
  }

  @media (hover: hover) and (pointer: fine) {
    .topbar-cta:hover {
      background: var(--accent-strong);
      box-shadow: 0 2px 6px rgba(35, 90, 150, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.22);
    }
    .home-card:hover {
      transform: translateY(-2px);
      box-shadow: var(--shadow-card-hover);
    }
    .home-card:hover .card-arrow {
      transform: translateX(2px);
      opacity: 1;
      stroke: var(--accent);
    }
    .home-card:active {
      transform: scale(0.982);
    }
  }

  @media (max-width: 860px) {
    .hero { grid-template-columns: 1fr; padding: 20px; }
    .places { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 560px) {
    main { width: calc(100% - 28px); margin-top: 18px; }
    .places, .links { grid-template-columns: 1fr; }
    .topbar { padding: 0 14px; }
    .live-pill { display: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    .hero, .group-places, .group-links {
      animation: reducedFade 160ms ease both;
    }
    @keyframes reducedFade {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    .home-card, .home-card:hover, .home-card:active, .topbar-cta:active, .card-arrow {
      transform: none !important;
      transition: opacity 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
    }
  }
  @media (prefers-reduced-transparency: reduce) {
    .topbar {
      background: #fbfdff;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      box-shadow: inset 0 -1px 0 rgba(23, 43, 70, 0.14);
    }
    .hero { background: #ffffff; }
  }
  @media (prefers-contrast: more) {
    :root {
      --ring: rgba(23, 43, 70, 0.28);
      --ring-hover: #1d5796;
      --ink-secondary: #2c435e;
      --ink-tertiary: #425a75;
    }
  }
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-brand">
    ${miniAvatar}
    <span>大肥鱼</span>
    <span class="live-pill${hostMode?.readOnly ? ' is-readonly' : ''}" title="${escapeHtml(hostMode?.reason || '')}"><span class="live-dot" aria-hidden="true"></span>${escapeHtml(hostMode?.label || '桌面端')}</span>
  </div>
  <a class="topbar-cta" href="/page?view=chat">
    <span>悄悄话</span>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9m-3.5-3.5L12.5 8 9 11.5"/></svg>
  </a>
</header>
<main>
  <section class="hero" aria-label="欢迎与权限说明">
    <div class="hero-main">
      ${avatarImg}
      <div class="hero-copy">
        <div class="hero-eyebrow">ChonkyFish Desktop</div>
        <h1>大肥鱼</h1>
        <p class="lead">先选要去的地方，或直接和鱼鱼说句悄悄话。</p>
      </div>
    </div>
    <div class="notice" role="note">
      <span class="notice-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 5 6v6c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z"/><path d="M12 8.5v4M12 15.5h.01"/></svg></span>
      <div class="notice-body">
        <strong>本机权限说明</strong>
        <span>${safeNotice}</span>
      </div>
    </div>
  </section>

  <section class="group-places">
    <div class="section-head">
      <h2>页面</h2>
      <span class="section-hint">日常陪伴与记忆</span>
    </div>
    <nav class="places" aria-label="页面入口">${places}</nav>
  </section>

  <section class="group-links">
    <div class="section-head">
      <h2>实验与接入</h2>
      <span class="section-hint">ABS 行为引擎、模型与外部工具</span>
    </div>
    <nav class="links" aria-label="实验与接入入口">${links}</nav>
  </section>
</main>
<script>
(function () {
  function setBadge(key, count, emptyText) {
    var node = document.querySelector('[data-count-for="' + key + '"]')
    if (!node) return
    if (count > 0) {
      node.textContent = '已接入 ' + count + ' 个'
      node.className = 'card-badge is-connected'
    } else {
      node.textContent = emptyText
      node.className = 'card-badge is-ready'
    }
  }
  fetch('/chonkyfish/abs').then(function (r) { return r.json() }).then(function (b) {
    var node = document.querySelector('[data-count-for="abs"]')
    var mode = b && b.state && b.state.mode
    if (!node || !mode) return
    var labels = { active: '投递模式', shadow: '观察模式', off: '已关闭' }
    node.textContent = labels[mode] || mode
    node.className = 'card-badge ' + (mode === 'active' ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  fetch('/chonkyfish/models').then(function (r) { return r.json() }).then(function (b) {
    setBadge('models', Array.isArray(b.providers) ? b.providers.length : 0, '待配置')
  }).catch(function () {})
  fetch('/chonkyfish/mcp').then(function (r) { return r.json() }).then(function (b) {
    var servers = Array.isArray(b.servers) ? b.servers.length : 0
    var signed = b.google && Array.isArray(b.google.signedIn) ? b.google.signedIn.length : 0
    setBadge('mcp', Math.max(servers, signed), '待配置')
  }).catch(function () {})
  fetch('/chonkyfish/schedule').then(function (r) { return r.json() }).then(function (b) {
    var items = Array.isArray(b.items) ? b.items : []
    var enabled = items.filter(function (item) { return item && item.enabled }).length
    var node = document.querySelector('[data-count-for="schedule"]')
    if (!node) return
    node.textContent = enabled > 0 ? ('开启 ' + enabled + ' 条') : (items.length ? ('共 ' + items.length + ' 条') : '暂无安排')
    node.className = 'card-badge ' + (enabled > 0 ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  fetch('/chonkyfish/skills?action=list&limit=1').then(function (r) { return r.json() }).then(function (b) {
    var total = b && b.data && typeof b.data.total === 'number' ? b.data.total : (Array.isArray(b?.data?.items) ? b.data.items.length : 0)
    var node = document.querySelector('[data-count-for="skills"]')
    if (!node) return
    node.textContent = total > 0 ? (total + ' 项技能') : '尚无技能'
    node.className = 'card-badge ' + (total > 0 ? 'is-connected' : 'is-ready')
  }).catch(function () {})
})()
</script>
</body>
</html>`
}

function pageHtml(view, stateBridge, notice) {
  const html = readFileSync(join(root, 'app/dsh/ui/original.html'), 'utf8')
  const resources = clientResources()
  const safeNotice = escapeHtml(notice)
  const navItems = renderNavItems(view)
  const desktopPolishStyle = `
<style id="desktop-shell-style">
  :root {
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  }
  body {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    overflow: hidden;
    background: #fbfdff;
    -webkit-font-smoothing: antialiased;
  }
  body > .app {
    flex: 1;
    height: auto !important;
    min-height: 0 !important;
  }
  body.cf-section-view > .app,
  body.cf-section-view > .modal-backdrop {
    display: none !important;
  }
  @keyframes riseIn {
    from { opacity: 0; transform: translateY(7px); }
    to { opacity: 1; transform: translateY(0); }
  }
  body.cf-section-view .cf-page {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 28px 32px 56px;
    background:
      radial-gradient(60% 42% at 88% 0%, rgba(186, 224, 255, 0.34) 0%, rgba(224, 241, 255, 0.14) 44%, transparent 74%),
      linear-gradient(180deg, #fbfdff 0%, #f3f7fc 100%);
  }
  body.cf-section-view .cf-page-inner {
    width: min(820px, 100%);
    margin: 0 auto;
    animation: riseIn 240ms var(--ease-out) both;
  }
  body.cf-section-view .cf-page-head {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 0 0 20px;
  }
  body.cf-section-view .cf-page-icon {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 13px;
    display: grid;
    place-items: center;
    background: linear-gradient(150deg, #ebf5ff, #d6e9ff);
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.12), 0 6px 16px -6px rgba(44, 109, 178, 0.22);
    font-size: 20px;
  }
  body.cf-section-view .cf-page-title {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
    color: #172b46;
  }
  body.cf-section-view .cf-page-sub {
    margin: 4px 0 0;
    font-size: 13px;
    line-height: 1.55;
    color: #516a87;
  }
  body.cf-section-view .cf-page-body {
    background: #ffffff;
    border-radius: 20px;
    padding: 24px 26px 28px;
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.075), 0 1px 2px rgba(23, 43, 70, 0.04), 0 12px 30px -12px rgba(34, 72, 118, 0.10);
  }
  body.cf-section-view .cf-field input,
  body.cf-section-view .cf-field textarea,
  body.cf-section-view .cf-inline input,
  body.cf-section-view .cf-social-form select {
    border: 1px solid rgba(23, 43, 70, 0.14);
    border-radius: 10px;
    background: #ffffff;
    transition: border-color 150ms ease, box-shadow 150ms ease;
  }
  body.cf-section-view .cf-field input:focus,
  body.cf-section-view .cf-field textarea:focus,
  body.cf-section-view .cf-inline input:focus,
  body.cf-section-view .cf-social-form select:focus {
    border-color: #2c6db2;
    box-shadow: 0 0 0 3px rgba(44, 109, 178, 0.20);
  }
  body.cf-section-view .cf-social-card {
    border: 0;
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.08), 0 1px 2px rgba(23, 43, 70, 0.04);
    transition: transform 160ms var(--ease-out), box-shadow 180ms ease, background-color 150ms ease;
  }
  body.cf-section-view .cf-social-card:active { transform: scale(0.985); }
  @media (hover: hover) and (pointer: fine) {
    body.cf-section-view .cf-social-card:hover {
      transform: translateY(-2px);
      background: #f8fbff;
      box-shadow: 0 0 0 1px rgba(44, 109, 178, 0.22), 0 12px 26px -10px rgba(34, 72, 118, 0.12);
    }
  }
  @media (max-width: 640px) {
    body.cf-section-view .cf-page { padding: 18px 14px 36px; }
    body.cf-section-view .cf-page-body { padding: 18px 16px 22px; border-radius: 16px; }
  }
  #desktop-access-notice {
    position: relative;
    z-index: 90;
    flex: none;
    height: 46px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: rgba(251, 253, 255, 0.82);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    box-shadow: inset 0 -1px 0 rgba(23, 43, 70, 0.07);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif;
    font-size: 12.5px;
    color: #172b46;
  }
  .desktop-back {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px 0 7px;
    border-radius: 9px;
    color: #24456b;
    font-weight: 600;
    text-decoration: none;
    background: rgba(23, 43, 70, 0.045);
    transition: transform 160ms var(--ease-out), background-color 150ms ease, color 150ms ease;
  }
  .desktop-back svg {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .desktop-back:active { transform: scale(0.97); }
  .desktop-back:focus-visible { outline: 2px solid #2c6db2; outline-offset: 2px; }

  .desktop-nav {
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 3px;
    border-radius: 11px;
    background: rgba(23, 43, 70, 0.045);
    overflow-x: auto;
    scrollbar-width: none;
    max-width: 100%;
  }
  .desktop-nav::-webkit-scrollbar { display: none; }
  .desktop-nav-pill {
    flex: none;
    padding: 4px 10px;
    border-radius: 8px;
    color: #516a87;
    text-decoration: none;
    font-size: 12px;
    font-weight: 560;
    white-space: nowrap;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease, box-shadow 150ms ease;
  }
  .desktop-nav-pill.is-active {
    background: #ffffff;
    color: #172b46;
    font-weight: 640;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .desktop-nav-pill:active { transform: scale(0.97); }
  .desktop-nav-pill:focus-visible { outline: 2px solid #2c6db2; outline-offset: 1px; }

  .desktop-right {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .desktop-model-select {
    height: 28px;
    max-width: 210px;
    padding: 0 8px;
    border-radius: 8px;
    border: 1px solid rgba(23, 43, 70, 0.12);
    background: rgba(255, 255, 255, 0.88);
    color: #172b46;
    font: inherit;
    font-size: 11.5px;
    font-weight: 580;
    cursor: pointer;
    transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
  }
  .desktop-model-select:focus {
    outline: none;
    border-color: #2c6db2;
    box-shadow: 0 0 0 2px rgba(44, 109, 178, 0.20);
  }
  .desktop-notice-wrap {
    position: relative;
    flex: none;
  }
  .desktop-notice-wrap > summary {
    list-style: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border-radius: 999px;
    background: rgba(196, 136, 32, 0.12);
    color: #82530d;
    font-size: 11.5px;
    font-weight: 640;
    user-select: none;
    transition: transform 160ms var(--ease-out), background-color 150ms ease;
  }
  .desktop-notice-wrap > summary::-webkit-details-marker { display: none; }
  .desktop-notice-wrap > summary:active { transform: scale(0.97); }
  .desktop-notice-wrap > summary:focus-visible { outline: 2px solid #9a6412; outline-offset: 2px; }
  .desktop-notice-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #c7881f;
  }
  .desktop-notice-pop {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: min(340px, 82vw);
    padding: 13px 15px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.08), 0 16px 36px -8px rgba(23, 43, 70, 0.18);
    color: #4b3510;
    font-size: 12.5px;
    line-height: 1.6;
    transform-origin: top right;
    animation: popIn 180ms var(--ease-out) both;
  }
  @keyframes popIn {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
  }

  /* Emil Kowalski tactile polish for embedded desktop views */
  .top-action, .new-chat, .chip, .send-button, .voice-button, .feed-button, .float-wallet,
  .cf-btns button, .cf-item button, .cf-refresh, .cf-ghost, .primary, .cf-diary-date, .cf-social-row button, .reply-audio-button {
    transition: transform 160ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, box-shadow 180ms ease;
  }
  .top-action:active, .new-chat:active, .chip:active, .send-button:active, .voice-button:active,
  .feed-button:active, .float-wallet:active, .cf-btns button:active, .cf-item button:active,
  .cf-refresh:active, .cf-ghost:active, .primary:active, .cf-diary-date:active, .cf-social-row button:active, .reply-audio-button:active {
    transform: scale(0.97);
  }
  .toast {
    transition: opacity 400ms ease, transform 400ms ease;
  }
  .modal {
    transform-origin: center;
    animation: modalIn 220ms var(--ease-out) both;
  }
  @keyframes modalIn {
    from { opacity: 0; transform: scale(0.96); }
    to { opacity: 1; transform: scale(1); }
  }
  @media (hover: hover) and (pointer: fine) {
    .desktop-back:hover { background: rgba(23, 43, 70, 0.085); color: #172b46; }
    .desktop-nav-pill:not(.is-active):hover { color: #172b46; background: rgba(255, 255, 255, 0.55); }
    .desktop-notice-wrap > summary:hover { background: rgba(196, 136, 32, 0.19); }
  }
  @media (prefers-reduced-motion: reduce) {
    .desktop-notice-pop, .modal, body.cf-section-view .cf-page-inner { animation: none; }
    .desktop-back:active, .desktop-nav-pill:active, .desktop-notice-wrap > summary:active,
    .top-action:active, .new-chat:active, .chip:active, .send-button:active, .voice-button:active,
    .feed-button:active, .float-wallet:active, body.cf-section-view .cf-social-card:active { transform: none !important; }
  }
  @media (prefers-reduced-transparency: reduce) {
    #desktop-access-notice, .desktop-notice-pop {
      background: #fbfdff;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
  }
</style>`
  const boot = `
<script>window.__CHONKYFISH_STATE__ = ${JSON.stringify(stateBridge)}</script>
<script src="${DESKTOP.routes.voiceBundle || '/desktop/voice-bundle.js'}"></script>
<script>var RESOURCES = ${JSON.stringify(resources)}; var ChonkyFishVoiceBundle = window.ChonkyFishVoiceBundle || {}</script>
<script src="/runtime.js"></script>
<script>
function createDesktopChat() {
  var ROUTES_DESKTOP = ${JSON.stringify(DESKTOP.routes)}
  var STATE_BRIDGE = window.__CHONKYFISH_STATE__ || {}
  var messages = []
  var running = false
  var status = { phase: 'connecting', error: null }
  var listeners = new Set()
  var source = null
  var ready = null
  function emit() { listeners.forEach(function (fn) { try { fn() } catch (error) {} }) }
  function apply(snapshot) {
    if (!snapshot || !snapshot.ok) return
    messages = Array.isArray(snapshot.messages) ? snapshot.messages : []
    running = Boolean(snapshot.running)
    status = snapshot.status && snapshot.status.phase ? { phase: snapshot.status.phase, error: snapshot.status.error || null } : { phase: 'ready', error: null }
    emit()
  }
  function connect() {
    if (source || typeof EventSource === 'undefined') return
    source = new EventSource(ROUTES_DESKTOP.chatStream)
    source.onmessage = function (event) { try { apply(JSON.parse(event.data)) } catch (error) {} }
  }
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (response) { return response.json() })
  }
  return {
    ensure: function () {
      if (!ready) {
        ready = fetch(ROUTES_DESKTOP.chat).then(function (r) { return r.json() }).then(function (snapshot) {
          apply(snapshot)
          connect()
        }).catch(function (error) {
          status = { phase: 'error', error: { message: '桌面宿主没有响应' } }
          ready = null
          emit()
        })
      }
      return ready
    },
    send: function (text) {
      running = true
      emit()
      return post(ROUTES_DESKTOP.chatSend, { text: text }).then(function (body) {
        if (!body || !body.ok) throw new Error((body && body.error) || '发送失败')
      })
    },
    getMessages: function () { return messages.slice() },
    isRunning: function () { return running },
    getStatus: function () { return status },
    onChange: function (fn) { listeners.add(fn); return function () { listeners.delete(fn) } },
    reset: function () { return post(ROUTES_DESKTOP.chatReset).then(apply) },
    onVoiceController: function (fn) {
      if (typeof fn === 'function') { try { fn(null) } catch (error) {} }
      return function () {}
    },
    getSessionId: function () { return 'desktop' },
    reportActiveSession: function (sessionId, panelFocused) {
      if (STATE_BRIDGE && STATE_BRIDGE.hostMode && STATE_BRIDGE.hostMode.readOnly) return Promise.resolve()
      var endpoint = (STATE_BRIDGE && STATE_BRIDGE.sessionEndpoint) || ${JSON.stringify(ROUTES.session)}
      var payload = { sessionId: sessionId || 'desktop' }
      if (panelFocused === true || panelFocused === false) payload.panelFocused = panelFocused
      return fetch(endpoint, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(function () {})
    }
  }
}
var desktopChat = ${view === 'chat' ? 'createDesktopChat()' : 'null'}
if (desktopChat && !(${JSON.stringify(Boolean(stateBridge?.hostMode?.readOnly))})) {
  var syncPanelFocus = function (focused) {
    desktopChat.reportActiveSession(desktopChat.getSessionId(), Boolean(focused))
  }
  syncPanelFocus(!document.hidden)
  document.addEventListener('visibilitychange', function () { syncPanelFocus(!document.hidden) })
  window.addEventListener('focus', function () { syncPanelFocus(true) })
  window.addEventListener('pagehide', function () { syncPanelFocus(false) })
} else if (!(${JSON.stringify(Boolean(stateBridge?.hostMode?.readOnly))})) {
  fetch(${JSON.stringify(ROUTES.session)}, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'desktop', panelFocused: false }),
    keepalive: true,
  }).catch(function () {})
}
mountChonkyFishPage(document.body, desktopChat, { view: '${view}' })
</script>
<script>
;(function () {
  var pop = document.querySelector('.desktop-notice-wrap')
  if (pop) {
    document.addEventListener('click', function (event) {
      if (pop.open && !pop.contains(event.target)) pop.open = false
    })
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && pop.open) pop.open = false
    })
  }
  var sel = document.getElementById('desktop-model-select')
  if (sel) {
    function loadChatModels() {
      fetch('/chonkyfish/models').then(function (r) { return r.json() }).then(function (b) {
        var list = Array.isArray(b.providers) ? b.providers : []
        if (!list.length) {
          sel.innerHTML = '<option value="">未配置模型</option><option value="__manage__">前往配置模型…</option>'
          return
        }
        sel.innerHTML = list.map(function (p) {
          var label = (p.name || p.id) + ' · ' + (p.model || '')
          return '<option value="' + String(p.id).replace(/"/g, '&quot;') + '">' + label.replace(/</g, '&lt;') + '</option>'
        }).join('') + '<option value="__manage__">管理模型厂商…</option>'
        sel.value = b.activeId || list[0].id
      }).catch(function () {})
    }
    sel.addEventListener('change', function () {
      if (sel.value === '__manage__') { window.location.href = '/chonkyfish/models/page'; return }
      if (!sel.value) return
      fetch('/chonkyfish/models', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ activeId: sel.value }),
      }).then(loadChatModels).catch(function () {})
    })
    loadChatModels()
  }
})()
</script>`
  const modelControl = view === 'chat' ? '<select id="desktop-model-select" class="desktop-model-select" aria-label="选择当前对话模型"><option value="">加载模型…</option></select>' : ''
  const noticeBar = `<header id="desktop-access-notice"><a class="desktop-back" href="/page"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>主页</span></a><nav class="desktop-nav" aria-label="快捷切换">${navItems}</nav><div class="desktop-right">${modelControl}<details class="desktop-notice-wrap"><summary title="${safeNotice}"><span class="desktop-notice-dot" aria-hidden="true"></span><span>全权限</span></summary><div class="desktop-notice-pop" role="note">${safeNotice}</div></details></div></header>`
  const confirmMarkup = `<div class="dfy-confirm" id="dfy-confirm" hidden><div class="dfy-confirm-card" role="dialog" aria-modal="true" aria-labelledby="dfy-confirm-text"><p id="dfy-confirm-text"></p><div class="dfy-confirm-actions"><button type="button" class="ghost-btn" id="dfy-confirm-cancel">取消</button><button type="button" class="primary" id="dfy-confirm-ok">确定</button></div></div></div>`
  return html.replace('</head>', desktopPolishStyle + '</head>').replace('<body>', '<body>' + noticeBar).replace('</body>', confirmMarkup + boot + '</body>')
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

export async function startPageServer({ homeRoot, sendTurn, port = 0, dshRunning, logger } = {}) {
  const desktopLogger = logger || { warn: (...args) => { try { process.stderr.write(args.map(item => (item instanceof Error ? item.stack || item.message : typeof item === 'string' ? item : JSON.stringify(item))).join(' ') + '\n') } catch { /* best effort */ } } }
  const hostMode = detectSharedHostMode({ homeRoot, dshRunning })
  const resources = createResources({ env: {}, homeRoot: hostMode.homeRoot })
  if (!hostMode.readOnly) {
    await resources.ensureLayout()
  }
  const diary = createDiaryModule({ resources })
  let db = null
  if (hostMode.readOnly) {
    if (existsSync(resources.paths.events)) {
      try { db = openEventDatabase(resources.paths.events, { readOnly: true }) } catch { db = null }
    }
  } else {
    mkdirSync(dirname(resources.paths.events), { recursive: true })
    db = openEventDatabase(resources.paths.events)
  }
  const events = db ? {
    listEvents: query => listEvents(db, query),
    stats: () => ({ events: countEvents(db) }),
    summarizeEvents: window => summarizeEvents(db, window),
    listEventsInWindow: query => listEventsInWindow(db, query),
    countEventsInWindow: query => countEventsInWindow(db, query),
    maxEventSeqInWindow: window => maxEventSeqInWindow(db, window),
  } : {
    listEvents: () => [],
    stats: () => ({ events: 0 }),
    summarizeEvents: () => ({ total: 0, byType: {} }),
    listEventsInWindow: () => [],
    countEventsInWindow: () => 0,
    maxEventSeqInWindow: () => 0,
  }
  let peers = null
  let social = null
  let socialHandler
  let socialFailed = false
  if (hostMode.readOnly) {
    socialHandler = createReadOnlySocialHandler({ paths: resources.paths })
  } else {
    try {
      peers = await createPeerBindings({ file: resources.paths.socialPeerBindings, syncDirectory: platform.syncDirectory })
      social = await createSocialService({
        paths: resources.paths,
        limits: resources.spec.SOCIAL.limits,
        peers,
        syncDirectory: platform.syncDirectory,
      })
    } catch {
      socialFailed = true
    }
  }
  const published = resources.clientState()
  const stateBridge = {
    endpoint: ROUTES.state,
    eventsEndpoint: ROUTES.events,
    sessionEndpoint: ROUTES.session,
    proactiveEndpoint: ROUTES.proactive,
    routes: ROUTES,
    preset: published.preset,
    paths: published.paths,
    home: published.home,
    hostMode,
  }
  let memoryEnabled = true
  try { memoryEnabled = resources.getConfig().memory.enabled !== false } catch { memoryEnabled = true }
  // 桌面自己的数据（会话日志、活跃会话）不落在 DSH home。
  const desktopDir = hostMode.sharedWithDsh
    ? join(homedir(), ...DESKTOP.sharedDataDir)
    : join(hostMode.homeRoot, DESKTOP.dataDir)
  const sessionDir = join(desktopDir, 'pi-sessions')
  const personaContext = {
    statePath: resources.paths.state,
    profileDirectory: resources.paths.personalProfile,
    memoryRoot: resources.paths.memory,
    memoryEnabled,
  }
  const desktopPaths = { ...resources.paths, proactive: join(desktopDir, DESKTOP.files.proactive) }
  const desktopResources = new Proxy(resources, {
    get(target, key) {
      if (key === 'paths') return desktopPaths
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const piFallback = sendTurn ? null : createPiHost({ sessionDir, personaContext })
  const chat = createFishRuntime({
    sessionFile: join(desktopDir, DESKTOP.files.session),
    getProvider: () => getActiveProvider(resources.paths.models),
    systemPrompt: () => personaPrompt(personaContext),
    sendTurn,
    fallbackSend: piFallback ? async text => {
      try {
        return await piFallback.send(text)
      } catch (error) {
        const msg = String(error?.message || '')
        if (error?.code === 'ENOENT' || /ENOENT|not found/i.test(msg)) {
          throw new Error('尚未配置模型且本机未安装 Pi：请先在「模型厂商」配置 API Key 与模型。')
        }
        throw error
      }
    } : undefined,
    notice: FULL_ACCESS_NOTICE,
    readOnly: hostMode.readOnly,
    logger: desktopLogger,
  })
  registerChatRoutes(chat)

  let absService = null
  let absHost = null
  let absHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_UNAVAILABLE' })
  let absActivitiesHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_UNAVAILABLE' })
  try {
    const sqlite = await import('node:sqlite')
    if (hostMode.readOnly) {
      const readOnlyAbs = createReadOnlyAbsHandlers({
        resources,
        DatabaseSync: sqlite.DatabaseSync,
        maxBodyBytes: resources.limits.jsonBodyBytes,
      })
      absHandler = readOnlyAbs.absHandler
      absActivitiesHandler = readOnlyAbs.absActivitiesHandler
    } else {
      const absStore = await createAbsStore({ directory: resources.paths.abs, syncDirectory: platform.syncDirectory })
      const absActivityStore = createAbsActivityRepository({ dbPath: resources.paths.absActivityDatabase, DatabaseSync: sqlite.DatabaseSync })
      absHost = createDesktopAbsHost({ chat, resources })
      chat.on('owner/message', () => absHost?.recordOwnerMessage())
      absService = await createAbsService({
        store: absStore,
        activityStore: absActivityStore,
        host: absHost,
        getConfig: () => resources.getConfig().abs,
      })
      absHandler = createAbsHttpHandler({ service: absService, resources, maxBodyBytes: resources.limits.jsonBodyBytes })
      absActivitiesHandler = createAbsActivitiesHttpHandler({ service: absService, maxBodyBytes: resources.limits.jsonBodyBytes })
      absService.start()
    }
  } catch (error) {
    const reason = String(error?.message ?? error)
    absHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_STARTUP_FAILED', reason })
    absActivitiesHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_STARTUP_FAILED', reason })
  }

  const connections = createConnectionHandler({
    modelsFile: resources.paths.models,
    mcpFile: resources.paths.mcp,
    back: '/page',
  })
  const modules = await installDesktopModules(chat, {
    resources,
    desktopResources,
    hostMode,
    desktopDir,
    personaContext,
    social,
    peers,
    events,
    eventDb: db,
    absHost,
    absService,
    pluginVersion: PLUGIN_VERSION,
    logger: desktopLogger,
  })
  if (!hostMode.readOnly) {
    socialHandler = socialFailed || !social
      ? (_request, response) => sendJson(response, 503, { ok: false, error: 'social-unavailable' })
      : createSocialHttpHandler({
          service: social,
          bridge: modules['social-tools']?.bridge,
          pump: modules['social-tools']?.pump,
          maxBodyBytes: resources.limits.jsonBodyBytes,
        })
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    try {
      const moduleRoute = chat.routes.match(url.pathname)
      if (moduleRoute) {
        await moduleRoute(request, response)
        return
      }
      if (url.pathname === '/desktop/host-status' && (request.method === 'GET' || request.method === 'HEAD')) {
        sendJson(response, 200, { ok: true, hostMode })
        return
      }
      if (url.pathname.startsWith('/chonkyfish/models') || url.pathname.startsWith('/chonkyfish/mcp')) {
        await connections(request, response)
        return
      }
      if (url.pathname === ROUTES.abs) {
        await absHandler(request, response)
        return
      }
      if (url.pathname === ROUTES.absActivities) {
        await absActivitiesHandler(request, response)
        return
      }
      if (url.pathname === '/runtime.js' && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
        response.end(readFileSync(join(root, 'app/dsh/ui/runtime.js')))
        return
      }
      if (url.pathname === (DESKTOP.routes.voiceBundle || '/desktop/voice-bundle.js') && (request.method === 'GET' || request.method === 'HEAD')) {
        const bundle = buildVoiceBundle()
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
        response.end(request.method === 'HEAD' ? undefined : bundle)
        return
      }
      if (url.pathname === '/page' && request.method === 'GET') {
        const view = url.searchParams.get('view')
        if (!view) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          response.end(homeHtml(chat.notice, readAssets().avatar, hostMode))
          return
        }
        if (!VIEWS.includes(view)) {
          sendJson(response, 404, { ok: false, error: 'unknown view' })
          return
        }
        if (view === 'abs') {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          response.end(absPageHtml({ navItems: renderNavItems('abs'), notice: chat.notice, routes: ROUTES, actionViews: ABS_ACTION_VIEWS }))
          return
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end(pageHtml(view, stateBridge, chat.notice))
        return
      }
      if (url.pathname === ROUTES.diary && (request.method === 'GET' || request.method === 'HEAD')) {
        const result = await handleDiaryRequest({ service: diary.service, url: request.url })
        sendJson(response, result.status, result.body)
        return
      }
      if (url.pathname === ROUTES.events && (request.method === 'GET' || request.method === 'HEAD')) {
        const result = handleEventsRequest({ engine: events, url: request.url })
        sendJson(response, result.status, result.body)
        return
      }
      if (url.pathname === ROUTES.social) {
        await socialHandler(request, response)
        return
      }
      if (url.pathname === ROUTES.state && (request.method === 'GET' || request.method === 'HEAD')) {
        let body = {}
        try { body = JSON.parse(readFileSync(resources.paths.state, 'utf8')) } catch { body = {} }
        sendJson(response, 200, body)
        return
      }
      if (url.pathname === ROUTES.state && (request.method === 'PUT' || request.method === 'POST')) {
        if (hostMode.readOnly) {
          sendJson(response, 409, { ok: false, error: 'STATE_HOSTED_BY_DSH', reason: hostMode.reason })
          return
        }
        const payload = JSON.parse((await readBody(request, resources.limits.stateBodyBytes)).toString('utf8'))
        if (!payload || typeof payload.state !== 'object' || payload.state === null || Array.isArray(payload.state)) {
          response.writeHead(400)
          response.end('missing state object')
          return
        }
        payload.state.profileDirectory = normalizeProfileDirectory(payload.state.profileDirectory, resources.paths.personalProfile)
        mkdirSync(dirname(resources.paths.state), { recursive: true })
        writeFileSync(resources.paths.state, JSON.stringify(payload))
        response.writeHead(204)
        response.end()
        return
      }
      response.writeHead(404)
      response.end()
    } catch (error) {
      if (response.headersSent) return
      sendJson(response, error.status || 500, { ok: false, error: error.message || 'failed' })
    }
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, '127.0.0.1', resolveListen)
  })
  return {
    port: server.address().port,
    notice: chat.notice,
    hostMode,
    modules,
    runtime: chat,
    async close() {
      await new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections?.() })
      try { await chat.close() } catch { /* already closed */ }
      try { await absService?.close() } catch { /* already closed */ }
      try { db?.close() } catch { /* already closed */ }
      try { await social?.close() } catch { /* already closed */ }
      try { await peers?.close() } catch { /* already closed */ }
    },
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const server = await startPageServer()
  process.stdout.write(`PORT=${server.port}\n`)
}
