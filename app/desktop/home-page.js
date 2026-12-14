/**
 * 桌面端主页（/page）：统一使用桌面窗口外壳与设计系统 Token。
 */
import { DESKTOP, ROUTES } from '../../core/contracts/spec.js'
import { MENUS, MENU_ICONS } from './nav.js'
import { desktopUiHeadTags, renderDesktopWindow } from './ui/shell.js'

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function homePageHtml({ notice, avatarSrc, hostMode = null }) {
  const chevron = '<svg class="card-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>'
  const card = ([view, title, detail, iconKey, href]) => {
    const isLink = Boolean(href)
    const badge = isLink
      ? (view === 'ui-kit'
        ? '<span class="card-badge is-ready">组件规范</span>'
        : `<span class="card-badge" data-count-for="${view}" aria-live="polite"></span>`)
      : ''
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
  const places = MENUS.filter(item => !item[4]).map(card).join('')
  const links = MENUS.filter(item => item[4]).map(card).join('')
  const safeNotice = escapeHtml(notice)
  const avatarImg = avatarSrc
    ? `<img class="hero-avatar" src="${avatarSrc}" width="68" height="68" alt="大肥鱼头像"/>`
    : `<div class="hero-avatar hero-avatar-fallback" aria-hidden="true">🐟</div>`
  const badgeRoutes = {
    abs: ROUTES.abs,
    models: ROUTES.models,
    mcp: ROUTES.mcp,
    schedule: ROUTES.schedule,
    skills: ROUTES.skills,
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>大肥鱼</title>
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
  title: '主页',
  notice,
  hostMode,
  rightExtra: `<a class="cf-btn is-primary is-sm" href="${DESKTOP.routes.page}?view=chat"><span>悄悄话</span></a>`,
  bodyHtml: `<div class="cf-main-scroll"><main>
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
      <span class="section-hint">ABS 行为引擎、模型、外部工具与组件库</span>
    </div>
    <nav class="links" aria-label="实验与接入入口">${links}</nav>
  </section>
</main></div>`,
})}
<script>
(function () {
  var R = ${JSON.stringify(badgeRoutes)}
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
  fetch(R.abs).then(function (r) { return r.json() }).then(function (b) {
    var node = document.querySelector('[data-count-for="abs"]')
    var mode = b && b.state && b.state.mode
    if (!node || !mode) return
    var labels = { active: '投递模式', shadow: '观察模式', off: '已关闭' }
    node.textContent = labels[mode] || mode
    node.className = 'card-badge ' + (mode === 'active' ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  fetch(R.models).then(function (r) { return r.json() }).then(function (b) {
    setBadge('models', Array.isArray(b.providers) ? b.providers.length : 0, '待配置')
  }).catch(function () {})
  fetch(R.mcp).then(function (r) { return r.json() }).then(function (b) {
    var servers = Array.isArray(b.servers) ? b.servers.length : 0
    var signed = b.google && Array.isArray(b.google.signedIn) ? b.google.signedIn.length : 0
    setBadge('mcp', Math.max(servers, signed), '待配置')
  }).catch(function () {})
  fetch(R.schedule).then(function (r) { return r.json() }).then(function (b) {
    var items = Array.isArray(b.items) ? b.items : []
    var enabled = items.filter(function (item) { return item && item.enabled }).length
    var node = document.querySelector('[data-count-for="schedule"]')
    if (!node) return
    node.textContent = enabled > 0 ? ('开启 ' + enabled + ' 条') : (items.length ? ('共 ' + items.length + ' 条') : '暂无安排')
    node.className = 'card-badge ' + (enabled > 0 ? 'is-connected' : 'is-ready')
  }).catch(function () {})
  fetch(R.skills + '?action=list&limit=1').then(function (r) { return r.json() }).then(function (b) {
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
