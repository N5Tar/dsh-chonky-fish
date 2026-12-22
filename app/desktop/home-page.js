/**
 * 桌面端主页（/page）：统一使用桌面窗口外壳与设计系统 Token。
 */
import { readFileSync } from 'node:fs'
import { workWindow } from './work/manifest.js'
import { DESKTOP, ROUTES } from '../../core/contracts/spec.js'
import { activeMenus, hostI18n, hostLocale, MENU_ICONS } from './nav.js'
import { desktopUiHeadTags, renderDesktopWindow } from './ui/shell.js'

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function pageChoices(menus, petSrc, shell, t) {
  const pet = menus.find(([id]) => ['chat', 'wallet', 'settings', 'sense', 'diary', 'social'].includes(id))
  const href = pet ? `${DESKTOP.routes.page}?view=${pet[0]}` : DESKTOP.routes.plugins
  const art = readFileSync(new URL('./ui/work/folder.svg', import.meta.url), 'utf8')
  const bubbles = '<span class="sparkles" aria-hidden="true"><i></i><i></i><i></i><i></i><b>✦</b><b>✦</b></span>'
  return `<section class="doors" aria-label="${escapeHtml(t('companion.home.choosePage'))}">
    <a class="door cf-card is-interactive" href="${href}">
      <span class="art">${bubbles}${petSrc ? `<img class="welcome" alt="" src="${escapeHtml(petSrc)}">` : ''}</span>
      <span class="door-copy"><strong>${escapeHtml(t('nav.companion'))}</strong>
        <small>${escapeHtml(pet ? t('companion.home.petDescActive') : t('companion.home.petDescDisabled'))}</small>
        <span class="cf-btn is-primary">${escapeHtml(pet ? t('companion.home.goPet') : t('companion.home.managePetPlugins'))}</span></span>
    </a>
    <button type="button" class="door cf-card is-interactive" id="open-work" disabled>
      <span class="art work">${bubbles}${art}</span>
      <span class="door-copy"><strong>${escapeHtml(t('nav.work'))}</strong>
        <small>${escapeHtml(t('companion.home.workDesc'))}</small>
        <span class="cf-btn is-primary" id="open-work-label">${escapeHtml(t('companion.home.openFromApp', { shell: shell?.name || 'macOS' }))}</span></span>
    </button>
  </section>`
}

export function homePageHtml({ notice, avatarSrc, petSrc, hostMode = null }) {
  const { t } = hostI18n(hostMode)
  const locale = hostLocale(hostMode)
  const work = hostMode?.catalog?.active.includes(workWindow.id)
  const chevron = '<svg class="card-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>'
  const menus = activeMenus(hostMode)
  const visible = new Set(menus.map(([view]) => view))
  const safeNotice = escapeHtml(notice)
  const avatarImg = avatarSrc
    ? `<img class="hero-avatar" src="${avatarSrc}" width="68" height="68" alt="${escapeHtml(t('companion.appName'))}"/>`
    : `<div class="hero-avatar hero-avatar-fallback" aria-hidden="true">🐟</div>`
  const badgeRoutes = Object.fromEntries(Object.entries({
    abs: ROUTES.abs,
    models: ROUTES.models,
    mcp: ROUTES.mcp,
    schedule: ROUTES.schedule,
    skills: ROUTES.skills,
  }).filter(([view]) => visible.has(view)))
  const card = ([view, title, detail, iconKey, href]) => {
    let badge = ''
    if (view === 'ui-kit') badge = `<span class="card-badge is-ready">${escapeHtml(t('companion.home.badgeUiKit'))}</span>`
    else if (view === 'plugins' && hostMode?.catalog) {
      const pending = hostMode.catalog.plugins.some(plugin => plugin.pendingRestart)
      badge = `<span class="card-badge is-ready">${escapeHtml(pending ? t('companion.home.badgePendingRestart') : t('companion.home.badgeLoadedCount', { count: hostMode.catalog.active.length }))}</span>`
    } else if (badgeRoutes[view]) {
      badge = `<span class="card-badge" data-count-for="${view}" aria-live="polite"></span>`
    }
    return `<a class="home-card" data-view="${view}" href="${href || `${DESKTOP.routes.page}?view=${view}`}">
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
  const places = menus.filter(item => !item[4]).map(card).join('')
  const links = menus.filter(item => item[4]).map(card).join('')

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(t('companion.appName'))}</title>
${desktopUiHeadTags()}
<style>
  main {
    width: min(1020px, 100%);
    margin: 0 auto;
    padding: 24px 28px 44px;
    display: grid;
    gap: 20px;
  }

  /* Choreography: Lead (Hero) -> Support (Places) -> Support (Links), non-uniform shrinking gaps */
  @keyframes riseIn {
    from { opacity: 0; transform: translateY(var(--rise, 8px)); }
    to { opacity: 1; transform: translateY(0); }
  }
  .hero {
    --rise: 8px;
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(260px, 0.95fr);
    gap: 20px;
    align-items: center;
    padding: 20px 24px;
    border-radius: var(--cf-radius-xl);
    background: var(--cf-surface);
    box-shadow: var(--cf-specular), var(--cf-shadow-card);
    animation: riseIn 220ms var(--cf-ease-out) 0ms both;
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
    box-shadow: 0 0 0 1px rgba(10, 102, 214, 0.14), 0 10px 24px -8px rgba(10, 102, 214, 0.24);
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
    color: var(--cf-ink-tertiary);
    text-transform: uppercase;
    margin-bottom: 4px;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.025em;
    color: var(--cf-ink);
  }
  .lead {
    margin: 6px 0 0;
    color: var(--cf-ink-secondary);
    font-size: 14px;
    line-height: 1.5;
  }

  .doors { display: grid; gap: 20px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .door.cf-card { display: flex; flex-direction: column; align-items: stretch; padding: 0; overflow: hidden;
    text-align: left; border: 0; color: inherit; border-radius: var(--cf-radius-xl); font: inherit; text-decoration: none; }
  .door:disabled, .door:disabled .cf-btn { cursor: default; transform: none; }
  .door:disabled .cf-btn { background: var(--cf-surface-subtle); color: var(--cf-ink-secondary); }
  .door:focus-visible { outline: 2px solid var(--cf-accent); outline-offset: 3px; }
  .art { position: relative; isolation: isolate; height: clamp(170px, 22vw, 252px); overflow: hidden;
    display: grid; place-items: center; background: radial-gradient(ellipse at 48% 87%, #fff9, transparent 72%), linear-gradient(150deg, #e1f4ff, #c4e2ff); }
  .art::before,.art::after { content: ''; position: absolute; border-radius: 50%; z-index: -1; }
  .art::before { width: 128%; height: 43%; left: -42%; bottom: -30%; background: #fff6; transform: rotate(8deg); }
  .art::after { width: 134%; height: 57%; right: -32%; bottom: -40%; background: #fff7; transform: rotate(-9deg); }
  .art.work { background: radial-gradient(ellipse at 45% 85%, #fff8, transparent 62%), linear-gradient(140deg, #e8f2ff, #ccddfa); }
  .art .welcome { position: absolute; width: auto; height: 104%; bottom: -4%; filter: drop-shadow(0 6px 8px #4082cc18); }
  .art .folio { position: absolute; width: 94%; height: 96%; top: 2%; left: 3%; }
  .sparkles { position: absolute; inset: 0; z-index: -1; }
  .sparkles i { position: absolute; aspect-ratio: 1; border-radius: 50%; border: 1px solid #fffd;
    background: radial-gradient(circle at 33% 26%, #fffe 0 8%, #fff0 19%), linear-gradient(145deg, #fff1, #fff8); }
  .sparkles i:first-child { left: 15%; top: 18%; width: 21px; }
  .sparkles i:nth-child(2) { left: 10%; top: 42%; width: 11px; }
  .sparkles i:nth-child(3) { right: 10%; top: 62%; width: 26px; }
  .sparkles i:nth-child(4) { right: 18%; top: 30%; width: 13px; }
  .sparkles b { position: absolute; color: white; font-size: 24px; font-weight: 500; line-height: 1; }
  .sparkles b:nth-last-child(2) { top: 64%; left: 12%; }
  .sparkles b:last-child { right: 12%; top: 14%; }
  .door-copy { display: flex; flex: 1; flex-direction: column; align-items: flex-start; padding: 18px clamp(18px, 2vw, 26px) 22px; }
  .door-copy strong { font-size: 22px; letter-spacing: -.02em; line-height: 1.35; }
  .door-copy small { margin: 6px 0 16px; font-size: 13px; }
  .door-copy .cf-btn { margin-top: auto; align-self: stretch; }
  @media (max-width: 620px) { .doors { grid-template-columns: 1fr; } }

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

  .group-places { --rise: 6px; animation: riseIn 200ms var(--cf-ease-out) 35ms both; }
  .group-links { --rise: 4px; animation: riseIn 200ms var(--cf-ease-out) 65ms both; }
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
    color: var(--cf-ink-tertiary);
    text-transform: uppercase;
  }
  .section-hint {
    font-size: 12px;
    color: var(--cf-ink-tertiary);
  }

  nav.places, nav.links { display: grid; gap: 11px; grid-template-columns: repeat(3, minmax(0, 1fr)); }

  .home-card {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 13px;
    min-height: 112px;
    padding: 15px 17px;
    border-radius: var(--cf-radius-lg);
    background: var(--cf-surface);
    color: var(--cf-ink);
    text-decoration: none;
    box-shadow: var(--cf-specular), var(--cf-shadow-card);
    transition: transform 160ms var(--cf-ease-out), box-shadow 180ms ease, background-color 150ms ease;
  }
  .home-card[data-view="chat"] {
    background: linear-gradient(155deg, #ffffff 0%, #f5faff 100%);
  }
  .home-card:active { transform: scale(0.982); }
  .home-card:focus-visible { outline: 2px solid var(--cf-accent); outline-offset: 3px; }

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
  .icon-plugins { background: var(--cf-accent-soft); color: var(--cf-accent); }
  .icon-models { background: #ebf2ff; color: #2d5fb3; }
  .icon-mcp { background: #edf7f5; color: #1f7d6e; }
  .icon-uikit { background: linear-gradient(155deg, #eef6ff, #d9ebff); color: #0a66d6; }

  .card-badge {
    margin-left: auto;
    min-height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--cf-ink-tertiary);
    background: transparent;
    opacity: 0;
    transition: opacity 200ms var(--cf-ease-out), background-color 150ms ease, color 150ms ease;
  }
  .card-badge.is-ready {
    opacity: 1;
    background: var(--cf-surface-subtle);
    color: var(--cf-ink-secondary);
  }
  .card-badge.is-connected {
    opacity: 1;
    background: var(--cf-success-bg);
    color: var(--cf-success);
  }

  .card-arrow {
    margin-left: auto;
    width: 15px;
    height: 15px;
    fill: none;
    stroke: var(--cf-ink-tertiary);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.55;
    transition: transform 180ms var(--cf-ease-out), opacity 150ms ease, stroke 150ms ease;
  }
  .card-badge + .card-arrow { margin-left: 0; }

  .card-copy { display: grid; gap: 4px; }
  .home-title {
    font-size: 16px;
    font-weight: 650;
    letter-spacing: -0.015em;
    line-height: 1.25;
    color: var(--cf-ink);
  }
  small {
    color: var(--cf-ink-secondary);
    font-size: 12.5px;
    line-height: 1.5;
  }

  .home-shell-wrap .cf-main-scroll {
    overflow: auto;
    flex: 1 1 auto;
    min-height: 0;
  }

  @media (hover: hover) and (pointer: fine) {
    .home-card:hover {
      transform: translateY(-2px);
      box-shadow: var(--cf-specular), var(--cf-shadow-card-hover);
    }
    .home-card:hover .card-arrow {
      transform: translateX(2px);
      opacity: 1;
      stroke: var(--cf-accent);
    }
    .home-card:active { transform: scale(0.982); }
  }

  @media (max-width: 860px) {
    .hero { grid-template-columns: 1fr; padding: 20px; }
    nav.places, nav.links { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 560px) {
    main { padding: 18px 16px 36px; }
    nav.places, nav.links { grid-template-columns: 1fr; }
  }

  @media (prefers-reduced-motion: reduce) {
    .hero, .group-places, .group-links { animation: reducedFade 160ms ease both; }
    @keyframes reducedFade { from { opacity: 0; } to { opacity: 1; } }
    .home-card, .home-card:hover, .home-card:active, .card-arrow {
      transform: none !important;
      transition: opacity 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
    }
  }
  @media (prefers-reduced-transparency: reduce) {
    .hero { background: #ffffff; }
  }
</style>
</head>
<body class="cf-app-body home-shell-wrap">
${renderDesktopWindow({
  activeId: 'home',
  title: t('companion.nav.homeShort'),
  notice,
  hostMode,
  rightExtra: !work && visible.has('chat') ? `<a class="cf-btn is-primary is-sm" href="${DESKTOP.routes.page}?view=chat"><span>${escapeHtml(t('companion.menu.chat.title'))}</span></a>` : '',
  bodyHtml: `<div class="cf-main-scroll"><main>
  ${work ? pageChoices(menus, petSrc || avatarSrc, hostMode?.shell, t) : `<section class="hero" aria-label="${escapeHtml(t('companion.home.welcomeAria'))}">
    <div class="hero-main">
      ${avatarImg}
      <div class="hero-copy">
        <div class="hero-eyebrow">ChonkyFish Desktop</div>
        <h1>${escapeHtml(t('companion.appName'))}</h1>
        <p class="lead">${escapeHtml(visible.has('chat') ? t('companion.home.leadWithChat') : t('companion.home.leadNoChat'))}</p>
      </div>
    </div>
    `}
    <div class="notice" role="note">
      <span class="notice-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 5 6v6c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z"/><path d="M12 8.5v4M12 15.5h.01"/></svg></span>
      <div class="notice-body">
        <strong>${escapeHtml(work ? t('companion.home.permissionWork') : t('companion.home.permissionLocal'))}</strong>
        <span>${safeNotice}</span>
      </div>
    </div>
  ${work ? '' : '</section>'}

  ${places ? `<section class="group-places">
    <div class="section-head">
      <h2>${escapeHtml(t('companion.home.sectionPages'))}</h2>
      <span class="section-hint">${escapeHtml(t('companion.home.sectionPagesHint'))}</span>
    </div>
    <nav class="places" aria-label="${escapeHtml(t('companion.home.sectionPagesAria'))}">${places}</nav>
  </section>` : ''}

  ${links ? `<section class="group-links">
    <div class="section-head">
      <h2>${escapeHtml(t('companion.home.sectionLinks'))}</h2>
      <span class="section-hint">${escapeHtml(t('companion.home.sectionLinksHint'))}</span>
    </div>
    <nav class="links" aria-label="${escapeHtml(t('companion.home.sectionLinksAria'))}">${links}</nav>
  </section>` : ''}
</main></div>`,
})}
<script>
(function () {
  var L = ${JSON.stringify({
    openWork: t('companion.home.openWork'),
    connected: t('companion.home.badgeConnected'),
    unconfigured: t('companion.home.badgeUnconfigured'),
    abs: { active: t('companion.home.absActive'), shadow: t('companion.home.absShadow'), off: t('companion.home.absOff') },
    scheduleEnabled: t('companion.home.scheduleEnabled'),
    scheduleTotal: t('companion.home.scheduleTotal'),
    scheduleEmpty: t('companion.home.scheduleEmpty'),
    skillsCount: t('companion.home.skillsCount'),
    skillsEmpty: t('companion.home.skillsEmpty'),
  })}
  function fmt(tpl, count) { return tpl.replace('{count}', String(count)) }
  ${work ? `var openWork = document.getElementById('open-work')
  if (typeof ${hostMode?.shell?.webview2 ? 'window.chrome?.webview' : 'window.webkit?.messageHandlers?.openWork'}?.postMessage === 'function') {
    openWork.disabled = false
    document.getElementById('open-work-label').textContent = L.openWork
    openWork.addEventListener('click', function () {
      ${hostMode?.shell?.webview2 ? "window.chrome.webview.postMessage({ type: 'work.open' })" : 'window.webkit.messageHandlers.openWork.postMessage({})'}
    })
  }` : ''}
  var R = ${JSON.stringify(badgeRoutes)}
  function setBadge(key, count, emptyText) {
    var node = document.querySelector('[data-count-for="' + key + '"]')
    if (!node) return
    if (count > 0) {
      node.textContent = fmt(L.connected, count)
      node.className = 'card-badge is-connected'
    } else {
      node.textContent = emptyText
      node.className = 'card-badge is-ready'
    }
  }
  if (R.abs) fetch(R.abs).then(function (r) { return r.json() }).then(function (b) {
    var node = document.querySelector('[data-count-for="abs"]')
    var mode = b && b.state && b.state.mode
    if (!node || !mode) return
    node.textContent = L.abs[mode] || mode
    node.className = 'card-badge ' + (mode === 'active' ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  if (R.models) fetch(R.models).then(function (r) { return r.json() }).then(function (b) {
    setBadge('models', Array.isArray(b.providers) ? b.providers.length : 0, L.unconfigured)
  }).catch(function () {})
  if (R.mcp) fetch(R.mcp).then(function (r) { return r.json() }).then(function (b) {
    var servers = Array.isArray(b.servers) ? b.servers.length : 0
    var signed = b.google && Array.isArray(b.google.signedIn) ? b.google.signedIn.length : 0
    setBadge('mcp', Math.max(servers, signed), L.unconfigured)
  }).catch(function () {})
  if (R.schedule) fetch(R.schedule).then(function (r) { return r.json() }).then(function (b) {
    var items = Array.isArray(b.items) ? b.items : []
    var enabled = items.filter(function (item) { return item && item.enabled }).length
    var node = document.querySelector('[data-count-for="schedule"]')
    if (!node) return
    node.textContent = enabled > 0 ? fmt(L.scheduleEnabled, enabled) : (items.length ? fmt(L.scheduleTotal, items.length) : L.scheduleEmpty)
    node.className = 'card-badge ' + (enabled > 0 ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  if (R.skills) fetch(R.skills + '?action=list&limit=1').then(function (r) { return r.json() }).then(function (b) {
    var total = b && b.data && typeof b.data.total === 'number' ? b.data.total : (Array.isArray(b?.data?.items) ? b.data.items.length : 0)
    var node = document.querySelector('[data-count-for="skills"]')
    if (!node) return
    node.textContent = total > 0 ? fmt(L.skillsCount, total) : L.skillsEmpty
    node.className = 'card-badge ' + (total > 0 ? 'is-connected' : 'is-ready')
  }).catch(function () {})
})()
</script>
</body>
</html>`
}
