/**
 * 桌面独立页面公共外壳、基础样式与通用前端脚本。
 */
import { FULL_ACCESS_NOTICE } from '../pi-host.js'
import { hostI18n, hostLocale } from '../nav.js'
import { desktopUiHeadTags, renderDesktopWindow } from '../ui/shell.js'

export function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function safeJsonScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

const BASE_CSS = `
  @keyframes riseIn { from { opacity: 0; transform: translateY(var(--rise, 7px)); } to { opacity: 1; transform: translateY(0); } }

  main {
    width: min(1040px, 100%);
    margin: 0 auto;
    padding: 24px 28px 64px;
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
    border-radius: var(--cf-radius-lg);
    background: var(--cf-surface);
    box-shadow: var(--cf-specular), var(--cf-shadow-card);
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
    .btn-primary:hover:not(:disabled) { background: var(--cf-accent-hover); }
    .btn-ghost:hover:not(:disabled) { background: #f4f8fd; color: var(--ink); }
    .btn-danger:hover:not(:disabled) { background: #ffe9ec; }
    .tab-btn:hover:not([aria-selected="true"]) { color: var(--ink); }
  }
  @media (max-width: 720px) {
    main { padding: 18px 16px 48px; }
    .card { padding: 16px; border-radius: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .page-head, .section-main, .section-sub, .desktop-notice-pop, .modal-card { animation: none !important; }
    button:active, .btn:active, .desktop-back:active, .desktop-nav-pill:active, .tab-btn:active,
    .skill-row:active, .switch-track:active, .provider-card:active { transform: none !important; }
    .toast { transform: translate(-50%, 0); transition: opacity 200ms ease; }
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
  function showToast(text, kind) {
    if (!text) return
    if (window.ChonkyFishUI && typeof window.ChonkyFishUI.toast === 'function') {
      window.ChonkyFishUI.toast(text, kind)
      return
    }
    var el = document.getElementById('toast')
    if (!el) return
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
    if (status === 404) return HTTP_ERRORS.e404
    if (status === 503) return HTTP_ERRORS.e503
    if (status === 409) {
      if (code === 'MIGRATION_BUSY') return HTTP_ERRORS.e409Migration
      if (code === 'STALE_TARGET') return HTTP_ERRORS.e409Stale
      if (code === 'CONFLICT') return HTTP_ERRORS.e409Conflict
      if (code === 'VOICE_CONFIG_CALL_ACTIVE') return HTTP_ERRORS.e409VoiceCall
      if (code === 'MISSING_CREDENTIAL' || code === 'VOICE_PROVIDER_NOT_CONFIGURED') return HTTP_ERRORS.e409VoiceConfig
      return HTTP_ERRORS.e409Default
    }
    if (status === 413) return HTTP_ERRORS.e413
    if (status === 415) return HTTP_ERRORS.e415
    if (payload && payload.error && typeof payload.error.message === 'string') return payload.error.message
    if (code) return fallback + ' (' + code + ')'
    return fallback + (status ? ' (HTTP ' + status + ')' : '')
  }
`

export const SCHEDULE_LIST_CLIENT_JS = `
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

export function renderPageShell({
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
  const { t } = hostI18n(hostMode)
  const locale = hostLocale(hostMode)
  const readOnly = Boolean(hostMode?.readOnly)
  const roText = hostMode?.reason
    ? t('companion.shell.readonlyWithReason', { reason: hostMode.reason })
    : t('companion.shell.readonlyDefault')
  const httpErrors = {
    e404: t('companion.shell.err404'),
    e503: t('companion.shell.err503'),
    e409Migration: t('companion.shell.err409Migration'),
    e409Stale: t('companion.shell.err409Stale'),
    e409Conflict: t('companion.shell.err409Conflict'),
    e409VoiceCall: t('companion.shell.err409VoiceCall'),
    e409VoiceConfig: t('companion.shell.err409VoiceConfig'),
    e409Default: t('companion.shell.err409Default'),
    e413: t('companion.shell.err413'),
    e415: t('companion.shell.err415'),
  }
  const mainBlock = `<main class="cf-page-shell">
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
</main>`
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(t('companion.pageTitle', { title }))}</title>
${desktopUiHeadTags()}
<style>
${BASE_CSS}
${extraCss}
</style>
</head>
<body class="cf-app-body">
${renderDesktopWindow({
  activeId: activeNav,
  title,
  notice: notice || FULL_ACCESS_NOTICE,
  hostMode,
  bodyHtml: mainBlock,
})}

<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>
(function () {
  var HOST_MODE = ${safeJsonScript({ readOnly, label: hostMode?.label || '', reason: hostMode?.reason || '' })}
  var HTTP_ERRORS = ${safeJsonScript(httpErrors)}
  ${SHARED_CLIENT_JS}
  ${inlineScript}
})()
</script>
</body>
</html>`
}
