/**
 * 桌面端 ABS 实验台页面。
 * 复用 /chonkyfish/abs 与 /chonkyfish/abs/activities 后端接口，
 * 视觉与动效遵循桌面端统一设计系统。
 */

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function absPageHtml({ navItems, notice, routes, actionViews = {} }) {
  const safeNotice = escapeHtml(notice)
  const absEndpoint = routes?.abs || '/chonkyfish/abs'
  const activitiesEndpoint = routes?.absActivities || '/chonkyfish/abs/activities'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>ABS 实验台 · 大肥鱼</title>
<style>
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

  /* Translucent desktop top bar (shared language with pageHtml) */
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
    width: min(1000px, calc(100% - 44px));
    margin: 24px auto 60px;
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
  h2 {
    margin: 0; font-size: 15.5px; font-weight: 660; letter-spacing: -0.015em;
  }
  .lead {
    margin: 6px 0 0; font-size: 13.5px; color: var(--ink-secondary); line-height: 1.5;
  }
  .head-controls {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  }

  .mode-group {
    display: inline-flex; padding: 3px; gap: 3px; border-radius: 11px;
    background: rgba(23, 43, 70, 0.055);
  }
  .mode-btn {
    height: 30px; padding: 0 11px; border-radius: 8px; border: 0;
    background: transparent; color: var(--ink-secondary);
    font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease, box-shadow 150ms ease;
  }
  .mode-btn.is-active {
    background: #ffffff; color: var(--ink);
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .mode-btn[data-mode="active"].is-active { color: var(--success); }
  .mode-btn:active { transform: scale(0.97); }
  .mode-btn:disabled { opacity: 0.5; cursor: wait; transform: none; }

  button.btn {
    font: inherit; font-size: 12.5px; font-weight: 600; height: 34px; padding: 0 13px;
    border-radius: 10px; border: 1px solid transparent; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    white-space: nowrap;
    transition: transform 160ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  button.btn:active { transform: scale(0.97); }
  button.btn:focus-visible, .mode-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button.btn:disabled { opacity: 0.55; cursor: wait; transform: none; }
  .btn-primary { background: var(--accent); color: #fff; box-shadow: 0 1px 2px rgba(23, 43, 70, 0.12), inset 0 1px 0 rgba(255,255,255,0.18); }
  .btn-ghost { background: #ffffff; color: var(--ink-secondary); border-color: var(--ring-strong); }
  .btn-compact { height: 29px; padding: 0 10px; font-size: 12px; border-radius: 8px; }

  .error-banner {
    padding: 12px 15px; border-radius: 14px;
    background: var(--danger-bg); color: var(--danger);
    box-shadow: inset 0 0 0 1px rgba(180, 60, 68, 0.20);
    font-size: 13px; font-weight: 560;
  }
  .readonly-banner {
    padding: 12px 15px; border-radius: 14px;
    background: var(--warn-bg); color: var(--warn);
    box-shadow: inset 0 0 0 1px rgba(173, 123, 38, 0.22);
    font-size: 13px; font-weight: 560; line-height: 1.5;
  }

  .card {
    border-radius: 18px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
    padding: 20px 22px;
  }
  .section-states { --rise: 5px; animation: riseIn 200ms var(--ease-out) 35ms both; }
  .section-lower { --rise: 4px; animation: riseIn 200ms var(--ease-out) 65ms both; display: grid; gap: 16px; }

  .card-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    margin-bottom: 16px;
  }
  .meta-pills { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
    border-radius: 999px; font-size: 11.5px; font-weight: 600;
    background: rgba(23, 43, 70, 0.055); color: var(--ink-secondary);
  }
  .pill.is-ok { background: var(--success-bg); color: var(--success); }
  .pill.is-warn { background: var(--warn-bg); color: var(--warn); }
  .pill-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

  /* Drives & action signals grid */
  .metrics-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 12px;
  }
  .metric-box {
    padding: 15px 16px;
    border-radius: 14px;
    background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
    display: grid;
    gap: 8px;
  }
  .metric-box.is-ready {
    background: #f3fbf6;
    box-shadow: inset 0 0 0 1px rgba(34, 150, 96, 0.24);
  }
  .metric-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .metric-label { font-size: 12.5px; font-weight: 620; color: var(--ink-secondary); }
  .metric-val { font-size: 26px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.15; color: var(--ink); }
  .metric-bar {
    height: 6px; border-radius: 999px; background: rgba(23, 43, 70, 0.08); overflow: hidden;
  }
  .metric-fill {
    height: 100%; border-radius: 999px; background: var(--accent);
    transform-origin: left center;
    transition: transform 240ms var(--ease-out), background-color 180ms ease;
  }
  .metric-box.is-ready .metric-fill { background: #2bb673; }
  .metric-sub { font-size: 11.5px; color: var(--ink-tertiary); line-height: 1.45; }

  .card-foot {
    margin-top: 14px; padding-top: 12px;
    border-top: 1px solid rgba(23, 43, 70, 0.065);
    display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    font-size: 12px; color: var(--ink-tertiary);
  }

  /* Settings collapsible */
  details.settings-card {
    padding: 0; overflow: hidden;
  }
  details.settings-card > summary {
    list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 15px 22px; user-select: none;
    transition: background-color 150ms ease;
  }
  details.settings-card > summary::-webkit-details-marker { display: none; }
  .summary-left { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .summary-title { font-size: 14.5px; font-weight: 640; color: var(--ink); }
  .summary-meta { font-size: 12px; color: var(--ink-tertiary); }
  .chevron {
    width: 16px; height: 16px; fill: none; stroke: var(--ink-tertiary);
    stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round;
    transition: transform 200ms var(--ease-out);
  }
  details.settings-card[open] .chevron { transform: rotate(90deg); }
  .settings-grid {
    padding: 18px 22px 22px;
    border-top: 1px solid rgba(23, 43, 70, 0.065);
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px;
  }
  .setting-col { display: grid; gap: 10px; align-content: start; }
  .setting-col h3 { margin: 0; font-size: 13.5px; font-weight: 640; }
  .setting-col p { margin: 0; font-size: 12px; color: var(--ink-secondary); line-height: 1.55; }
  .inline-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  input[type="number"], input[type="time"], input[type="date"] {
    height: 34px; padding: 0 10px; border-radius: 9px;
    border: 1px solid var(--ring-strong); background: #fff; color: var(--ink);
    font: inherit; font-size: 12.5px;
    transition: border-color 150ms ease, box-shadow 150ms ease;
  }
  input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring-focus); }
  .preset-row { display: flex; gap: 6px; flex-wrap: wrap; }
  .preset-chip {
    height: 28px; padding: 0 9px; border-radius: 8px;
    border: 1px solid var(--ring-strong); background: #fff; color: var(--ink-secondary);
    font: inherit; font-size: 11.5px; font-weight: 560; cursor: pointer;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  .preset-chip:active { transform: scale(0.97); }

  /* Tabs & records */
  .tabs-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    margin-bottom: 14px;
  }
  .tabs-seg {
    display: inline-flex; padding: 3px; gap: 3px; border-radius: 10px;
    background: rgba(23, 43, 70, 0.05);
  }
  .tab-btn {
    height: 30px; padding: 0 12px; border: 0; border-radius: 7px;
    background: transparent; color: var(--ink-secondary);
    font: inherit; font-size: 12.5px; font-weight: 580; cursor: pointer;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease;
  }
  .tab-btn[aria-selected="true"] {
    background: #ffffff; color: var(--ink); font-weight: 640;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .tab-btn:active { transform: scale(0.97); }

  .summary-strip {
    display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px;
    margin-bottom: 14px;
  }
  .summary-stat {
    padding: 12px 14px; border-radius: 12px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.06);
  }
  .summary-stat span { display: block; font-size: 11.5px; color: var(--ink-tertiary); }
  .summary-stat strong { display: block; font-size: 20px; font-weight: 700; margin-top: 2px; color: var(--ink); }

  .record-list { display: grid; gap: 10px; }
  .record-item {
    padding: 14px 16px; border-radius: 14px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
    display: grid; gap: 6px;
  }
  .record-top { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  .record-top strong { font-size: 13.5px; font-weight: 640; }
  .record-time { font-family: var(--mono); font-size: 11px; color: var(--ink-tertiary); }
  .record-body { margin: 0; font-size: 12.5px; color: var(--ink-secondary); line-height: 1.55; }
  .tag-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 4px; }
  .tag-btn {
    height: 26px; padding: 0 9px; border-radius: 999px;
    border: 1px solid var(--ring-strong); background: #fff; color: var(--ink-secondary);
    font: inherit; font-size: 11px; font-weight: 560; cursor: pointer;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  .tag-btn[aria-pressed="true"] {
    background: #eaf3ff; border-color: rgba(44, 109, 178, 0.35); color: var(--accent); font-weight: 640;
  }
  .tag-btn:active { transform: scale(0.96); }
  .empty-state {
    padding: 26px 16px; text-align: center; border-radius: 14px;
    background: var(--surface-subtle); color: var(--ink-tertiary); font-size: 13px;
  }

  /* Confirmation dialog */
  .confirm-backdrop {
    position: fixed; inset: 0; z-index: 120;
    background: rgba(23, 43, 70, 0.28); backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px);
    display: flex; align-items: center; justify-content: center; padding: 20px;
  }
  .confirm-card {
    width: min(400px, 100%); background: #fff; border-radius: 18px; padding: 22px;
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.08), 0 24px 60px -12px rgba(23, 43, 70, 0.28);
    transform-origin: center; animation: modalIn 200ms var(--ease-out) both;
  }
  @keyframes modalIn { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }
  .confirm-card h3 { margin: 0 0 8px; font-size: 16px; font-weight: 680; }
  .confirm-card p { margin: 0 0 18px; font-size: 13px; color: var(--ink-secondary); line-height: 1.6; }
  .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; }

  .toast {
    position: fixed; left: 50%; bottom: 24px; z-index: 130;
    padding: 10px 16px; border-radius: 999px;
    background: rgba(23, 43, 70, 0.92); color: #fff;
    font-size: 12.5px; font-weight: 560; pointer-events: none;
    box-shadow: 0 12px 32px -8px rgba(15, 30, 52, 0.34);
    opacity: 0; transform: translate(-50%, 100%);
    transition: opacity 400ms ease, transform 400ms ease;
  }
  .toast.is-visible { opacity: 1; transform: translate(-50%, 0); }

  @media (hover: hover) and (pointer: fine) {
    .desktop-back:hover { background: rgba(23, 43, 70, 0.085); color: var(--ink); }
    .desktop-nav-pill:not(.is-active):hover { color: var(--ink); background: rgba(255, 255, 255, 0.55); }
    .desktop-notice-wrap > summary:hover { background: rgba(196, 136, 32, 0.20); }
    .btn-primary:hover { background: var(--accent-strong); }
    .btn-ghost:hover { background: #f4f8fd; color: var(--ink); }
    .preset-chip:hover, .tag-btn:hover { background: #f4f8fd; border-color: rgba(44, 109, 178, 0.28); color: var(--ink); }
    details.settings-card > summary:hover { background: rgba(23, 43, 70, 0.025); }
  }
  @media (max-width: 780px) {
    .settings-grid, .summary-strip { grid-template-columns: 1fr; }
    main { width: calc(100% - 28px); margin-top: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .page-head, .section-states, .section-lower, .desktop-notice-pop, .confirm-card { animation: none; }
    button:active, .desktop-back:active, .desktop-nav-pill:active, .mode-btn:active, .tab-btn:active, .preset-chip:active, .tag-btn:active { transform: none !important; }
    .toast { transform: translate(-50%, 0); transition: opacity 200ms ease; }
  }
  @media (prefers-reduced-transparency: reduce) {
    #desktop-access-notice, .desktop-notice-pop { background: #fbfdff; backdrop-filter: none; -webkit-backdrop-filter: none; }
  }
</style>
</head>
<body>
<header id="desktop-access-notice">
  <a class="desktop-back" href="/page"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>主页</span></a>
  <nav class="desktop-nav" aria-label="快捷切换">${navItems}</nav>
  <details class="desktop-notice-wrap">
    <summary title="${safeNotice}"><span class="desktop-notice-dot" aria-hidden="true"></span><span>全权限</span></summary>
    <div class="desktop-notice-pop" role="note">${safeNotice}</div>
  </details>
</header>

<main>
  <header class="page-head">
    <div>
      <div class="eyebrow">Autonomous Behavior System</div>
      <h1>ABS 实验台</h1>
      <p class="lead">查看大肥鱼的内部满足度、行动倾向信号、时间节律与真实行动轨迹。</p>
    </div>
    <div class="head-controls">
      <div class="mode-group" role="group" aria-label="运行模式">
        <button type="button" class="mode-btn" data-mode="off">关闭</button>
        <button type="button" class="mode-btn" data-mode="shadow">观察模式</button>
        <button type="button" class="mode-btn" data-mode="active">投递模式</button>
      </div>
      <button type="button" class="btn btn-primary" id="abs-wake">立即审查</button>
      <button type="button" class="btn btn-ghost" id="abs-refresh">刷新</button>
    </div>
  </header>

  <div id="abs-readonly" class="readonly-banner" role="status" hidden></div>
  <div id="abs-error" class="error-banner" role="alert" hidden></div>

  <section class="card section-states" aria-label="大肥鱼内部状态">
    <div class="card-head">
      <h2>大肥鱼状态与行动倾向</h2>
      <div class="meta-pills">
        <span class="pill" id="abs-env-pill"><span class="pill-dot" aria-hidden="true"></span>正在读取环境…</span>
        <span class="pill" id="abs-next-pill">下次审查：—</span>
      </div>
    </div>
    <div class="metrics-grid" id="abs-metrics"></div>
    <div class="card-foot">
      <span>内部数值不代表真实情绪，也不构成行动命令；反馈仅依据客观事件计算。</span>
      <span id="abs-clock-foot">等待时钟快照…</span>
    </div>
  </section>

  <div class="section-lower">
    <details class="card settings-card" id="abs-settings">
      <summary>
        <span class="summary-left">
          <span class="summary-title">时间与休息设置</span>
          <span class="summary-meta" id="abs-settings-summary">正在读取…</span>
        </span>
        <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>
      </summary>
      <div class="settings-grid">
        <div class="setting-col">
          <h3>状态变化倍率（0–120×）</h3>
          <p id="abs-scale-status">当前倍率加载中…</p>
          <div class="inline-row">
            <input type="number" id="abs-scale-input" min="0" max="120" step="any" style="width:110px"/>
            <button type="button" class="btn btn-primary btn-compact" id="abs-scale-apply">应用倍率</button>
          </div>
          <div class="preset-row" aria-label="倍率预设">
            <button type="button" class="preset-chip" data-scale="0">0× 暂停</button>
            <button type="button" class="preset-chip" data-scale="0.5">0.5× </button>
            <button type="button" class="preset-chip" data-scale="1">1×</button>
            <button type="button" class="preset-chip" data-scale="10">10×</button>
            <button type="button" class="preset-chip" data-scale="60">60×</button>
            <button type="button" class="preset-chip" data-scale="120">120×</button>
          </div>
          <p>0× 暂停自然衰减与新审查；切回 1× 不会重置已累计的状态变化。</p>
        </div>
        <div class="setting-col">
          <h3>每日休息时段（UTC+8）</h3>
          <p id="abs-rest-status">休息时段加载中…</p>
          <label class="inline-row" style="font-size:12.5px;color:var(--ink);cursor:pointer">
            <input type="checkbox" id="abs-rest-enabled"/> 启用每日休息时段
          </label>
          <div class="inline-row">
            <input type="time" id="abs-rest-start"/>
            <span style="color:var(--ink-tertiary)">至</span>
            <input type="time" id="abs-rest-end"/>
            <button type="button" class="btn btn-primary btn-compact" id="abs-rest-apply">应用休息时段</button>
          </div>
          <p>休息期间不由 ABS 唤醒，不阻止主人主动聊天，结束后也不补发夜间积压。</p>
        </div>
      </div>
    </details>

    <section class="card" aria-label="行动轨迹与审计">
      <div class="tabs-bar">
        <div class="tabs-seg" role="tablist">
          <button type="button" class="tab-btn" role="tab" data-tab="activities" aria-selected="true">内部活动</button>
          <button type="button" class="tab-btn" role="tab" data-tab="audit" aria-selected="false">审计记录</button>
          <button type="button" class="tab-btn" role="tab" data-tab="ledger" aria-selected="false">满足度账本</button>
        </div>
        <div class="inline-row">
          <input type="date" id="abs-activity-date" aria-label="选择日期"/>
          <button type="button" class="btn btn-ghost btn-compact" id="abs-export">导出 JSONL</button>
        </div>
      </div>

      <div id="tab-activities">
        <div class="summary-strip" id="abs-activity-summary"></div>
        <div class="record-list" id="abs-activity-list"></div>
      </div>
      <div id="tab-audit" hidden>
        <div class="record-list" id="abs-audit-list"></div>
      </div>
      <div id="tab-ledger" hidden>
        <div class="record-list" id="abs-ledger-list"></div>
      </div>
    </section>
  </div>
</main>

<div id="abs-confirm" class="confirm-backdrop" hidden>
  <div class="confirm-card" role="dialog" aria-modal="true" aria-labelledby="abs-confirm-title">
    <h3 id="abs-confirm-title">切换到投递模式？</h3>
    <p>投递模式会在审查到期时，把内部状态提示交给桌面端全权限会话，由大肥鱼自主决定是否发起消息或调用工具。确认开启吗？</p>
    <div class="confirm-actions">
      <button type="button" class="btn btn-ghost" id="abs-confirm-cancel">取消</button>
      <button type="button" class="btn btn-primary" id="abs-confirm-ok">确认开启</button>
    </div>
  </div>
</div>

<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script>
(function () {
  var ABS_URL = ${JSON.stringify(absEndpoint)}
  var ACTIVITIES_URL = ${JSON.stringify(activitiesEndpoint)}
  var ACTION_LABELS = ${JSON.stringify(actionViews)}
  var WORDS = {
    off: '已关闭', shadow: '观察模式', active: '投递模式',
    timer: '定时审查', manual: '手动审查', transition: '模式切换',
    DUE: '到期', SHADOW_PREVIEW_ONLY: '观察模式只预览，不投递', ABS_OFF: 'ABS 已关闭',
    ACTIVATION_COOLDOWN: '启用冷却期', NOT_DUE: '未到审查时间', TIME_PAUSED: '自然变化已暂停',
    REST_HOURS: '每日休息时段', DELIVERED: '已提交给大肥鱼',
    'agent-busy': '大肥鱼正忙', 'host-closed': 'ABS 已停止', 'dsh-host-active': 'DSH 正在托管',
    owner_message: '主人真实发言', natural_decay: '自然衰减', social: '社交满足度',
    preview: '仅预览', enqueued: '已投递', released: '未投递', not_started: '仅预览 / 未发起',
    verified: '已验证', failed: '失败', no_action: '未行动', unknown: '待确认',
  }
  var ANNOTATIONS = [
    ['interesting', '有意思'],
    ['repetitive', '有点重复'],
    ['follow_up_worthy', '值得跟进'],
  ]
  var TIME_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  var DATE_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  })

  var latestAbs = null
  var latestActivities = null
  var activeTab = 'activities'
  var busy = false
  var scaleDirty = false
  var restDirty = false
  var toastTimer = null

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  function word(value) {
    return Object.prototype.hasOwnProperty.call(WORDS, value) ? WORDS[value] : String(value == null ? '—' : value)
  }
  function pct(value) {
    return typeof value === 'number' && Number.isFinite(value) ? (value * 100).toFixed(1) + '%' : '暂无'
  }
  function fmtTime(value) {
    if (!value) return '—'
    var d = new Date(value)
    if (!Number.isFinite(d.getTime())) return String(value)
    var p = {}
    TIME_FMT.formatToParts(d).forEach(function (part) { p[part.type] = part.value })
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second
  }
  function fmtWait(clock) {
    if (!clock) return '—'
    if (clock.paused || clock.timeScale === 0) return '已暂停'
    if (typeof clock.realWaitMs !== 'number' || !Number.isFinite(clock.realWaitMs) || clock.realWaitMs < 0) return '未安排'
    var sec = Math.ceil(clock.realWaitMs / 1000)
    return sec <= 0 ? '已到期' : sec < 60 ? '约 ' + sec + ' 秒' : '约 ' + (sec / 60).toFixed(1) + ' 分钟'
  }
  function showToast(text) {
    var el = document.getElementById('toast')
    if (!el || !text) return
    el.textContent = text
    el.classList.add('is-visible')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { el.classList.remove('is-visible') }, 2400)
  }
  function setError(msg) {
    var box = document.getElementById('abs-error')
    if (!box) return
    box.textContent = msg || ''
    box.hidden = !msg
  }

  async function api(url, body) {
    var res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    var data = await res.json()
    if (!res.ok || data.ok !== true) throw new Error(data.error || ('HTTP ' + res.status))
    return data
  }

  function renderAbs() {
    var data = latestAbs
    if (!data || !data.state) return
    var state = data.state
    var clock = state.clockView || {}
    var rest = clock.rest || { enabled: true, start: '23:00', end: '08:00' }
    var env = data.environment || {}
    var owner = env.ownerSession || {}

    var readOnly = data.readOnly === true
    var roBox = document.getElementById('abs-readonly')
    if (roBox) {
      roBox.textContent = readOnly ? (data.readOnlyReason || 'DSH 正在运行并托管 ABS，当前为只读观察模式。') : ''
      roBox.hidden = !readOnly
    }

    document.querySelectorAll('.mode-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-mode') === state.mode)
      btn.disabled = busy || readOnly
    })
    document.getElementById('abs-wake').disabled = busy || readOnly
    document.getElementById('abs-scale-input').disabled = busy || readOnly
    document.getElementById('abs-scale-apply').disabled = busy || readOnly
    document.querySelectorAll('.preset-chip').forEach(function (chip) { chip.disabled = busy || readOnly })
    document.getElementById('abs-rest-enabled').disabled = busy || readOnly
    document.getElementById('abs-rest-start').disabled = busy || readOnly
    document.getElementById('abs-rest-end').disabled = busy || readOnly
    document.getElementById('abs-rest-apply').disabled = busy || readOnly

    var envPill = document.getElementById('abs-env-pill')
    envPill.className = 'pill ' + (readOnly ? 'is-warn' : owner.available ? (owner.busy ? 'is-warn' : 'is-ok') : '')
    envPill.innerHTML = '<span class="pill-dot" aria-hidden="true"></span>' + (readOnly ? 'DSH 托管 · 实时只读' : owner.available ? (owner.busy ? '会话忙碌' : '桌面会话就绪') : word(owner.reason))

    document.getElementById('abs-next-pill').textContent = state.mode === 'off' ? '下次审查：已关闭' : ('下次审查：' + fmtWait(clock))
    document.getElementById('abs-clock-foot').textContent = '模式：' + word(state.mode) + ' · 倍率 ' + (clock.timeScale ?? 1) + '× · ' + fmtTime(clock.realNow)
    document.getElementById('abs-settings-summary').textContent = '变化速度 ' + (clock.timeScale ?? 1) + '× · ' + (rest.enabled ? ('每日休息 ' + rest.start + '–' + rest.end) : '每日休息关闭')

    var drives = state.drives || {}
    var social = drives.social || {}
    var sat = typeof social.satisfaction === 'number' ? social.satisfaction : null
    var setpoint = typeof social.setpoint === 'number' && social.setpoint > 0 ? social.setpoint : null
    var demand = sat !== null && setpoint !== null ? Math.max(0, Math.min(1, (setpoint - sat) / setpoint)) : null
    var cards = ['<article class="metric-box">'
      + '<div class="metric-top"><span class="metric-label">社交满足度</span><span class="pill">' + (demand === 0 ? '满足' : demand !== null && demand < 0.35 ? '缺口较小' : demand !== null && demand < 0.7 ? '缺口中等' : '缺口较大') + '</span></div>'
      + '<div class="metric-val">' + pct(sat) + '</div>'
      + '<div class="metric-bar"><div class="metric-fill" style="transform:scaleX(' + Math.max(0, Math.min(1, sat || 0)) + ')"></div></div>'
      + '<div class="metric-sub">需求缺口 ' + pct(demand) + (setpoint !== null ? ' · 目标 ' + pct(setpoint) : '') + '</div>'
      + '</article>']

    var signals = Array.isArray(state.actionSignals) ? state.actionSignals : []
    signals.forEach(function (sig) {
      var val = typeof sig.value === 'number' && Number.isFinite(sig.value) ? sig.value : null
      var score = typeof sig.score === 'number' && Number.isFinite(sig.score) ? sig.score : null
      var ready = sig.ready === true
      cards.push('<article class="metric-box' + (ready ? ' is-ready' : '') + '">'
        + '<div class="metric-top"><span class="metric-label">' + esc(sig.label || sig.intent) + '</span><span class="pill ' + (ready ? 'is-ok' : '') + '">' + (ready ? '达到门槛' : '待积累') + '</span></div>'
        + '<div class="metric-val">' + (ready ? pct(score) : pct(val)) + '</div>'
        + '<div class="metric-bar"><div class="metric-fill" style="transform:scaleX(' + Math.max(0, Math.min(1, val || 0)) + ')"></div></div>'
        + '<div class="metric-sub">' + esc(sig.basis || '') + (typeof sig.min === 'number' ? ' · 门槛 ' + pct(sig.min) : '') + '</div>'
        + '</article>')
    })
    document.getElementById('abs-metrics').innerHTML = cards.join('')

    document.getElementById('abs-scale-status').textContent = '当前已应用：' + (clock.timeScale ?? 1) + '× · ' + ((clock.paused || clock.timeScale === 0) ? '自然变化已暂停' : '运行中')
    if (!scaleDirty) document.getElementById('abs-scale-input').value = String(clock.timeScale ?? 1)

    document.getElementById('abs-rest-status').textContent = rest.enabled
      ? ('每天 ' + rest.start + '–' + rest.end + ' · ' + (rest.resting ? '正在休息' : '当前不在休息时段'))
      : '每日休息已关闭'
    if (!restDirty) {
      document.getElementById('abs-rest-enabled').checked = Boolean(rest.enabled)
      document.getElementById('abs-rest-start').value = rest.start || '23:00'
      document.getElementById('abs-rest-end').value = rest.end || '08:00'
    }

    var records = Array.isArray(data.records) ? data.records.slice(-40).reverse() : []
    document.getElementById('abs-audit-list').innerHTML = records.length
      ? records.map(function (row) {
          var detail = row.reason ? word(row.reason) : row.gate ? word(row.gate) : row.mode ? word(row.mode) : ''
          return '<article class="record-item"><div class="record-top"><strong>' + esc(row.type || '记录') + (detail ? ' · ' + esc(detail) : '') + '</strong><span class="record-time">' + esc(fmtTime(row.realAt || row.at)) + '</span></div>'
            + '<p class="record-body">' + esc(row.intent ? ('选中行动：' + row.intent + (row.dispatchStatus ? '（' + row.dispatchStatus + '）' : '')) : (row.cause ? ('触发来源：' + word(row.cause)) : '已写入本地 ABS 审计日志。')) + '</p></article>'
        }).join('')
      : '<div class="empty-state">还没有审计记录。点击上方「立即审查」或和鱼鱼聊几句后会出现在这里。</div>'

    var ledger = Array.isArray(state.changeLedger) ? state.changeLedger.slice(-40).reverse() : []
    document.getElementById('abs-ledger-list').innerHTML = ledger.length
      ? ledger.map(function (row) {
          var delta = typeof row.delta === 'number' ? ((row.delta > 0 ? '+' : '') + (row.delta * 100).toFixed(2) + '%') : '—'
          return '<article class="record-item"><div class="record-top"><strong>' + esc(word(row.driveId)) + ' · ' + esc(word(row.reason)) + '</strong><span class="record-time">' + esc(fmtTime(row.realAt)) + '</span></div>'
            + '<p class="record-body">' + pct(row.before) + ' → ' + pct(row.after) + '（变化 ' + esc(delta) + (row.timeScale !== undefined ? ' · ' + row.timeScale + '×' : '') + '）</p></article>'
        }).join('')
      : '<div class="empty-state">暂无满足度变化记录。</div>'
  }

  function actionLabel(intent) {
    if (!intent) return ''
    var entry = ACTION_LABELS[intent]
    if (typeof entry === 'string') return entry
    if (entry && typeof entry.label === 'string') return entry.label
    return intent
  }

  function renderActivities() {
    var payload = latestActivities || {}
    var items = Array.isArray(payload.episodes) ? payload.episodes : []
    var summary = payload.summary || {}
    var total = typeof summary.totalWakes === 'number' ? summary.totalWakes : items.length
    var verified = typeof summary.verified === 'number' ? summary.verified : items.filter(function (i) { return i.outcome === 'verified' }).length
    var failed = typeof summary.failed === 'number' ? summary.failed : items.filter(function (i) { return i.outcome === 'failed' }).length
    document.getElementById('abs-activity-summary').innerHTML =
      '<div class="summary-stat"><span>当日唤醒记录</span><strong>' + total + '</strong></div>'
      + '<div class="summary-stat"><span>已验证行动</span><strong>' + verified + '</strong></div>'
      + '<div class="summary-stat"><span>失败记录</span><strong>' + failed + '</strong></div>'

    document.getElementById('abs-activity-list').innerHTML = items.length
      ? items.map(function (item) {
          var id = item.id || item.episodeId || ''
          var sel = item.actionSelection || null
          var heading = sel && sel.intent ? actionLabel(sel.intent) : (word(item.gateReason) || '状态审查')
          var scoreText = sel && typeof sel.score === 'number' ? (' · 倾向分 ' + pct(sel.score)) : ''
          var dispatchText = sel && sel.dispatchStatus ? (' · ' + word(sel.dispatchStatus)) : ''
          var anns = Array.isArray(item.annotations) ? item.annotations : []
          var ro = latestAbs && latestAbs.readOnly === true
          var tagButtons = ANNOTATIONS.map(function (pair) {
            var active = anns.indexOf(pair[0]) >= 0
            return '<button type="button" class="tag-btn" data-ann-id="' + esc(id) + '" data-ann-label="' + pair[0] + '" aria-pressed="' + (active ? 'true' : 'false') + '"' + (ro ? ' disabled' : '') + '>' + pair[1] + '</button>'
          }).join('')
          return '<article class="record-item">'
            + '<div class="record-top"><strong>' + esc(heading) + '</strong><span class="record-time">' + esc(fmtTime(item.wakeAt)) + '</span></div>'
            + '<p class="record-body">模式：' + esc(word(item.mode)) + ' · 触发：' + esc(word(item.cause)) + esc(scoreText) + esc(dispatchText) + ' · 结果：' + esc(word(item.outcome || item.reviewStatus || '—')) + '</p>'
            + (id ? '<div class="tag-row"><span style="font-size:11px;color:var(--ink-tertiary)">标注：</span>' + tagButtons + '</div>' : '')
            + '</article>'
        }).join('')
      : '<div class="empty-state">这一天还没有内部活动记录。可以点「立即审查」生成一条观察记录。</div>'
  }

  async function refreshAll() {
    try {
      var date = document.getElementById('abs-activity-date').value
      var actQuery = date ? ('?date=' + encodeURIComponent(date)) : ''
      var results = await Promise.all([api(ABS_URL), api(ACTIVITIES_URL + actQuery)])
      latestAbs = results[0]
      latestActivities = results[1]
      setError('')
      renderAbs()
      renderActivities()
    } catch (error) {
      setError(error.message || '读取 ABS 状态失败')
    }
  }

  async function runAction(body, successToast) {
    busy = true
    setError('')
    try {
      var res = await api(ABS_URL, body)
      if (successToast) showToast(successToast)
      await refreshAll()
      return res
    } catch (error) {
      setError(error.message || '操作失败')
      return null
    } finally {
      busy = false
      renderAbs()
    }
  }

  document.getElementById('abs-activity-date').value = DATE_FMT.format(new Date())

  document.querySelectorAll('.mode-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var next = btn.getAttribute('data-mode')
      if (!latestAbs || !latestAbs.state || latestAbs.state.mode === next) return
      if (next === 'active') {
        document.getElementById('abs-confirm').hidden = false
        return
      }
      runAction({ action: 'mode', mode: next }, '已切换到' + word(next))
    })
  })
  document.getElementById('abs-confirm-cancel').addEventListener('click', function () {
    document.getElementById('abs-confirm').hidden = true
  })
  document.getElementById('abs-confirm-ok').addEventListener('click', function () {
    document.getElementById('abs-confirm').hidden = true
    runAction({ action: 'mode', mode: 'active', confirmActive: true }, '已切换到投递模式')
  })
  document.getElementById('abs-wake').addEventListener('click', function () {
    runAction({ action: 'wake' }, '已完成一次状态审查')
  })
  document.getElementById('abs-refresh').addEventListener('click', function () {
    refreshAll().then(function () { showToast('已刷新') })
  })

  document.getElementById('abs-scale-input').addEventListener('input', function () { scaleDirty = true })
  document.querySelectorAll('.preset-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      document.getElementById('abs-scale-input').value = chip.getAttribute('data-scale')
      scaleDirty = true
    })
  })
  document.getElementById('abs-scale-apply').addEventListener('click', function () {
    var val = Number(document.getElementById('abs-scale-input').value)
    if (!Number.isFinite(val) || val < 0 || val > 120) { setError('倍率需在 0 到 120 之间'); return }
    runAction({ action: 'time-scale', timeScale: val }, '倍率已调整为 ' + val + '×').then(function (ok) { if (ok) scaleDirty = false })
  })

  ;['abs-rest-enabled', 'abs-rest-start', 'abs-rest-end'].forEach(function (id) {
    document.getElementById(id).addEventListener('change', function () { restDirty = true })
  })
  document.getElementById('abs-rest-apply').addEventListener('click', function () {
    var enabled = document.getElementById('abs-rest-enabled').checked
    var start = document.getElementById('abs-rest-start').value
    var end = document.getElementById('abs-rest-end').value
    runAction({ action: 'rest-hours', enabled: enabled, start: start, end: end }, '休息时段已更新').then(function (ok) { if (ok) restDirty = false })
  })

  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      activeTab = btn.getAttribute('data-tab')
      document.querySelectorAll('.tab-btn').forEach(function (item) {
        item.setAttribute('aria-selected', item === btn ? 'true' : 'false')
      })
      document.getElementById('tab-activities').hidden = activeTab !== 'activities'
      document.getElementById('tab-audit').hidden = activeTab !== 'audit'
      document.getElementById('tab-ledger').hidden = activeTab !== 'ledger'
      document.getElementById('abs-activity-date').hidden = activeTab !== 'activities'
    })
  })
  document.getElementById('abs-activity-date').addEventListener('change', refreshAll)

  document.getElementById('abs-activity-list').addEventListener('click', function (event) {
    var btn = event.target.closest('[data-ann-id]')
    if (!btn) return
    var id = btn.getAttribute('data-ann-id')
    var label = btn.getAttribute('data-ann-label')
    var active = btn.getAttribute('aria-pressed') !== 'true'
    api(ACTIVITIES_URL, { action: 'annotate', activityId: id, label: label, active: active })
      .then(function () { return refreshAll() })
      .then(function () { showToast('标注已保存') })
      .catch(function (error) { setError(error.message || '标注失败') })
  })

  document.getElementById('abs-export').addEventListener('click', function () {
    api(ABS_URL, { action: 'export' }).then(function (res) {
      var content = res.result && res.result.content || ''
      var blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8' })
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url
      a.download = 'abs-audit-' + DATE_FMT.format(new Date()) + '.jsonl'
      a.click()
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      showToast('已导出审计记录')
    }).catch(function (error) { setError(error.message || '导出失败') })
  })

  var pop = document.querySelector('.desktop-notice-wrap')
  if (pop) {
    document.addEventListener('click', function (event) { if (pop.open && !pop.contains(event.target)) pop.open = false })
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && pop.open) pop.open = false })
  }

  refreshAll()
  setInterval(refreshAll, 15000)
})()
</script>
</body>
</html>`
}
