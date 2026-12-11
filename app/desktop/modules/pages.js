/**
 * 桌面独立页面模块：日程（schedulePage）、技能（skillsPage）、设置（settingsPage）。
 * 通过 runtime.routes.register 挂载到 DESKTOP.routes.schedulePage / skillsPage / settingsPage，
 * 复用现有后端 HTTP 接口，视觉与交互遵循桌面端统一设计系统。
 */
import { DESKTOP, LIMITS, ROUTES } from '../../../core/contracts/spec.js'
import { renderNavItems } from '../nav.js'
import { FULL_ACCESS_NOTICE } from '../pi-host.js'

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function safeJsonScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

const BASE_CSS = `
  :root {
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
    --ink: #172b46;
    --ink-secondary: #516a87;
    --ink-tertiary: #7b93ae;
    --accent: #2c6db2;
    --accent-strong: #235a96;
    --success: #1f744c;
    --success-bg: rgba(34, 150, 96, 0.10);
    --warn: #8a5a10;
    --warn-bg: rgba(196, 136, 32, 0.12);
    --danger: #b43c44;
    --danger-bg: rgba(196, 67, 77, 0.09);
    --surface: #ffffff;
    --surface-subtle: #f7faff;
    --ring: rgba(23, 43, 70, 0.08);
    --ring-strong: rgba(23, 43, 70, 0.14);
    --ring-focus: rgba(44, 109, 178, 0.22);
    --shadow-card: 0 0 0 1px var(--ring), 0 1px 2px rgba(23, 43, 70, 0.04), 0 10px 26px -10px rgba(34, 72, 118, 0.09);
    --mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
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
      radial-gradient(60% 42% at 88% 0%, rgba(186, 224, 255, 0.36) 0%, rgba(224, 241, 255, 0.14) 44%, transparent 74%),
      linear-gradient(180deg, #fbfdff 0%, #f3f7fc 100%);
  }

  /* 顶栏：与 pageHtml / abs-page 保持一致 */
  #desktop-access-notice {
    position: sticky;
    top: 0;
    z-index: 90;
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
    font-size: 12.5px;
    color: var(--ink);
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
    width: 15px; height: 15px; fill: none; stroke: currentColor;
    stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;
  }
  .desktop-back:active { transform: scale(0.97); }
  .desktop-back:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .desktop-nav {
    display: flex; align-items: center; gap: 3px; padding: 3px;
    border-radius: 11px; background: rgba(23, 43, 70, 0.045);
    overflow-x: auto; scrollbar-width: none; max-width: 100%;
  }
  .desktop-nav::-webkit-scrollbar { display: none; }
  .desktop-nav-pill {
    flex: none; padding: 4px 10px; border-radius: 8px;
    color: var(--ink-secondary); text-decoration: none;
    font-size: 12px; font-weight: 560; white-space: nowrap;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease, box-shadow 150ms ease;
  }
  .desktop-nav-pill.is-active {
    background: #ffffff; color: var(--ink); font-weight: 640;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .desktop-nav-pill:active { transform: scale(0.97); }
  .desktop-nav-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .desktop-right {
    flex: none; display: flex; align-items: center; gap: 8px;
  }
  .desktop-notice-wrap { position: relative; flex: none; }
  .desktop-notice-wrap > summary {
    list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
    height: 28px; padding: 0 10px; border-radius: 999px;
    background: var(--warn-bg); color: var(--warn);
    font-size: 11.5px; font-weight: 640; user-select: none;
    transition: transform 160ms var(--ease-out), background-color 150ms ease;
  }
  .desktop-notice-wrap > summary::-webkit-details-marker { display: none; }
  .desktop-notice-wrap > summary:active { transform: scale(0.97); }
  .desktop-notice-wrap > summary:focus-visible { outline: 2px solid #9a6412; outline-offset: 2px; }
  .desktop-notice-dot { width: 6px; height: 6px; border-radius: 50%; background: #c7881f; }
  .desktop-notice-pop {
    position: absolute; top: calc(100% + 8px); right: 0; width: min(340px, 82vw);
    padding: 13px 15px; border-radius: 14px;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(20px) saturate(180%); -webkit-backdrop-filter: blur(20px) saturate(180%);
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.08), 0 16px 36px -8px rgba(23, 43, 70, 0.18);
    color: #4b3510; font-size: 12.5px; line-height: 1.6;
    transform-origin: top right; animation: popIn 180ms var(--ease-out) both;
  }
  @keyframes popIn { from { opacity: 0; transform: scale(0.95); } to { opacity: 1; transform: scale(1); } }
  @keyframes riseIn { from { opacity: 0; transform: translateY(var(--rise, 7px)); } to { opacity: 1; transform: translateY(0); } }

  main {
    width: min(1020px, calc(100% - 44px));
    margin: 24px auto 64px;
    display: grid;
    gap: 18px;
  }
  .page-head {
    --rise: 7px;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    flex-wrap: wrap;
    animation: riseIn 220ms var(--ease-out) 0ms both;
  }
  .eyebrow {
    font-size: 11px; font-weight: 650; letter-spacing: 0.08em;
    text-transform: uppercase; color: var(--ink-tertiary); margin-bottom: 4px;
  }
  h1 {
    margin: 0; font-size: 28px; font-weight: 700;
    line-height: 1.15; letter-spacing: -0.025em;
  }
  h2 { margin: 0; font-size: 16px; font-weight: 660; letter-spacing: -0.015em; }
  h3 { margin: 0; font-size: 14px; font-weight: 640; }
  .lead {
    margin: 6px 0 0; font-size: 13.5px; color: var(--ink-secondary); line-height: 1.5;
  }
  .head-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

  button.btn, a.btn {
    font: inherit; font-size: 12.5px; font-weight: 600; height: 34px; padding: 0 13px;
    border-radius: 10px; border: 1px solid transparent; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    white-space: nowrap; text-decoration: none;
    transition: transform 160ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  button.btn:active, a.btn:active { transform: scale(0.97); }
  button.btn:focus-visible, a.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button.btn:disabled { opacity: 0.52; cursor: not-allowed; transform: none; }
  .btn-primary {
    background: var(--accent); color: #fff;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.12), inset 0 1px 0 rgba(255,255,255,0.18);
  }
  .btn-ghost { background: #ffffff; color: var(--ink-secondary); border-color: var(--ring-strong); }
  .btn-danger { background: #fff5f6; color: var(--danger); border-color: rgba(180, 60, 68, 0.25); }
  .btn-compact { height: 29px; padding: 0 10px; font-size: 12px; border-radius: 8px; }

  .error-banner, .readonly-banner, .info-banner {
    padding: 12px 15px; border-radius: 14px;
    font-size: 13px; font-weight: 560; line-height: 1.55;
  }
  .error-banner {
    background: var(--danger-bg); color: var(--danger);
    box-shadow: inset 0 0 0 1px rgba(180, 60, 68, 0.20);
  }
  .readonly-banner {
    background: var(--warn-bg); color: var(--warn);
    box-shadow: inset 0 0 0 1px rgba(173, 123, 38, 0.22);
  }
  .info-banner {
    background: rgba(44, 109, 178, 0.08); color: #244b78;
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.16);
  }

  .card {
    border-radius: 18px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
    padding: 20px 22px;
  }
  .section-main { --rise: 5px; animation: riseIn 200ms var(--ease-out) 35ms both; }
  .section-sub { --rise: 4px; animation: riseIn 200ms var(--ease-out) 65ms both; }

  .card-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    margin-bottom: 14px;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
    border-radius: 999px; font-size: 11.5px; font-weight: 600;
    background: rgba(23, 43, 70, 0.055); color: var(--ink-secondary);
  }
  .pill.is-ok { background: var(--success-bg); color: var(--success); }
  .pill.is-warn { background: var(--warn-bg); color: var(--warn); }
  .pill.is-muted { background: rgba(23, 43, 70, 0.06); color: var(--ink-tertiary); }
  .pill-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

  .summary-strip {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px;
    margin-bottom: 16px;
  }
  .summary-stat {
    padding: 12px 14px; border-radius: 12px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.06);
  }
  .summary-stat span { display: block; font-size: 11.5px; color: var(--ink-tertiary); }
  .summary-stat strong { display: block; font-size: 19px; font-weight: 700; margin-top: 2px; color: var(--ink); }

  .empty-state {
    padding: 28px 18px; text-align: center; border-radius: 14px;
    background: var(--surface-subtle); color: var(--ink-tertiary); font-size: 13px; line-height: 1.6;
  }
  .empty-state strong { display: block; color: var(--ink-secondary); font-size: 14px; margin-bottom: 4px; }

  .tabs-seg {
    display: inline-flex; padding: 3px; gap: 3px; border-radius: 11px;
    background: rgba(23, 43, 70, 0.055);
  }
  .tab-btn {
    height: 31px; padding: 0 13px; border: 0; border-radius: 8px;
    background: transparent; color: var(--ink-secondary);
    font: inherit; font-size: 12.5px; font-weight: 580; cursor: pointer;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease, box-shadow 150ms ease;
  }
  .tab-btn[aria-selected="true"] {
    background: #ffffff; color: var(--ink); font-weight: 640;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .tab-btn:active { transform: scale(0.97); }
  .tab-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  input[type="text"], input[type="search"], input[type="number"], select, textarea {
    width: 100%; min-height: 36px; padding: 7px 10px; border-radius: 10px;
    border: 1px solid var(--ring-strong); background: #fff; color: var(--ink);
    font: inherit; font-size: 13px;
    transition: border-color 150ms ease, box-shadow 150ms ease;
  }
  textarea { min-height: 76px; resize: vertical; line-height: 1.55; }
  input:focus, select:focus, textarea:focus {
    outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring-focus);
  }

  .schedule-list { display: grid; gap: 12px; list-style: none; margin: 0; padding: 0; }
  .schedule-item {
    padding: 16px 18px; border-radius: 14px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
    display: grid; gap: 10px;
  }
  .schedule-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .schedule-title { font-size: 15px; font-weight: 660; color: var(--ink); }
  .schedule-meta-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px 14px;
    font-size: 12px;
  }
  .schedule-field { display: grid; gap: 2px; }
  .schedule-field span { color: var(--ink-tertiary); font-size: 11px; }
  .schedule-field strong { color: var(--ink-secondary); font-weight: 580; word-break: break-word; }
  .schedule-prompt {
    padding: 10px 12px; border-radius: 10px; background: #ffffff;
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.06);
    font-size: 12.5px; color: var(--ink-secondary); line-height: 1.6;
    white-space: pre-wrap; word-break: break-word;
  }

  .toast {
    position: fixed; left: 50%; bottom: 24px; z-index: 130;
    padding: 10px 16px; border-radius: 999px;
    background: rgba(23, 43, 70, 0.92); color: #fff;
    font-size: 12.5px; font-weight: 560; pointer-events: none;
    box-shadow: 0 12px 32px -8px rgba(15, 30, 52, 0.34);
    opacity: 0; transform: translate(-50%, 100%);
    transition: opacity 320ms var(--ease-out), transform 320ms var(--ease-out);
  }
  .toast.is-visible { opacity: 1; transform: translate(-50%, 0); }

  @media (hover: hover) and (pointer: fine) {
    .desktop-back:hover { background: rgba(23, 43, 70, 0.085); color: var(--ink); }
    .desktop-nav-pill:not(.is-active):hover { color: var(--ink); background: rgba(255, 255, 255, 0.55); }
    .desktop-notice-wrap > summary:hover { background: rgba(196, 136, 32, 0.20); }
    .btn-primary:hover:not(:disabled) { background: var(--accent-strong); }
    .btn-ghost:hover:not(:disabled) { background: #f4f8fd; color: var(--ink); }
    .btn-danger:hover:not(:disabled) { background: #ffe9ec; }
    .tab-btn:hover:not([aria-selected="true"]) { color: var(--ink); }
  }
  @media (max-width: 720px) {
    main { width: calc(100% - 28px); margin-top: 16px; }
    .card { padding: 16px; border-radius: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .page-head, .section-main, .section-sub, .desktop-notice-pop, .modal-card { animation: none !important; }
    button:active, .btn:active, .desktop-back:active, .desktop-nav-pill:active, .tab-btn:active,
    .skill-row:active, .switch-track:active, .provider-card:active { transform: none !important; }
    .toast { transform: translate(-50%, 0); transition: opacity 200ms ease; }
  }
  @media (prefers-reduced-transparency: reduce) {
    #desktop-access-notice, .desktop-notice-pop { background: #fbfdff; backdrop-filter: none; -webkit-backdrop-filter: none; }
  }
`

const SHARED_CLIENT_JS = `
  var TIME_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  var toastTimer = null
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  function fmtTime(value) {
    if (!value) return '—'
    var d = new Date(value)
    if (!Number.isFinite(d.getTime())) return String(value)
    var p = {}
    TIME_FMT.formatToParts(d).forEach(function (part) { p[part.type] = part.value })
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second
  }
  function fmtDate(value) {
    return typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : (value || '—')
  }
  function showToast(text) {
    var el = document.getElementById('toast')
    if (!el || !text) return
    el.textContent = text
    el.classList.add('is-visible')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { el.classList.remove('is-visible') }, 2400)
  }
  function setGlobalError(msg) {
    var box = document.getElementById('page-error')
    if (!box) return
    box.textContent = msg || ''
    box.hidden = !msg
  }
  function extractErrorCode(payload) {
    if (!payload) return ''
    if (typeof payload.error === 'string') return payload.error
    if (payload.error && typeof payload.error.code === 'string') return payload.error.code
    return ''
  }
  function describeHttpError(status, payload, fallback) {
    var code = extractErrorCode(payload)
    if (status === 404) return '服务接口暂未就绪或不可用（404）'
    if (status === 503) return '服务暂不可用（503），请稍后重试'
    if (status === 409) {
      if (code === 'MIGRATION_BUSY') return '资料迁移正在进行中，暂时无法写入（409）'
      if (code === 'STALE_TARGET') return '数据已被其它操作更新，请刷新后重试（409）'
      if (code === 'CONFLICT') return '目标已存在，未覆盖现有内容（409）'
      if (code === 'VOICE_CONFIG_CALL_ACTIVE') return '语音通话进行中，请结束后再保存（409）'
      if (code === 'MISSING_CREDENTIAL' || code === 'VOICE_PROVIDER_NOT_CONFIGURED') return '语音服务凭证或业务空间尚未配置（409）'
      return '当前处于只读或状态冲突，无法执行写入（409）'
    }
    if (status === 413) return '数据体积超过上限（413）'
    if (status === 415) return '请求格式不受支持（415）'
    if (payload && payload.error && typeof payload.error.message === 'string') return payload.error.message
    if (code) return fallback + '（' + code + '）'
    return fallback + (status ? '（HTTP ' + status + '）' : '')
  }
  ;(function setupNoticePopover() {
    var pop = document.querySelector('.desktop-notice-wrap')
    if (!pop) return
    document.addEventListener('click', function (event) {
      if (pop.open && !pop.contains(event.target)) pop.open = false
    })
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && pop.open) pop.open = false
    })
  })()
`

const SCHEDULE_LIST_CLIENT_JS = `
  var WEEK_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  var RECURRENCE_LABELS = { once: '单次', daily: '每天', weekly: '每周' }
  function formatDays(days) {
    if (!Array.isArray(days) || !days.length) return '—'
    return days.map(function (d) { return WEEK_DAYS[d] || ('周' + d) }).join('、')
  }
  function renderScheduleItems(containerEl, items, timezoneDefault) {
    if (!items || !items.length) {
      containerEl.innerHTML = '<div class="empty-state"><strong>还没有日程</strong><span>可以跟鱼鱼说想让它什么时候提醒你，它会用 fish_schedule 帮你记下来。</span></div>'
      return
    }
    containerEl.innerHTML = '<ul class="schedule-list">' + items.map(function (item) {
      var enabled = item.enabled === true
      var rec = RECURRENCE_LABELS[item.recurrence] || item.recurrence || '—'
      var atText = item.recurrence === 'once' ? fmtTime(item.at) : (item.at || '—')
      var tz = item.timezone || timezoneDefault || 'Asia/Shanghai'
      var daysText = item.recurrence === 'weekly' ? formatDays(item.daysOfWeek) : '—'
      return '<li class="schedule-item">'
        + '<div class="schedule-top">'
        + '<span class="schedule-title">' + esc(item.title || item.id) + '</span>'
        + '<span class="pill ' + (enabled ? 'is-ok' : 'is-muted') + '"><span class="pill-dot" aria-hidden="true"></span>' + (enabled ? '开启' : '关闭') + '</span>'
        + '</div>'
        + '<div class="schedule-meta-grid">'
        + '<div class="schedule-field"><span>重复方式与时间</span><strong>' + esc(rec + ' · ' + atText + '（' + tz + '）') + '</strong></div>'
        + '<div class="schedule-field"><span>星期</span><strong>' + esc(daysText) + '</strong></div>'
        + '<div class="schedule-field"><span>下次触发</span><strong>' + esc(fmtTime(item.nextFireAt)) + '</strong></div>'
        + '<div class="schedule-field"><span>上次触发</span><strong>' + esc(fmtTime(item.lastFiredAt)) + '</strong></div>'
        + '<div class="schedule-field"><span>退避至</span><strong>' + esc(item.backoffUntil ? fmtTime(item.backoffUntil) : '—') + '</strong></div>'
        + '</div>'
        + (item.prompt ? '<div class="schedule-prompt">提示词：' + esc(item.prompt) + '</div>' : '')
        + '</li>'
    }).join('') + '</ul>'
  }
`

function renderPageShell({
  activeNav,
  title,
  eyebrow,
  heading,
  lead,
  headControlsHtml = '',
  bodyHtml = '',
  extraCss = '',
  inlineScript = '',
  notice,
  hostMode,
}) {
  const safeNotice = escapeHtml(notice || FULL_ACCESS_NOTICE)
  const navItems = renderNavItems(activeNav)
  const readOnly = Boolean(hostMode?.readOnly)
  const roText = hostMode?.reason
    ? `共用 DSH · 只读观察：${hostMode.reason}`
    : '共用 DSH · 只读观察：DSH 正在运行并托管数据目录，当前已禁用写操作。'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)} · 大肥鱼</title>
<style>
${BASE_CSS}
${extraCss}
</style>
</head>
<body>
<header id="desktop-access-notice">
  <a class="desktop-back" href="/page"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>主页</span></a>
  <nav class="desktop-nav" aria-label="快捷切换">${navItems}</nav>
  <div class="desktop-right">
    <details class="desktop-notice-wrap">
      <summary title="${safeNotice}"><span class="desktop-notice-dot" aria-hidden="true"></span><span>全权限</span></summary>
      <div class="desktop-notice-pop" role="note">${safeNotice}</div>
    </details>
  </div>
</header>

<main>
  <header class="page-head">
    <div>
      <div class="eyebrow">${escapeHtml(eyebrow)}</div>
      <h1>${escapeHtml(heading)}</h1>
      <p class="lead">${escapeHtml(lead)}</p>
    </div>
    <div class="head-controls">${headControlsHtml}</div>
  </header>

  <div id="page-readonly" class="readonly-banner" role="status"${readOnly ? '' : ' hidden'}>${readOnly ? escapeHtml(roText) : ''}</div>
  <div id="page-error" class="error-banner" role="alert" hidden></div>

  ${bodyHtml}
</main>

<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>
(function () {
  var HOST_MODE = ${safeJsonScript({ readOnly, label: hostMode?.label || '', reason: hostMode?.reason || '' })}
  ${SHARED_CLIENT_JS}
  ${inlineScript}
})()
</script>
</body>
</html>`
}

export function schedulePageHtml({ notice, hostMode }) {
  const headControlsHtml = `<button type="button" class="btn btn-ghost" id="schedule-refresh">刷新</button>`
  const bodyHtml = `
  <div class="info-banner" role="note">只读查看内部日程 · 改日程请跟鱼鱼说，让它用 fish_schedule 调整。</div>
  <section class="card section-main" aria-label="内部日程列表">
    <div class="card-head">
      <h2>日程列表</h2>
      <span class="pill" id="schedule-tz-pill">时区：—</span>
    </div>
    <div class="summary-strip" id="schedule-summary">
      <div class="summary-stat"><span>日程总数</span><strong id="stat-total">—</strong></div>
      <div class="summary-stat"><span>已开启</span><strong id="stat-enabled">—</strong></div>
      <div class="summary-stat"><span>退避重试中</span><strong id="stat-backoff">—</strong></div>
    </div>
    <div id="schedule-list-wrap"><div class="empty-state">正在读取日程…</div></div>
  </section>`

  const inlineScript = `
  var SCHEDULE_URL = ${safeJsonScript(ROUTES.schedule)}
  ${SCHEDULE_LIST_CLIENT_JS}
  async function loadSchedule(notify) {
    var wrap = document.getElementById('schedule-list-wrap')
    var btn = document.getElementById('schedule-refresh')
    if (btn) btn.disabled = true
    try {
      var res = await fetch(SCHEDULE_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        var msg = describeHttpError(res.status, data, '日程暂不可用')
        setGlobalError(msg)
        wrap.innerHTML = '<div class="empty-state"><strong>无法加载日程</strong><span>' + esc(msg) + '</span></div>'
        return
      }
      setGlobalError('')
      var items = Array.isArray(data.items) ? data.items : []
      var tz = data.timezoneDefault || 'Asia/Shanghai'
      document.getElementById('schedule-tz-pill').textContent = '默认时区：' + tz
      document.getElementById('stat-total').textContent = String(items.length)
      document.getElementById('stat-enabled').textContent = String(items.filter(function (i) { return i.enabled }).length)
      document.getElementById('stat-backoff').textContent = String(items.filter(function (i) { return Boolean(i.backoffUntil) }).length)
      renderScheduleItems(wrap, items, tz)
      if (notify) showToast('日程已刷新')
    } catch (_) {
      var netMsg = '无法读取日程服务，请检查桌面宿主是否正常运行'
      setGlobalError(netMsg)
      wrap.innerHTML = '<div class="empty-state"><strong>无法加载日程</strong><span>' + esc(netMsg) + '</span></div>'
    } finally {
      if (btn) btn.disabled = false
    }
  }
  document.getElementById('schedule-refresh').addEventListener('click', function () { loadSchedule(true) })
  loadSchedule(false)
  `

  return renderPageShell({
    activeNav: 'schedule',
    title: '日程',
    eyebrow: 'Fish Schedule',
    heading: '鱼鱼的日程',
    lead: '查看大肥鱼给自己安排的到点提醒；到点后会向桌面会话注入旁白提示。',
    headControlsHtml,
    bodyHtml,
    inlineScript,
    notice,
    hostMode,
  })
}

export function skillsPageHtml({ notice, hostMode }) {
  const readOnly = Boolean(hostMode?.readOnly)
  const extraCss = `
  .skills-layout {
    display: grid; grid-template-columns: 270px minmax(0, 1fr); gap: 20px; align-items: start;
  }
  .skills-aside {
    display: grid; gap: 10px; padding-right: 16px; border-right: 1px solid rgba(23, 43, 70, 0.08);
  }
  .aside-title {
    font-size: 11.5px; font-weight: 650; color: var(--ink-tertiary); letter-spacing: 0.05em;
    text-transform: uppercase; display: flex; justify-content: space-between; align-items: center;
  }
  .skills-list { display: grid; gap: 8px; }
  .skill-row {
    width: 100%; text-align: left; padding: 12px 13px; border-radius: 12px;
    border: 1px solid rgba(23, 43, 70, 0.07); background: var(--surface-subtle);
    color: var(--ink); font: inherit; cursor: pointer; display: grid; gap: 4px;
    transition: transform 150ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
  }
  .skill-row[aria-pressed="true"] {
    background: #eef5ff; border-color: rgba(44, 109, 178, 0.35);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .skill-row:active { transform: scale(0.985); }
  .skill-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .skill-row strong { font-size: 13.5px; font-weight: 650; overflow-wrap: anywhere; }
  .skill-row .desc { font-size: 12px; color: var(--ink-secondary); line-height: 1.45; overflow-wrap: anywhere; }
  .skill-row .meta { font-size: 11px; color: var(--ink-tertiary); margin-top: 2px; }
  .library-note {
    font-size: 11.5px; color: var(--ink-tertiary); line-height: 1.6;
    margin: 6px 0 0; white-space: pre-line;
  }
  .skills-detail { min-width: 0; display: grid; gap: 14px; }
  .detail-head {
    display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap;
  }
  .detail-head h2 { font-size: 20px; }
  .skill-id { font-family: var(--mono); font-size: 11.5px; color: var(--ink-tertiary); margin-top: 4px; }
  .guide-text {
    margin: 0; padding: 14px 16px; border-radius: 12px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.06);
    font: inherit; font-size: 13px; line-height: 1.75; white-space: pre-wrap; word-break: break-word;
  }
  .record-list { display: grid; gap: 10px; }
  .record-card {
    padding: 14px 16px; border-radius: 12px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065); display: grid; gap: 6px;
  }
  .record-card p { margin: 0; font-size: 13px; line-height: 1.65; color: var(--ink); word-break: break-word; }
  .record-label { font-size: 11px; font-weight: 620; color: var(--accent); }
  .record-meta { font-size: 11.5px; color: var(--ink-tertiary); word-break: break-word; }
  .pagination { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--ink-secondary); }
  .transfer-box {
    padding: 16px 18px; border-radius: 14px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.22); display: grid; gap: 10px;
  }
  .transfer-dl {
    display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 18px; margin: 0; font-size: 12.5px;
  }
  .transfer-dl dt { color: var(--ink-tertiary); }
  .transfer-dl dd { margin: 0; font-weight: 560; word-break: break-word; }
  .meta-row { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--ink-tertiary); }
  .version-note {
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    padding: 10px 14px; border-radius: 12px; background: var(--warn-bg); color: var(--warn); font-size: 12.5px; font-weight: 580;
  }
  @media (hover: hover) and (pointer: fine) {
    .skill-row:hover { background: #f2f7fd; border-color: rgba(44, 109, 178, 0.25); }
  }
  @media (max-width: 780px) {
    .skills-layout { grid-template-columns: 1fr; }
    .skills-aside { border-right: 0; border-bottom: 1px solid rgba(23, 43, 70, 0.08); padding-right: 0; padding-bottom: 16px; }
  }
  `

  const headControlsHtml = `
    <button type="button" class="btn btn-ghost" id="skills-refresh">刷新</button>
    <button type="button" class="btn btn-primary" id="skills-import-btn"${readOnly ? ' disabled' : ''}>导入技能</button>
    <input type="file" id="skills-file-input" accept=".json,application/json" hidden aria-label="导入技能 JSON 文件"/>
  `

  const bodyHtml = `
  <div id="skills-disabled-banner" class="info-banner" role="status" hidden>技能工具已关闭；仍可查看已有内容。</div>
  <div id="skills-notice" class="info-banner" role="status" hidden></div>

  <section id="skills-transfer-box" class="card transfer-box" aria-label="检查导入内容" hidden>
    <div class="card-head" style="margin-bottom:4px">
      <h2>检查导入内容</h2>
      <span class="pill" id="transfer-file-name">—</span>
    </div>
    <dl class="transfer-dl" id="transfer-dl"></dl>
    <p class="lead" style="margin:0;font-size:12px">JSON 文件包含指南、学习经验和完整版本历史。相同 ID 的技能不会被覆盖。</p>
    <div class="head-controls">
      <button type="button" class="btn btn-primary btn-compact" id="transfer-confirm">确认导入</button>
      <button type="button" class="btn btn-ghost btn-compact" id="transfer-cancel">取消</button>
    </div>
  </section>

  <section class="card section-main" aria-label="技能库">
    <div class="skills-layout">
      <aside class="skills-aside">
        <div class="aside-title">
          <span>技能目录</span>
          <span id="skills-total-count">—</span>
        </div>
        <div id="skills-list-error" class="error-banner" role="alert" hidden></div>
        <div class="skills-list" id="skills-list"><div class="empty-state">正在读取技能…</div></div>
        <div class="pagination" id="skills-list-pager" hidden>
          <button type="button" class="btn btn-ghost btn-compact" id="skills-list-prev">上一页</button>
          <button type="button" class="btn btn-ghost btn-compact" id="skills-list-next">下一页</button>
        </div>
        <p class="library-note">技能来自大肥鱼自己的积累。
阅读方法不等于已经执行，
记录经验不代表已经验证。</p>
      </aside>

      <div class="skills-detail" id="skills-detail-pane">
        <div class="empty-state" id="skills-empty-select">从左侧选择一个技能查看详情</div>
        <div id="skills-selected-view" hidden>
          <div class="detail-head">
            <div>
              <h2 id="skill-title">—</h2>
              <p class="lead" id="skill-desc" style="margin-top:4px"></p>
              <div class="skill-id" id="skill-id-label"></div>
            </div>
            <button type="button" class="btn btn-ghost btn-compact" id="skills-export-btn">导出技能</button>
          </div>

          <div class="tabs-seg" role="tablist" aria-label="技能详情" style="margin:14px 0">
            <button type="button" class="tab-btn" role="tab" data-tab="guide" aria-selected="true">使用指南</button>
            <button type="button" class="tab-btn" role="tab" data-tab="experiences" aria-selected="false">学习经验</button>
            <button type="button" class="tab-btn" role="tab" data-tab="history" aria-selected="false">版本历史</button>
          </div>

          <div id="skill-version-note" class="version-note" hidden>
            <span id="skill-version-note-text">正在查看历史版本</span>
            <button type="button" class="btn btn-ghost btn-compact" id="skill-back-latest">回到最新版</button>
          </div>

          <div id="skill-detail-error" class="error-banner" role="alert" hidden></div>
          <div class="meta-row" id="skill-detail-meta" style="margin-bottom:10px"></div>
          <div id="skill-detail-body"></div>
          <div class="pagination" id="skill-detail-pager" style="margin-top:12px" hidden>
            <span id="skill-detail-range"></span>
            <button type="button" class="btn btn-ghost btn-compact" id="skill-detail-prev">上一页</button>
            <button type="button" class="btn btn-ghost btn-compact" id="skill-detail-next">下一页</button>
          </div>
        </div>
      </div>
    </div>
  </section>`

  const inlineScript = `
  var SKILLS_URL = ${safeJsonScript(ROUTES.skills)}
  var ACTION_NAMES = {
    create: '新建版本', seed: '内置初始', record: '记录经验', revise: '修订指南', rollback: '恢复版本'
  }
  var state = {
    listOffset: 0,
    listData: null,
    selectedId: '',
    preferredId: '',
    tab: 'guide',
    detailOffset: 0,
    revision: undefined,
    detailData: null,
    pendingTransfer: null,
    listAbort: null,
    detailAbort: null,
  }

  function showNotice(msg) {
    var box = document.getElementById('skills-notice')
    if (!box) return
    box.textContent = msg || ''
    box.hidden = !msg
  }

  async function requestSkills(params, signal, postBody) {
    var url = SKILLS_URL + (postBody ? '' : '?' + new URLSearchParams(params))
    var res = await fetch(url, {
      method: postBody ? 'POST' : 'GET',
      cache: 'no-store',
      signal: signal,
      headers: postBody ? { 'content-type': 'application/json' } : undefined,
      body: postBody ? JSON.stringify(postBody) : undefined,
    })
    var payload = null
    try { payload = await res.json() } catch (_) { payload = null }
    if (!res.ok || !payload || payload.ok !== true || !payload.data) {
      var code = extractErrorCode(payload)
      var msg = code === 'CONFLICT'
        ? '相同 ID 的技能已存在，未覆盖任何内容。'
        : code === 'CORRUPT_STATE' || code === 'UNSAFE_PATH'
          ? '技能数据或路径异常，未重置内容，请检查存储。'
          : code === 'INVALID_ARGUMENT' || code === 'INVALID_ARCHIVE' || code === 'LIMIT_EXCEEDED'
            ? '文件不是有效的技能 JSON，或内容超过限制。'
            : describeHttpError(res.status, payload, '技能服务暂不可用')
      var err = new Error(msg)
      err.status = res.status
      err.code = code
      throw err
    }
    return payload
  }

  async function fetchHistoryPage(skillId, offset, signal) {
    var first = await requestSkills({ action: 'history', skillId: skillId, offset: 0, limit: 50 }, signal)
    var data = first.data
    var items = Array.isArray(data.items) ? data.items.slice() : []
    if (data.nextOffset !== null && data.nextOffset !== undefined) {
      var rest = await requestSkills({ action: 'history', skillId: skillId, offset: data.nextOffset, limit: 50 }, signal)
      if (rest.data && Array.isArray(rest.data.items)) items = items.concat(rest.data.items)
    }
    var reversed = items.slice().reverse()
    return {
      revision: data.revision,
      total: reversed.length,
      offset: offset,
      limit: 10,
      nextOffset: offset + 10 < reversed.length ? offset + 10 : null,
      items: reversed.slice(offset, offset + 10),
    }
  }

  function renderList() {
    var listEl = document.getElementById('skills-list')
    var pager = document.getElementById('skills-list-pager')
    var countEl = document.getElementById('skills-total-count')
    var items = state.listData && Array.isArray(state.listData.items) ? state.listData.items : []
    var total = state.listData && typeof state.listData.total === 'number' ? state.listData.total : 0
    countEl.textContent = state.listData ? (total + ' 个技能') : '—'
    if (!state.listData) {
      pager.hidden = true
      return
    }
    if (!items.length) {
      listEl.innerHTML = '<div class="empty-state"><strong>还没有可用技能</strong><span>大肥鱼记录方法或导入技能 JSON 后会出现在这里。</span></div>'
      pager.hidden = true
      return
    }
    listEl.innerHTML = items.map(function (item) {
      var active = item.skillId === state.selectedId
      return '<button type="button" class="skill-row" data-skill-id="' + esc(item.skillId) + '" aria-pressed="' + (active ? 'true' : 'false') + '">'
        + '<strong>' + esc(item.title || item.skillId) + '</strong>'
        + '<span class="desc">' + esc(item.description || '') + '</span>'
        + '<span class="meta">版本 ' + esc(item.revision) + ' · ' + esc(item.experienceCount || 0) + ' 条经验</span>'
        + '</button>'
    }).join('')
    var hasPrev = state.listOffset > 0
    var hasNext = state.listData.nextOffset !== null && state.listData.nextOffset !== undefined
    pager.hidden = !hasPrev && !hasNext
    document.getElementById('skills-list-prev').disabled = !hasPrev
    document.getElementById('skills-list-next').disabled = !hasNext
  }

  function renderSelectedHeader() {
    var items = state.listData && Array.isArray(state.listData.items) ? state.listData.items : []
    var skill = items.find(function (s) { return s.skillId === state.selectedId })
    var emptyEl = document.getElementById('skills-empty-select')
    var viewEl = document.getElementById('skills-selected-view')
    if (!state.selectedId) {
      emptyEl.hidden = false
      viewEl.hidden = true
      return
    }
    emptyEl.hidden = true
    viewEl.hidden = false
    document.getElementById('skill-title').textContent = skill ? (skill.title || skill.skillId) : state.selectedId
    document.getElementById('skill-desc').textContent = skill ? (skill.description || '') : ''
    document.getElementById('skill-id-label').textContent = state.selectedId

    document.querySelectorAll('#skills-selected-view .tab-btn').forEach(function (btn) {
      btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === state.tab ? 'true' : 'false')
    })
    var vNote = document.getElementById('skill-version-note')
    if (state.revision) {
      document.getElementById('skill-version-note-text').textContent = '正在查看历史版本 ' + state.revision
      vNote.hidden = false
    } else {
      vNote.hidden = true
    }
  }

  function renderDetail() {
    renderSelectedHeader()
    var bodyEl = document.getElementById('skill-detail-body')
    var metaEl = document.getElementById('skill-detail-meta')
    var pager = document.getElementById('skill-detail-pager')
    var d = state.detailData
    if (!state.selectedId || !d) {
      pager.hidden = true
      return
    }
    var rightMeta = state.tab === 'guide'
      ? '指南正文'
      : String(d.total || 0) + (state.tab === 'history' ? ' 个版本' : ' 条观察记录')
    metaEl.innerHTML = '<span>' + (state.tab === 'history' ? '完整修订记录' : ('版本 ' + esc(d.revision) + (state.revision ? '' : ' · 当前版本'))) + '</span><span>' + esc(rightMeta) + '</span>'

    if (state.tab === 'guide') {
      bodyEl.innerHTML = '<pre class="guide-text">' + esc(d.content || '') + '</pre>'
    } else if (state.tab === 'experiences') {
      var exps = Array.isArray(d.items) ? d.items : []
      bodyEl.innerHTML = exps.length
        ? '<div class="record-list">' + exps.map(function (item) {
            var refs = Array.isArray(item.evidenceRefs) && item.evidenceRefs.length ? item.evidenceRefs.join('; ') : '未记录来源'
            return '<article class="record-card">'
              + '<div class="record-label">观察记录 · 不代表已验证</div>'
              + '<p>' + esc(item.claim) + '</p>'
              + '<div class="record-meta">来源：' + esc(refs) + '</div>'
              + '<div class="record-meta">' + esc(fmtDate(item.createdAt)) + '</div>'
              + '</article>'
          }).join('') + '</div>'
        : '<div class="empty-state"><strong>还没有学习经验</strong><span>大肥鱼记录新的观察后，会显示在这里。</span></div>'
    } else {
      var hist = Array.isArray(d.items) ? d.items : []
      bodyEl.innerHTML = hist.length
        ? '<div class="record-list">' + hist.map(function (item) {
            var label = ACTION_NAMES[item.action] || item.action
            var reason = item.action === 'seed' ? '内置初始版本' : (item.reason || '—')
            return '<article class="record-card">'
              + '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">'
              + '<strong>版本 ' + esc(item.revision) + ' · ' + esc(label) + '</strong>'
              + '<button type="button" class="btn btn-ghost btn-compact" data-view-rev="' + esc(item.revision) + '">查看此版</button>'
              + '</div>'
              + '<p>' + esc(reason) + '</p>'
              + '<div class="record-meta">' + esc(fmtDate(item.createdAt)) + '</div>'
              + '</article>'
          }).join('') + '</div>'
        : '<div class="empty-state">还没有版本记录。</div>'
    }

    var total = typeof d.total === 'number' ? d.total : 0
    var offset = typeof d.offset === 'number' ? d.offset : 0
    var limit = typeof d.limit === 'number' ? d.limit : 10
    var hasPrev = offset > 0
    var hasNext = d.nextOffset !== null && d.nextOffset !== undefined
    pager.hidden = !hasPrev && !hasNext
    if (!pager.hidden) {
      document.getElementById('skill-detail-range').textContent = '分页显示 · ' + (total ? (offset + 1) : 0) + '–' + Math.min(offset + limit, total) + ' / ' + total
      document.getElementById('skill-detail-prev').disabled = !hasPrev
      document.getElementById('skill-detail-next').disabled = !hasNext
    }
  }

  async function loadList(notify) {
    if (state.listAbort) state.listAbort.abort()
    var controller = new AbortController()
    state.listAbort = controller
    var listErrEl = document.getElementById('skills-list-error')
    listErrEl.hidden = true
    try {
      var payload = await requestSkills({ action: 'list', offset: state.listOffset, limit: 10 }, controller.signal)
      setGlobalError('')
      document.getElementById('skills-disabled-banner').hidden = payload.enabled !== false
      var data = payload.data
      var items = Array.isArray(data.items) ? data.items : []
      if (state.preferredId && !items.some(function (s) { return s.skillId === state.preferredId }) && Number.isSafeInteger(data.nextOffset) && data.nextOffset > state.listOffset) {
        state.listOffset = data.nextOffset
        return loadList(notify)
      }
      state.listData = data
      var pref = state.preferredId
      state.preferredId = ''
      if (pref && items.some(function (s) { return s.skillId === pref })) {
        state.selectedId = pref
      } else if (!items.some(function (s) { return s.skillId === state.selectedId })) {
        state.selectedId = items[0] ? items[0].skillId : ''
      }
      renderList()
      await loadDetail()
      if (notify) showToast('技能列表已刷新')
    } catch (error) {
      if (error.name === 'AbortError') return
      state.listData = null
      state.selectedId = ''
      setGlobalError(error.message || '读取技能失败')
      listErrEl.textContent = error.message || '读取技能失败'
      listErrEl.hidden = false
      document.getElementById('skills-list').innerHTML = ''
      renderList()
      renderSelectedHeader()
    }
  }

  async function loadDetail() {
    renderSelectedHeader()
    var errEl = document.getElementById('skill-detail-error')
    var bodyEl = document.getElementById('skill-detail-body')
    errEl.hidden = true
    if (!state.selectedId) {
      state.detailData = null
      renderDetail()
      return
    }
    if (state.detailAbort) state.detailAbort.abort()
    var controller = new AbortController()
    state.detailAbort = controller
    bodyEl.innerHTML = '<div class="empty-state">正在读取技能详情…</div>'
    try {
      var data
      if (state.tab === 'history') {
        data = await fetchHistoryPage(state.selectedId, state.detailOffset, controller.signal)
      } else {
        var params = {
          action: 'read',
          skillId: state.selectedId,
          section: state.tab,
          offset: state.detailOffset,
          limit: state.tab === 'guide' ? 8000 : 10,
        }
        if (state.revision) params.revision = state.revision
        var payload = await requestSkills(params, controller.signal)
        data = payload.data
      }
      state.detailData = data
      renderDetail()
    } catch (error) {
      if (error.name === 'AbortError') return
      state.detailData = null
      errEl.textContent = error.message || '读取技能详情失败'
      errEl.hidden = false
      bodyEl.innerHTML = ''
      document.getElementById('skill-detail-pager').hidden = true
    }
  }

  function renderTransferBox() {
    var box = document.getElementById('skills-transfer-box')
    if (!state.pendingTransfer) {
      box.hidden = true
      return
    }
    var tr = state.pendingTransfer
    document.getElementById('transfer-file-name').textContent = tr.name
    document.getElementById('transfer-dl').innerHTML =
      '<dt>技能名称</dt><dd>' + esc(tr.archive.title) + '</dd>'
      + '<dt>技能 ID</dt><dd>' + esc(tr.archive.skillId) + '</dd>'
      + '<dt>历史版本数</dt><dd>' + esc(tr.archive.snapshots.length) + '</dd>'
      + '<dt>当前经验数</dt><dd>' + esc(tr.experienceCount) + '</dd>'
    document.getElementById('transfer-confirm').disabled = HOST_MODE.readOnly
    box.hidden = false
  }

  document.getElementById('skills-refresh').addEventListener('click', function () {
    loadList(true)
  })
  document.getElementById('skills-list').addEventListener('click', function (event) {
    var row = event.target.closest('[data-skill-id]')
    if (!row) return
    var nextId = row.getAttribute('data-skill-id')
    if (!nextId) return
    state.selectedId = nextId
    state.tab = 'guide'
    state.detailOffset = 0
    state.revision = undefined
    renderList()
    loadDetail()
  })
  document.getElementById('skills-list-prev').addEventListener('click', function () {
    state.listOffset = Math.max(0, state.listOffset - 10)
    loadList(false)
  })
  document.getElementById('skills-list-next').addEventListener('click', function () {
    if (state.listData && state.listData.nextOffset !== null) {
      state.listOffset = state.listData.nextOffset
      loadList(false)
    }
  })
  document.querySelectorAll('#skills-selected-view .tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.tab = btn.getAttribute('data-tab')
      state.detailOffset = 0
      state.revision = undefined
      loadDetail()
    })
  })
  document.getElementById('skill-detail-body').addEventListener('click', function (event) {
    var btn = event.target.closest('[data-view-rev]')
    if (!btn) return
    var rev = Number(btn.getAttribute('data-view-rev'))
    if (!Number.isSafeInteger(rev)) return
    state.tab = 'guide'
    state.detailOffset = 0
    state.revision = rev
    loadDetail()
  })
  document.getElementById('skill-back-latest').addEventListener('click', function () {
    state.detailOffset = 0
    state.revision = undefined
    loadDetail()
  })
  document.getElementById('skill-detail-prev').addEventListener('click', function () {
    if (!state.detailData) return
    state.detailOffset = Math.max(0, state.detailData.offset - state.detailData.limit)
    loadDetail()
  })
  document.getElementById('skill-detail-next').addEventListener('click', function () {
    if (state.detailData && state.detailData.nextOffset !== null) {
      state.detailOffset = state.detailData.nextOffset
      loadDetail()
    }
  })
  document.getElementById('skills-export-btn').addEventListener('click', async function () {
    if (!state.selectedId) return
    showNotice('')
    try {
      var payload = await requestSkills({ action: 'export', skillId: state.selectedId })
      var url = URL.createObjectURL(new Blob([JSON.stringify(payload.data, null, 2)], { type: 'application/json' }))
      var a = document.createElement('a')
      a.href = url
      a.download = state.selectedId + '.skill.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      showNotice('已生成下载文件。导出包含全部历史，请留意其中的私人信息。')
      showToast('已导出技能')
    } catch (error) {
      setGlobalError(error.message || '导出技能失败')
    }
  })
  document.getElementById('skills-import-btn').addEventListener('click', function () {
    if (HOST_MODE.readOnly) return
    document.getElementById('skills-file-input').click()
  })
  document.getElementById('skills-file-input').addEventListener('change', async function (event) {
    var file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file) return
    showNotice('')
    setGlobalError('')
    try {
      if (file.size > 1048576) throw new Error('文件不能超过 1 MiB。')
      var archive
      try { archive = JSON.parse(await file.text()) } catch (_) { throw new Error('文件不是有效的技能 JSON。') }
      if (!archive || typeof archive.title !== 'string' || typeof archive.skillId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(archive.skillId) || !Array.isArray(archive.snapshots) || !archive.snapshots.length) {
        throw new Error('文件不是有效的技能 JSON，或内容超过限制。')
      }
      var latest = archive.snapshots[archive.snapshots.length - 1]
      if (archive.format !== 1 || !latest || !Array.isArray(latest.experiences)) {
        throw new Error('文件不是有效的技能 JSON，或内容超过限制。')
      }
      state.pendingTransfer = { archive: archive, name: file.name, experienceCount: latest.experiences.length }
      renderTransferBox()
    } catch (error) {
      state.pendingTransfer = null
      renderTransferBox()
      setGlobalError(error.message || '技能文件校验失败')
    }
  })
  document.getElementById('transfer-cancel').addEventListener('click', function () {
    state.pendingTransfer = null
    renderTransferBox()
  })
  document.getElementById('transfer-confirm').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || !state.pendingTransfer) return
    var btn = document.getElementById('transfer-confirm')
    btn.disabled = true
    setGlobalError('')
    try {
      var payload = await requestSkills(null, undefined, { action: 'import', archive: state.pendingTransfer.archive })
      state.preferredId = payload.data.skillId
      state.selectedId = payload.data.skillId
      state.pendingTransfer = null
      state.listOffset = 0
      state.tab = 'guide'
      state.detailOffset = 0
      state.revision = undefined
      renderTransferBox()
      showNotice('技能已导入并打开。')
      showToast('技能已导入')
      await loadList(false)
    } catch (error) {
      setGlobalError(error.message || '导入技能失败')
    } finally {
      btn.disabled = HOST_MODE.readOnly
    }
  })

  loadList(false)
  `

  return renderPageShell({
    activeNav: 'skills',
    title: '技能',
    eyebrow: 'Fish Skills Library',
    heading: '鱼鱼的技能',
    lead: '查看大肥鱼积累的技能指南、学习经验与版本历史，或导入/导出技能 JSON 存档。',
    headControlsHtml,
    bodyHtml,
    extraCss,
    inlineScript,
    notice,
    hostMode,
  })
}

export function settingsPageHtml({ notice, hostMode }) {
  const readOnly = Boolean(hostMode?.readOnly)
  const extraCss = `
  .switches-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px;
  }
  .switch-card {
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 14px 16px; border-radius: 14px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
  }
  .switch-copy { display: grid; gap: 3px; min-width: 0; }
  .switch-copy strong { font-size: 13.5px; font-weight: 640; color: var(--ink); }
  .switch-copy span { font-size: 12px; color: var(--ink-secondary); line-height: 1.45; }
  .switch-btn {
    position: relative; flex: none; width: 44px; height: 26px; padding: 0;
    border: 0; border-radius: 999px; background: rgba(23, 43, 70, 0.18); cursor: pointer;
    transition: background-color 180ms var(--ease-out), transform 140ms var(--ease-out);
  }
  .switch-btn::after {
    content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px;
    border-radius: 50%; background: #ffffff;
    box-shadow: 0 1px 3px rgba(15, 30, 52, 0.22);
    transition: transform 180ms var(--ease-out);
  }
  .switch-btn[aria-checked="true"] { background: #2bb673; }
  .switch-btn[aria-checked="true"]::after { transform: translateX(18px); }
  .switch-btn:active:not(:disabled) { transform: scale(0.95); }
  .switch-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .switch-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .tabs-header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding-bottom: 14px; border-bottom: 1px solid rgba(23, 43, 70, 0.07); margin-bottom: 18px;
  }
  .voice-current-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 14px 16px; border-radius: 14px; background: #eef5ff;
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.16); margin-bottom: 16px;
  }
  .voice-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .provider-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .provider-card {
    width: 100%; text-align: left; padding: 14px; border-radius: 13px;
    border: 1px solid rgba(23, 43, 70, 0.10); background: var(--surface-subtle);
    color: var(--ink); font: inherit; cursor: pointer; display: grid; gap: 5px;
    transition: transform 150ms var(--ease-out), border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
  }
  .provider-card.is-selected {
    background: #ffffff; border-color: var(--accent);
    box-shadow: 0 0 0 2px rgba(44, 109, 178, 0.14);
  }
  .provider-card:active:not(:disabled) { transform: scale(0.985); }
  .provider-card:disabled { opacity: 0.55; cursor: not-allowed; }
  .provider-card strong { font-size: 13.5px; }
  .provider-card span { font-size: 11.5px; color: var(--ink-secondary); line-height: 1.45; }
  .form-stack { display: grid; gap: 12px; align-content: start; }
  .field { display: grid; gap: 5px; }
  .field label { font-size: 12px; font-weight: 620; color: var(--ink-secondary); }
  .field-hint { font-size: 11.5px; color: var(--ink-tertiary); line-height: 1.5; margin: 0; }
  .voice-catalog-box {
    max-height: 240px; overflow: auto; display: grid; gap: 8px; padding: 2px;
  }
  .voice-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 12px; border-radius: 11px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
  }
  .voice-row.is-chosen { background: #eef5ff; box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.30); }
  .voice-savebar {
    margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(23, 43, 70, 0.07);
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  }
  .transfer-counts { display: flex; gap: 10px; flex-wrap: wrap; }
  .transfer-chip {
    padding: 8px 12px; border-radius: 10px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065); font-size: 12px; color: var(--ink-secondary);
  }
  @media (hover: hover) and (pointer: fine) {
    .provider-card:hover:not(:disabled) { border-color: rgba(44, 109, 178, 0.35); background: #f4f8fd; }
  }
  @media (max-width: 780px) {
    .voice-grid-2, .provider-cards { grid-template-columns: 1fr; }
  }
  `

  const headControlsHtml = `<button type="button" class="btn btn-ghost" id="settings-refresh">刷新</button>`

  const bodyHtml = `
  <section class="card section-main" aria-label="通用开关">
    <div class="card-head">
      <div>
        <h2>通用开关</h2>
        <p class="lead" style="margin-top:3px;font-size:12.5px">控制大肥鱼各项能力的启用状态，修改立即写入 config.json。</p>
      </div>
      <span class="pill" id="config-status-pill">正在读取配置…</span>
    </div>
    <div id="config-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
    <div class="switches-grid" id="config-switches"></div>
  </section>

  <section class="card section-sub" aria-label="详细设置">
    <div class="tabs-header">
      <div class="tabs-seg" role="tablist" aria-label="设置分类">
        <button type="button" class="tab-btn" role="tab" id="tab-btn-voice" data-tab="voice" aria-controls="panel-voice" aria-selected="true">语音设置</button>
        <button type="button" class="tab-btn" role="tab" id="tab-btn-schedule" data-tab="schedule" aria-controls="panel-schedule" aria-selected="false">鱼鱼的日程</button>
        <button type="button" class="tab-btn" role="tab" id="tab-btn-transfer" data-tab="transfer" aria-controls="panel-transfer" aria-selected="false">资料导入 / 导出</button>
      </div>
      <span class="pill is-muted" id="settings-tab-hint">语音 · 日程 · 迁移</span>
    </div>

    <!-- Tab 1: 语音设置 -->
    <div id="panel-voice" role="tabpanel" aria-labelledby="tab-btn-voice">
      <div id="voice-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
      <div id="voice-notice" class="info-banner" role="status" hidden style="margin-bottom:12px"></div>
      <div id="voice-loading" class="empty-state">正在读取语音设置…</div>
      <div id="voice-content" hidden>
        <div class="voice-current-banner">
          <div>
            <strong id="voice-current-title">当前语音服务：—</strong>
            <div class="field-hint" id="voice-current-meta">正在读取能力…</div>
          </div>
          <span class="pill" id="voice-cred-pill">待确认</span>
        </div>

        <div class="voice-grid-2">
          <div class="form-stack">
            <h3>提供方预设</h3>
            <div class="provider-cards">
              <button type="button" class="provider-card" data-provider="aliyun-qwen-tts">
                <strong>阿里云百炼</strong>
                <span>连接已配置的阿里云百炼语音服务，支持边生成边播放。</span>
              </button>
              <button type="button" class="provider-card" data-provider="windows-system-speech">
                <strong>本机系统语音</strong>
                <span>使用本机系统语音（Windows 客户端可用，其他平台作备选）。</span>
              </button>
            </div>

            <div id="voice-aliyun-fields" class="form-stack">
              <div class="voice-grid-2">
                <div class="field">
                  <label for="voice-model">云端音色模型</label>
                  <select id="voice-model">
                    <option value="qwen-audio-3.1-tts-flash">轻快自然（qwen-audio-3.1-tts-flash）</option>
                    <option value="qwen-audio-3.1-tts-plus">细腻表现（qwen-audio-3.1-tts-plus）</option>
                  </select>
                </div>
                <div class="field">
                  <label for="voice-region">服务区域</label>
                  <select id="voice-region">
                    <option value="cn-beijing">中国（北京）</option>
                    <option value="ap-southeast-1">新加坡</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="voice-workspace">阿里云业务空间 ID</label>
                <input type="text" id="voice-workspace" maxlength="128" autocomplete="off" placeholder="例如：llm-xxxxxx"/>
                <p class="field-hint">凭证由 Host 环境提供（DASHSCOPE_API_KEY），请勿在此输入密钥。</p>
              </div>
            </div>

            <div class="field">
              <label for="voice-rate">语速（<span id="voice-rate-val">0</span>）</label>
              <input type="range" id="voice-rate" min="-10" max="10" step="1" value="0"/>
            </div>
          </div>

          <div class="form-stack">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <h3>音色与试听</h3>
              <button type="button" class="btn btn-ghost btn-compact" id="voice-catalog-refresh">刷新音色</button>
            </div>
            <div class="field">
              <label for="voice-manual-id">音色 ID</label>
              <input type="text" id="voice-manual-id" maxlength="200" autocomplete="off" placeholder="从下方目录选用或手动输入音色 ID"/>
            </div>
            <div class="field">
              <label for="voice-search">搜索音色</label>
              <input type="search" id="voice-search" placeholder="搜索音色名称、ID 或语言"/>
            </div>
            <div class="voice-catalog-box" id="voice-catalog-list"></div>
            <div class="field" id="voice-preview-box">
              <label for="voice-preview-text">试听内容</label>
              <textarea id="voice-preview-text" maxlength="120" placeholder="输入一小段文字试听当前音色"></textarea>
              <div class="head-controls">
                <button type="button" class="btn btn-ghost btn-compact" id="voice-preview-btn">生成试听</button>
                <span class="field-hint" id="voice-preview-status">仅在点击后生成试听。</span>
              </div>
            </div>
          </div>
        </div>

        <div class="voice-savebar">
          <span class="field-hint" id="voice-dirty-note">设置已同步</span>
          <div class="head-controls">
            <button type="button" class="btn btn-ghost btn-compact" id="voice-check-btn">检查本地配置</button>
            <button type="button" class="btn btn-primary" id="voice-save-btn"${readOnly ? ' disabled' : ''}>保存语音设置</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Tab 2: 鱼鱼的日程 -->
    <div id="panel-schedule" role="tabpanel" aria-labelledby="tab-btn-schedule" hidden>
      <div class="card-head">
        <div>
          <h3>只读查看内部日程</h3>
          <p class="field-hint">到点会投递到桌面会话；改日程请跟鱼鱼说，让它用 fish_schedule 调整。</p>
        </div>
        <div class="head-controls">
          <button type="button" class="btn btn-ghost btn-compact" id="settings-schedule-refresh">刷新</button>
          <a class="btn btn-ghost btn-compact" href="${escapeHtml(DESKTOP.routes.schedulePage)}">打开独立日程页</a>
        </div>
      </div>
      <div id="settings-schedule-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
      <div id="settings-schedule-list"><div class="empty-state">正在读取日程…</div></div>
    </div>

    <!-- Tab 3: 资料导入 / 导出 -->
    <div id="panel-transfer" role="tabpanel" aria-labelledby="tab-btn-transfer" hidden>
      <div class="form-stack">
        <div>
          <h3>资料导入 / 导出</h3>
          <p class="lead" style="margin-top:4px;font-size:12.5px">在另一台电脑上继续保留大肥鱼的养成资料。</p>
        </div>
        <div class="info-banner" role="note">
          包含：身份与人格、钱包与账本、日记、活动技能库、通用偏好，以及已经整理好的记忆。<br/>
          不包含：聊天、工作区、事件记忆、本机会话索引、社交连接和定时任务。资料含私人数据请妥善保管。
        </div>
        <div id="migration-status-note" class="field-hint"></div>
        <div id="migration-error" class="error-banner" role="alert" hidden></div>
        <div id="migration-notice" class="info-banner" role="status" hidden></div>

        <div class="head-controls">
          <button type="button" class="btn btn-primary" id="migration-export-btn"${readOnly ? ' disabled' : ''}>导出资料</button>
          <button type="button" class="btn btn-ghost" id="migration-import-btn"${readOnly ? ' disabled' : ''}>导入资料（.fishpack）</button>
          <button type="button" class="btn btn-ghost btn-compact" id="migration-status-btn">检查迁移状态</button>
          <input type="file" id="migration-file-input" accept=".fishpack,application/zip" hidden aria-label="选择 .fishpack 文件"/>
        </div>

        <div id="migration-preview-card" class="card" style="background:var(--surface-subtle);box-shadow:inset 0 0 0 1px rgba(44,109,178,0.22)" hidden>
          <div class="card-head" style="margin-bottom:10px">
            <h3 id="migration-preview-title">资料包预览</h3>
            <span class="pill" id="migration-preview-bytes">—</span>
          </div>
          <div class="transfer-counts" id="migration-preview-counts"></div>
          <p class="field-hint" id="migration-preview-warnings" style="margin-top:10px"></p>
          <div id="migration-replace-warn" class="readonly-banner" style="margin-top:10px" hidden>
            导入会替换已整理的记忆和其他纳入迁移的资料。现有资料会先备份；本机会话索引保持不变。
          </div>
          <div class="head-controls" style="margin-top:12px">
            <button type="button" class="btn btn-primary" id="migration-download-btn" hidden>下载资料包</button>
            <button type="button" class="btn btn-primary" id="migration-commit-btn" hidden${readOnly ? ' disabled' : ''}>确认替换</button>
            <button type="button" class="btn btn-ghost" id="migration-cancel-btn" hidden>取消</button>
          </div>
        </div>
      </div>
    </div>
  </section>`

  const inlineScript = `
  var CONFIG_URL = ${safeJsonScript(ROUTES.config)}
  var VOICE_SETTINGS_URL = ${safeJsonScript(ROUTES.voiceSettings)}
  var VOICE_CAPABILITIES_URL = ${safeJsonScript(ROUTES.voiceCapabilities)}
  var VOICE_PREVIEW_URL = ${safeJsonScript(ROUTES.voicePreview)}
  var SCHEDULE_URL = ${safeJsonScript(ROUTES.schedule)}
  var MIGRATION_EXPORT_URL = ${safeJsonScript(ROUTES.migrationExport)}
  var MIGRATION_INSPECT_URL = ${safeJsonScript(ROUTES.migrationImportInspect)}
  var MIGRATION_COMMIT_URL = ${safeJsonScript(ROUTES.migrationImportCommit)}
  var MIGRATION_CANCEL_URL = ${safeJsonScript(ROUTES.migrationImportCancel)}
  var MIGRATION_STATUS_URL = ${safeJsonScript(ROUTES.migrationStatus)}
  var MIGRATION_MAX_BYTES = ${safeJsonScript(LIMITS.migrationArchiveBytes)}

  ${SCHEDULE_LIST_CLIENT_JS}

  /* ---------------- 通用开关 ---------------- */
  var SWITCH_ITEMS = [
    { key: 'proactive', title: '主动搭话', desc: '允许大肥鱼在合适时机主动发起问候与消息。' },
    { key: 'eventEngine', title: '事件引擎', desc: '提取对话与行为事件，用于长期记忆与复盘。' },
    { key: 'diary', title: '日记', desc: '允许大肥鱼用工具写下每日心情与日记。' },
    { key: 'skills', title: '技能', desc: '允许大肥鱼阅读、记录与修订技能指南。' },
    { key: 'perception', title: '感知', desc: '采集本机窗口活动摘要，按周期自动过期清理。' },
    { key: 'memory', title: '记忆', desc: '维护活跃会话索引与长期记忆目录。' },
  ]
  var configState = { config: null, revision: '', busyKey: '', unavailable: false }

  function renderConfigSwitches() {
    var container = document.getElementById('config-switches')
    var pill = document.getElementById('config-status-pill')
    if (!configState.config) {
      pill.className = 'pill is-warn'
      pill.textContent = '配置不可用'
      container.innerHTML = SWITCH_ITEMS.map(function (item) {
        return '<div class="switch-card"><div class="switch-copy"><strong>' + esc(item.title) + '</strong><span>' + esc(item.desc) + '</span></div>'
          + '<button type="button" class="switch-btn" role="switch" aria-checked="false" aria-label="' + esc(item.title) + '" disabled></button></div>'
      }).join('')
      return
    }
    pill.className = 'pill is-ok'
    pill.textContent = HOST_MODE.readOnly ? '只读观察' : '已连接 config.json'
    container.innerHTML = SWITCH_ITEMS.map(function (item) {
      var section = configState.config[item.key]
      var on = !section || section.enabled !== false
      var disabled = HOST_MODE.readOnly || Boolean(configState.busyKey)
      return '<div class="switch-card">'
        + '<div class="switch-copy"><strong>' + esc(item.title) + '</strong><span>' + esc(item.desc) + '</span></div>'
        + '<button type="button" class="switch-btn" role="switch" data-config-key="' + esc(item.key) + '" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + esc(item.title) + '"' + (disabled ? ' disabled' : '') + '></button>'
        + '</div>'
    }).join('')
  }

  async function loadConfig() {
    var errEl = document.getElementById('config-error')
    errEl.hidden = true
    try {
      var res = await fetch(CONFIG_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.config) {
        configState.config = null
        errEl.textContent = describeHttpError(res.status, data, '通用开关配置不可用')
        errEl.hidden = false
        renderConfigSwitches()
        return
      }
      configState.config = data.config
      configState.revision = data.configRevision || ''
      renderConfigSwitches()
    } catch (_) {
      configState.config = null
      errEl.textContent = '无法连接通用配置接口（' + CONFIG_URL + '）'
      errEl.hidden = false
      renderConfigSwitches()
    }
  }

  document.getElementById('config-switches').addEventListener('click', async function (event) {
    var btn = event.target.closest('[data-config-key]')
    if (!btn || HOST_MODE.readOnly || configState.busyKey || !configState.config) return
    var key = btn.getAttribute('data-config-key')
    var current = !configState.config[key] || configState.config[key].enabled !== false
    var next = !current
    configState.busyKey = key
    renderConfigSwitches()
    var errEl = document.getElementById('config-error')
    errEl.hidden = true
    try {
      var patch = {}
      patch[key] = { enabled: next }
      var headers = { 'content-type': 'application/json' }
      if (configState.revision) headers['x-config-revision'] = configState.revision
      var res = await fetch(CONFIG_URL, {
        method: 'PUT',
        cache: 'no-store',
        headers: headers,
        body: JSON.stringify(patch),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        errEl.textContent = describeHttpError(res.status, data, '保存开关失败')
        errEl.hidden = false
        if (res.status === 409) await loadConfig()
        return
      }
      configState.config = data.config || configState.config
      configState.revision = data.configRevision || configState.revision
      showToast('已更新配置')
    } catch (_) {
      errEl.textContent = '更新配置请求失败'
      errEl.hidden = false
    } finally {
      configState.busyKey = ''
      renderConfigSwitches()
    }
  })

  /* ---------------- Tabs ---------------- */
  var activeTab = 'voice'
  var tabOrder = ['voice', 'schedule', 'transfer']
  function switchTab(tab) {
    activeTab = tab
    tabOrder.forEach(function (name) {
      var btn = document.getElementById('tab-btn-' + name)
      var panel = document.getElementById('panel-' + name)
      var selected = name === tab
      btn.setAttribute('aria-selected', selected ? 'true' : 'false')
      btn.tabIndex = selected ? 0 : -1
      panel.hidden = !selected
    })
    if (tab === 'schedule') loadSettingsSchedule(false)
    if (tab === 'transfer') loadMigrationStatus()
  }
  tabOrder.forEach(function (name, idx) {
    var btn = document.getElementById('tab-btn-' + name)
    btn.addEventListener('click', function () { switchTab(name) })
    btn.addEventListener('keydown', function (event) {
      var nextIdx
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabOrder.length
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = tabOrder.length - 1
      if (nextIdx !== undefined) {
        event.preventDefault()
        switchTab(tabOrder[nextIdx])
        document.getElementById('tab-btn-' + tabOrder[nextIdx]).focus()
      }
    })
  })

  /* ---------------- 语音设置 ---------------- */
  var voiceState = { settings: null, capabilities: null, draft: null, voices: [], previewAbort: null, busy: false }
  function validWorkspace(id) {
    return /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(String(id || ''))
  }
  function voiceBinding(tts) {
    return {
      providerId: tts.providerId || 'windows-system-speech',
      modelId: tts.modelId || 'qwen-audio-3.1-tts-flash',
      region: tts.region || 'cn-beijing',
      workspaceId: tts.workspaceId || '',
      credentialRef: tts.providerId === 'aliyun-qwen-tts' ? 'DASHSCOPE_API_KEY' : null,
    }
  }
  function isVoiceDirty() {
    if (!voiceState.draft || !voiceState.settings || !voiceState.settings.tts) return false
    var keys = ['providerId', 'modelId', 'region', 'workspaceId', 'voiceId', 'rate']
    return keys.some(function (k) { return (voiceState.draft[k] ?? null) !== (voiceState.settings.tts[k] ?? null) })
  }
  function renderVoiceCatalog() {
    var listEl = document.getElementById('voice-catalog-list')
    var search = (document.getElementById('voice-search').value || '').trim().toLowerCase()
    var filtered = (voiceState.voices || []).filter(function (v) {
      if (!search) return true
      var text = [v.name, v.label, v.voiceId, v.id, v.language, v.description].filter(Boolean).join(' ').toLowerCase()
      return text.indexOf(search) >= 0
    })
    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state" style="padding:16px">暂无可选音色（可直接在上方的「音色 ID」栏输入）。</div>'
      return
    }
    var curVoiceId = voiceState.draft && voiceState.draft.voiceId
    listEl.innerHTML = filtered.map(function (v) {
      var id = v.voiceId || v.id || ''
      var chosen = id && id === curVoiceId
      return '<div class="voice-row' + (chosen ? ' is-chosen' : '') + '">'
        + '<div style="min-width:0">'
        + '<strong style="font-size:12.5px">' + esc(v.name || v.label || id) + '</strong>'
        + (v.language ? ' <span class="pill" style="padding:2px 7px;font-size:10.5px">' + esc(v.language) + '</span>' : '')
        + '<div class="field-hint">' + esc(v.description || id) + '</div>'
        + '</div>'
        + '<button type="button" class="btn btn-ghost btn-compact" data-pick-voice="' + esc(id) + '"' + (HOST_MODE.readOnly || chosen ? ' disabled' : '') + '>' + (chosen ? '已选用' : '选用') + '</button>'
        + '</div>'
    }).join('')
  }
  function renderVoice() {
    if (!voiceState.draft) return
    var d = voiceState.draft
    var s = voiceState.settings || {}
    var cap = (voiceState.capabilities && voiceState.capabilities.synthesis) || {}
    var aliyun = d.providerId === 'aliyun-qwen-tts'
    var savedProvider = s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? '阿里云百炼' : '本机系统语音'
    document.getElementById('voice-current-title').textContent = '当前语音服务：' + savedProvider
    var modeText = s.capabilities && s.capabilities.audioOutput === 'stream' ? '边生成边播放'
      : s.capabilities && s.capabilities.audioOutput === 'complete' ? '生成完成后播放' : '播放方式待确认'
    document.getElementById('voice-current-meta').textContent =
      (s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? ((s.tts.modelId || '') + ' · ' + (s.tts.region || '')) : '本机系统合成') + ' · ' + modeText
    var credReady = Boolean(s.credentialConfigured || cap.credentialConfigured)
    var credPill = document.getElementById('voice-cred-pill')
    credPill.className = 'pill ' + (credReady ? 'is-ok' : 'is-warn')
    credPill.textContent = s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? (credReady ? '语音服务已连接' : '凭证未配置') : '本地备选'

    document.querySelectorAll('.provider-card').forEach(function (card) {
      card.classList.toggle('is-selected', card.getAttribute('data-provider') === d.providerId)
      card.disabled = HOST_MODE.readOnly || voiceState.busy
    })
    document.getElementById('voice-aliyun-fields').hidden = !aliyun
    document.getElementById('voice-model').value = d.modelId || 'qwen-audio-3.1-tts-flash'
    document.getElementById('voice-region').value = d.region || 'cn-beijing'
    document.getElementById('voice-workspace').value = d.workspaceId || ''
    document.getElementById('voice-manual-id').value = d.voiceId || ''
    document.getElementById('voice-rate').value = String(Number.isInteger(d.rate) ? d.rate : 0)
    document.getElementById('voice-rate-val').textContent = String(Number.isInteger(d.rate) ? d.rate : 0)
    ;['voice-model', 'voice-region', 'voice-workspace', 'voice-manual-id', 'voice-rate'].forEach(function (id) {
      document.getElementById(id).disabled = HOST_MODE.readOnly || voiceState.busy
    })
    document.getElementById('voice-save-btn').disabled = HOST_MODE.readOnly || voiceState.busy
    document.getElementById('voice-dirty-note').textContent = isVoiceDirty() ? '草稿尚未保存；保存后将应用到对话回复。' : '语音设置已保存。'
    renderVoiceCatalog()
  }

  async function refreshVoiceCatalog() {
    if (!voiceState.draft) return
    var d = voiceState.draft
    if (d.providerId === 'aliyun-qwen-tts') {
      try {
        var b = voiceBinding(d)
        if (!validWorkspace(d.workspaceId)) b.workspaceId = ''
        var res = await fetch(VOICE_PREVIEW_URL, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'catalog', binding: b }),
        })
        if (res.ok) {
          var payload = await res.json()
          if (payload && payload.ok && payload.data && Array.isArray(payload.data.voices)) {
            voiceState.voices = payload.data.voices
            renderVoiceCatalog()
            return
          }
        }
      } catch (_) {}
    }
    var capVoices = voiceState.capabilities && voiceState.capabilities.synthesis && Array.isArray(voiceState.capabilities.synthesis.voices)
      ? voiceState.capabilities.synthesis.voices
      : []
    voiceState.voices = capVoices
    renderVoiceCatalog()
  }

  async function loadVoice() {
    var loadingEl = document.getElementById('voice-loading')
    var contentEl = document.getElementById('voice-content')
    var errEl = document.getElementById('voice-error')
    errEl.hidden = true
    loadingEl.hidden = false
    contentEl.hidden = true
    try {
      var results = await Promise.all([
        fetch(VOICE_SETTINGS_URL, { cache: 'no-store' }),
        fetch(VOICE_CAPABILITIES_URL, { cache: 'no-store' }).catch(function () { return null }),
      ])
      var sRes = results[0], cRes = results[1]
      var sJson = null
      try { sJson = await sRes.json() } catch (_) { sJson = null }
      if (!sRes.ok || !sJson || sJson.ok !== true || !sJson.data) {
        loadingEl.hidden = true
        errEl.textContent = describeHttpError(sRes.status, sJson, '语音设置暂不可用')
        errEl.hidden = false
        return
      }
      var cJson = null
      if (cRes && cRes.ok) {
        try { cJson = await cRes.json() } catch (_) { cJson = null }
      }
      voiceState.settings = sJson.data
      voiceState.capabilities = cJson && cJson.ok ? cJson : null
      voiceState.draft = JSON.parse(JSON.stringify(sJson.data.tts || {
        providerId: 'windows-system-speech', voiceId: null, rate: 0, credentialRef: null, region: 'cn-beijing', workspaceId: '', modelId: 'qwen-audio-3.1-tts-flash'
      }))
      loadingEl.hidden = true
      contentEl.hidden = false
      renderVoice()
      await refreshVoiceCatalog()
    } catch (_) {
      loadingEl.hidden = true
      errEl.textContent = '无法读取语音设置接口，请确认桌面宿主服务正常。'
      errEl.hidden = false
    }
  }

  document.querySelectorAll('.provider-card').forEach(function (card) {
    card.addEventListener('click', function () {
      if (HOST_MODE.readOnly || !voiceState.draft) return
      var id = card.getAttribute('data-provider')
      if (id === voiceState.draft.providerId) return
      voiceState.draft.providerId = id
      voiceState.draft.voiceId = null
      if (id === 'aliyun-qwen-tts') {
        voiceState.draft.credentialRef = 'DASHSCOPE_API_KEY'
        voiceState.draft.modelId = voiceState.draft.modelId || 'qwen-audio-3.1-tts-flash'
        voiceState.draft.region = voiceState.draft.region || 'cn-beijing'
      } else {
        voiceState.draft.credentialRef = null
      }
      renderVoice()
      refreshVoiceCatalog()
    })
  })
  document.getElementById('voice-model').addEventListener('change', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.modelId = e.target.value
    voiceState.draft.voiceId = null
    renderVoice()
    refreshVoiceCatalog()
  })
  document.getElementById('voice-region').addEventListener('change', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.region = e.target.value
    voiceState.draft.voiceId = null
    renderVoice()
    refreshVoiceCatalog()
  })
  document.getElementById('voice-workspace').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.workspaceId = e.target.value.trim()
    document.getElementById('voice-dirty-note').textContent = isVoiceDirty() ? '草稿尚未保存；保存后将应用到对话回复。' : '语音设置已保存。'
  })
  document.getElementById('voice-manual-id').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.voiceId = e.target.value.trim() || null
    renderVoiceCatalog()
  })
  document.getElementById('voice-rate').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.rate = Number(e.target.value)
    document.getElementById('voice-rate-val').textContent = String(voiceState.draft.rate)
  })
  document.getElementById('voice-search').addEventListener('input', renderVoiceCatalog)
  document.getElementById('voice-catalog-refresh').addEventListener('click', refreshVoiceCatalog)
  document.getElementById('voice-catalog-list').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-pick-voice]')
    if (!btn || HOST_MODE.readOnly || !voiceState.draft) return
    voiceState.draft.voiceId = btn.getAttribute('data-pick-voice')
    renderVoice()
  })
  document.getElementById('voice-check-btn').addEventListener('click', function () {
    var n = document.getElementById('voice-notice')
    if (!voiceState.draft) return
    if (voiceState.draft.providerId === 'aliyun-qwen-tts' && !validWorkspace(voiceState.draft.workspaceId)) {
      n.textContent = '请输入有效的业务空间 ID（3–128 位字母、数字、下划线或连字符）。'
      n.hidden = false
      return
    }
    n.textContent = '本地配置格式校验通过；未向厂商发起网络合成请求。'
    n.hidden = false
  })
  document.getElementById('voice-save-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || !voiceState.draft || voiceState.busy) return
    var errEl = document.getElementById('voice-error')
    var noteEl = document.getElementById('voice-notice')
    errEl.hidden = true
    noteEl.hidden = true
    if (voiceState.draft.providerId === 'aliyun-qwen-tts' && !validWorkspace(voiceState.draft.workspaceId)) {
      errEl.textContent = '请输入有效的业务空间 ID（3–128 位字母、数字、下划线或连字符）。'
      errEl.hidden = false
      return
    }
    voiceState.busy = true
    renderVoice()
    try {
      var payload = Object.assign({}, voiceState.draft, {
        credentialRef: voiceState.draft.providerId === 'aliyun-qwen-tts' ? 'DASHSCOPE_API_KEY' : null,
      })
      var res = await fetch(VOICE_SETTINGS_URL, {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tts: payload }),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        errEl.textContent = describeHttpError(res.status, data, '保存语音设置失败')
        errEl.hidden = false
        return
      }
      voiceState.settings = data.data
      voiceState.draft = JSON.parse(JSON.stringify(data.data.tts || payload))
      noteEl.textContent = '语音设置已保存。'
      noteEl.hidden = false
      showToast('语音设置已保存')
    } catch (_) {
      errEl.textContent = '保存语音设置失败，请重试'
      errEl.hidden = false
    } finally {
      voiceState.busy = false
      renderVoice()
    }
  })

  document.getElementById('voice-preview-btn').addEventListener('click', async function () {
    var statusEl = document.getElementById('voice-preview-status')
    var btn = document.getElementById('voice-preview-btn')
    if (voiceState.previewAbort) {
      voiceState.previewAbort.abort()
      voiceState.previewAbort = null
      btn.textContent = '生成试听'
      statusEl.textContent = '试听已停止。'
      return
    }
    if (!voiceState.draft) return
    var text = (document.getElementById('voice-preview-text').value || '').trim()
    if (!text) { statusEl.textContent = '请先输入试听文字。'; return }
    if (!voiceState.draft.voiceId && voiceState.draft.providerId === 'aliyun-qwen-tts') {
      statusEl.textContent = '请先选择或输入音色 ID。'; return
    }
    var controller = new AbortController()
    voiceState.previewAbort = controller
    btn.textContent = '停止试听'
    statusEl.textContent = '正在请求试听…'
    try {
      var res = await fetch(VOICE_PREVIEW_URL, {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'synthesize',
          binding: voiceBinding(voiceState.draft),
          operationId: 'preview-' + Date.now(),
          text: text,
          voiceId: voiceState.draft.voiceId || '',
          rate: voiceState.draft.rate || 0,
        }),
      })
      if (!res.ok || !res.body) {
        var errJson = null
        try { errJson = await res.json() } catch (_) {}
        statusEl.textContent = describeHttpError(res.status, errJson, '试听暂不可用')
        return
      }
      var reader = res.body.getReader()
      var dec = new TextDecoder()
      var buf = ''
      var wavBytes = []
      while (true) {
        var chunk = await reader.read()
        if (chunk.done) break
        buf += dec.decode(chunk.value, { stream: true })
        var sep
        while ((sep = buf.indexOf('\\n\\n')) >= 0) {
          var block = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          var lines = block.split('\\n').filter(function (l) { return l.indexOf('data:') === 0 })
          lines.forEach(function (line) {
            try {
              var evt = JSON.parse(line.slice(5).trim())
              if (evt.type === 'audio' && evt.data && evt.format && evt.format.codec === 'wav') {
                var bin = atob(evt.data)
                var bytes = new Uint8Array(bin.length)
                for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
                wavBytes.push(bytes)
              } else if (evt.type === 'error') {
                statusEl.textContent = '试听失败：' + (evt.code || 'TTS_FAILED')
              }
            } catch (_) {}
          })
        }
      }
      if (wavBytes.length) {
        var audioUrl = URL.createObjectURL(new Blob(wavBytes, { type: 'audio/wav' }))
        var audio = new Audio(audioUrl)
        audio.onended = function () { URL.revokeObjectURL(audioUrl); statusEl.textContent = '试听播放完成。' }
        await audio.play().catch(function () { statusEl.textContent = '已生成试听音频，但浏览器阻止自动播放。' })
      } else {
        statusEl.textContent = '试听请求已完成。'
      }
    } catch (error) {
      if (error.name !== 'AbortError') statusEl.textContent = '试听暂不可用。'
    } finally {
      voiceState.previewAbort = null
      btn.textContent = '生成试听'
    }
  })

  /* ---------------- 设置页内嵌日程 ---------------- */
  async function loadSettingsSchedule(notify) {
    var wrap = document.getElementById('settings-schedule-list')
    var errEl = document.getElementById('settings-schedule-error')
    errEl.hidden = true
    try {
      var res = await fetch(SCHEDULE_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        errEl.textContent = describeHttpError(res.status, data, '日程暂不可用')
        errEl.hidden = false
        wrap.innerHTML = ''
        return
      }
      renderScheduleItems(wrap, Array.isArray(data.items) ? data.items : [], data.timezoneDefault || 'Asia/Shanghai')
      if (notify) showToast('日程已刷新')
    } catch (_) {
      errEl.textContent = '无法连接日程接口'
      errEl.hidden = false
      wrap.innerHTML = ''
    }
  }
  document.getElementById('settings-schedule-refresh').addEventListener('click', function () {
    loadSettingsSchedule(true)
  })

  /* ---------------- 导入导出 ---------------- */
  var migState = { busy: false, exportId: null, importId: null, preview: null }
  var WARNING_TEXT = {
    'custom-profile-path-not-included': '自定义资料目录未包含',
    'browser-profile-excluded': '浏览器运行资料未包含',
    'autonomous-actions-disabled-on-import': '导入后不会自动启用主动行为',
  }
  function migrationFailText(status, payload) {
    var code = extractErrorCode(payload)
    if (code === 'UNSAFE_PATH') return '个人资料中包含不支持的链接或特殊文件；请移除后重试。'
    if (code === 'INVALID_DATA' || code === 'INVALID_ARCHIVE') return '资料内容无法通过校验，未导出或修改现有资料。'
    if (code === 'LIMIT_EXCEEDED') return '资料包超过大小限制。'
    if (code === 'MIGRATION_BUSY' || code === 'STALE_TARGET') return '资料正在写入或已被修改，请稍后重试。'
    if (code === 'RECOVERY_REQUIRED') return '恢复未能自动完成。请保留备份并联系维护人员。'
    return describeHttpError(status, payload, '迁移操作未完成')
  }
  function renderMigrationPreview() {
    var card = document.getElementById('migration-preview-card')
    if (!migState.preview) {
      card.hidden = true
      return
    }
    var p = migState.preview
    document.getElementById('migration-preview-title').textContent = migState.exportId ? '导出包已就绪' : '导入检查完成，请确认替换'
    document.getElementById('migration-preview-bytes').textContent = (p.bytes != null ? p.bytes : '—') + ' 字节'
    var sections = p.sections || {}
    document.getElementById('migration-preview-counts').innerHTML = Object.keys(sections).map(function (k) {
      return '<span class="transfer-chip">' + esc(k) + '：' + esc(sections[k]) + ' 项</span>'
    }).join('')
    var warnings = Array.isArray(p.warnings) ? p.warnings : []
    document.getElementById('migration-preview-warnings').textContent = warnings.map(function (w) {
      return WARNING_TEXT[w] || w
    }).join(' · ')
    document.getElementById('migration-replace-warn').hidden = Boolean(migState.exportId)
    document.getElementById('migration-download-btn').hidden = !migState.exportId
    document.getElementById('migration-commit-btn').hidden = !migState.importId
    document.getElementById('migration-commit-btn').disabled = HOST_MODE.readOnly || migState.busy
    document.getElementById('migration-cancel-btn').hidden = !migState.importId
    card.hidden = false
  }
  function setMigrationNotice(msg, isErr) {
    var errEl = document.getElementById('migration-error')
    var okEl = document.getElementById('migration-notice')
    errEl.hidden = !isErr || !msg
    okEl.hidden = Boolean(isErr) || !msg
    if (isErr) errEl.textContent = msg || ''
    else okEl.textContent = msg || ''
  }

  async function loadMigrationStatus() {
    var noteEl = document.getElementById('migration-status-note')
    try {
      var query = migState.importId ? ('?id=' + encodeURIComponent(migState.importId)) : ''
      var res = await fetch(MIGRATION_STATUS_URL + query, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        noteEl.textContent = describeHttpError(res.status, data, '迁移服务暂不可用')
        return
      }
      var d = data.data || {}
      noteEl.textContent = d.busy ? '状态：迁移任务正在执行中…' : (d.state ? ('任务状态：' + d.state) : '状态：迁移服务就绪')
    } catch (_) {
      noteEl.textContent = '状态：无法连接迁移服务'
    }
  }

  document.getElementById('migration-status-btn').addEventListener('click', loadMigrationStatus)
  document.getElementById('migration-export-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || migState.busy) return
    migState.busy = true
    migState.exportId = null
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('正在准备导出资料…', false)
    try {
      var res = await fetch(MIGRATION_EXPORT_URL, { method: 'POST', cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.exportId = data.data.exportId
      migState.preview = data.data
      setMigrationNotice('导出资料包已生成，请点击「下载资料包」。', false)
      renderMigrationPreview()
    } catch (_) {
      setMigrationNotice('无法连接导出接口', true)
    } finally {
      migState.busy = false
    }
  })

  document.getElementById('migration-download-btn').addEventListener('click', async function () {
    if (!migState.exportId) return
    try {
      var res = await fetch(MIGRATION_EXPORT_URL + '?id=' + encodeURIComponent(migState.exportId), { cache: 'no-store' })
      if (!res.ok) throw new Error()
      var blob = await res.blob()
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url
      a.download = 'chonkyfish.fishpack'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      showToast('已下载 chonkyfish.fishpack')
    } catch (_) {
      setMigrationNotice('下载资料包失败，请重新导出。', true)
    }
  })

  document.getElementById('migration-import-btn').addEventListener('click', function () {
    if (HOST_MODE.readOnly || migState.busy) return
    document.getElementById('migration-file-input').click()
  })

  document.getElementById('migration-file-input').addEventListener('change', async function (event) {
    var file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file || HOST_MODE.readOnly) return
    if (file.size > MIGRATION_MAX_BYTES) {
      setMigrationNotice('资料包超过大小限制。', true)
      return
    }
    migState.busy = true
    migState.exportId = null
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('正在上传并检查 .fishpack 资料包…', false)
    try {
      var res = await fetch(MIGRATION_INSPECT_URL, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/zip' },
        body: file,
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.importId = data.data.importId
      migState.preview = data.data
      setMigrationNotice('检查完成，请确认要替换当前资料。', false)
      renderMigrationPreview()
      await loadMigrationStatus()
    } catch (_) {
      setMigrationNotice('上传检查失败，请检查桌面宿主服务。', true)
    } finally {
      migState.busy = false
    }
  })

  document.getElementById('migration-commit-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || !migState.importId || migState.busy) return
    migState.busy = true
    renderMigrationPreview()
    setMigrationNotice('正在提交替换资料…', false)
    try {
      var res = await fetch(MIGRATION_COMMIT_URL, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: migState.importId }),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.importId = null
      migState.preview = null
      renderMigrationPreview()
      setMigrationNotice('资料已恢复。' + (data.data && data.data.restartRequired ? ' 部分偏好需要重启后生效。' : ''), false)
      showToast('资料已恢复')
      await loadConfig()
    } catch (_) {
      setMigrationNotice('确认替换请求失败。', true)
    } finally {
      migState.busy = false
      renderMigrationPreview()
    }
  })

  document.getElementById('migration-cancel-btn').addEventListener('click', async function () {
    var id = migState.importId
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('', false)
    if (id) {
      try {
        await fetch(MIGRATION_CANCEL_URL, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: id }),
        })
      } catch (_) {}
    }
    loadMigrationStatus()
  })

  document.getElementById('settings-refresh').addEventListener('click', function () {
    loadConfig()
    loadVoice()
    if (activeTab === 'schedule') loadSettingsSchedule(false)
    if (activeTab === 'transfer') loadMigrationStatus()
    showToast('已刷新')
  })

  loadConfig()
  loadVoice()
  `

  return renderPageShell({
    activeNav: 'preferences',
    title: '设置',
    eyebrow: 'Preferences & Transfer',
    heading: '设置',
    lead: '管理大肥鱼的通用能力开关、语音服务、内部日程与资料导入导出。',
    headControlsHtml,
    bodyHtml,
    extraCss,
    inlineScript,
    notice,
    hostMode,
  })
}

function registerHtmlRoute(runtime, path, renderHtml) {
  return runtime.routes.register({
    kind: 'exact',
    path,
    handler(request, response) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, {
          'content-type': 'application/json; charset=utf-8',
          'allow': 'GET, HEAD',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify({ ok: false, error: 'METHOD_NOT_ALLOWED' }))
        return
      }
      const html = renderHtml()
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      response.end(request.method === 'HEAD' ? undefined : html)
    },
  })
}

/**
 * 在桌面鱼鱼运行时上安装日程、技能、设置三个独立页面路由。
 * @param {ReturnType<import('../fish-runtime.js').createFishRuntime>} runtime
 * @param {{ hostMode?: { readOnly?: boolean, label?: string, reason?: string }, notice?: string }} [context]
 */
export function install(runtime, context = {}) {
  const notice = runtime?.notice || context?.notice || FULL_ACCESS_NOTICE
  const hostMode = context?.hostMode || { readOnly: Boolean(runtime?.readOnly) }
  const disposers = [
    registerHtmlRoute(runtime, DESKTOP.routes.schedulePage, () => schedulePageHtml({ notice, hostMode })),
    registerHtmlRoute(runtime, DESKTOP.routes.skillsPage, () => skillsPageHtml({ notice, hostMode })),
    registerHtmlRoute(runtime, DESKTOP.routes.settingsPage, () => settingsPageHtml({ notice, hostMode })),
  ]
  return {
    close() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* already disposed */ }
      }
    },
  }
}
