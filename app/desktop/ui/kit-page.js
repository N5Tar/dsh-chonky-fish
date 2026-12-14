/**
 * 自定义组件库预览页（/desktop/ui-kit）：
 * 在统一桌面菜单里直接预览并交互测试全部 Apple 桌面风格组件、Token 与物理动效。
 */
import { desktopUiHeadTags, renderDesktopWindow } from './shell.js'

function swatch(name, value, hint) {
  return `<div class="kit-swatch"><span class="kit-swatch-chip" style="background:${value};"></span><div><strong>${name}</strong><small>${hint}</small></div></div>`
}

export function uiKitPageHtml({ notice = '', hostMode } = {}) {
  const bodyHtml = `<main class="cf-page-shell">
  <header class="cf-page-head">
    <div>
      <div class="cf-eyebrow">Design System · Apple Desktop UI</div>
      <h1 class="cf-h1">自定义组件库</h1>
      <p class="cf-lead">遵循 Apple Fluid Interfaces 与光学排版规范的桌面端基础组件集，支持即时按压缩放、滑动分段控件、1:1 指针拖拽物理抽屉与无障碍媒体查询。</p>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="cf-btn is-secondary is-sm" id="kit-open-sheet">打开物理抽屉 Sheet</button>
      <button type="button" class="cf-btn is-primary is-sm" id="kit-open-dialog">触发确认弹窗</button>
    </div>
  </header>

  <section class="kit-grid">
    <article class="cf-card">
      <div class="cf-kicker">Colors &amp; Materials</div>
      <h2 class="cf-h2" style="margin-bottom:12px;">色彩语义与毛玻璃层级</h2>
      <div class="kit-swatches">
        ${swatch('System Blue', 'var(--cf-accent)', '#0a66d6 · 主强调与焦点')}
        ${swatch('Vibrancy Sidebar', 'var(--cf-bg-sidebar)', 'blur(24px) saturate(190%)')}
        ${swatch('Elevated Glass', 'var(--cf-surface)', '顶部高光 + 发丝边界')}
        ${swatch('Success', 'var(--cf-success)', '#1c7a4e · 连通与完成')}
        ${swatch('Warning', 'var(--cf-warn)', '#925b0b · 只读与提示')}
        ${swatch('Danger', 'var(--cf-danger)', '#c9343f · 删除与错误')}
      </div>
    </article>

    <article class="cf-card">
      <div class="cf-kicker">Typography &amp; Scale</div>
      <h2 class="cf-h2" style="margin-bottom:12px;">光学字阶与等宽数字</h2>
      <div class="kit-type-stack">
        <div><span class="cf-eyebrow">Display · -0.026em / 1.14</span><div class="cf-h1" style="font-size:24px;">大肥鱼桌面工作台</div></div>
        <div><span class="cf-eyebrow">Headline · -0.015em / 1.25</span><div class="cf-h2">窗口层级与直觉反馈</div></div>
        <div><span class="cf-eyebrow">Body · 0em / 1.55</span><div style="font-size:13.5px;color:var(--cf-ink-secondary);line-height:1.55;">正文采用默认字距与宽松行高，长文本阅读轻松自然。</div></div>
        <div><span class="cf-eyebrow">Tabular Numerals</span><div style="font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;" id="kit-counter">128.40 贝壳 · 99.8%</div></div>
      </div>
    </article>
  </section>

  <section class="cf-card">
    <div class="cf-kicker">Buttons &amp; Tactile Feedback</div>
    <h2 class="cf-h2" style="margin-bottom:6px;">按钮家族与即时按压响应</h2>
    <p class="cf-lead" style="margin:0 0 14px;">按下瞬间即执行 <code>scale(0.97)</code>，细指针悬停才出现高亮背景变化。</p>
    <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
      <button type="button" class="cf-btn is-primary" data-kit-toast="ok|已保存主要操作">Primary 主要操作</button>
      <button type="button" class="cf-btn is-secondary" data-kit-toast="accent|触发次级操作">Secondary 次级</button>
      <button type="button" class="cf-btn is-ghost" data-kit-toast="|Ghost 轻量操作">Ghost 线框</button>
      <button type="button" class="cf-btn is-danger" data-kit-toast="error|已拦截危险操作">Danger 危险</button>
      <button type="button" class="cf-btn is-primary is-sm">Compact 小按钮</button>
      <button type="button" class="cf-btn is-ghost" disabled>Disabled 禁用</button>
    </div>
  </section>

  <section class="kit-grid">
    <article class="cf-card">
      <div class="cf-kicker">Segmented Control &amp; Pills</div>
      <h2 class="cf-h2" style="margin-bottom:12px;">分段控制器与状态胶囊</h2>
      <div class="cf-segmented" id="kit-segmented" role="tablist" aria-label="视图切换示例">
        <button type="button" class="cf-seg-btn is-active" data-seg-value="overview" aria-selected="true">概览</button>
        <button type="button" class="cf-seg-btn" data-seg-value="activity" aria-selected="false">实时活动</button>
        <button type="button" class="cf-seg-btn" data-seg-value="metrics" aria-selected="false">曲线参数</button>
      </div>
      <p id="kit-seg-out" style="margin:12px 0 14px;font-size:12.5px;color:var(--cf-ink-secondary);">当前选中分段：overview</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <span class="cf-pill is-ok"><span class="cf-pill-dot" aria-hidden="true"></span>已接入</span>
        <span class="cf-pill is-accent"><span class="cf-pill-dot" aria-hidden="true"></span>运行中</span>
        <span class="cf-pill is-warn"><span class="cf-pill-dot" aria-hidden="true"></span>只读观察</span>
        <span class="cf-pill is-danger"><span class="cf-pill-dot" aria-hidden="true"></span>连接失败</span>
      </div>
    </article>

    <article class="cf-card">
      <div class="cf-kicker">Meters &amp; Popovers</div>
      <h2 class="cf-h2" style="margin-bottom:12px;">进度计量与源锚点气泡</h2>
      <div style="display:grid;gap:10px;margin-bottom:16px;">
        <div>
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;"><span>社交满足度</span><strong id="kit-meter-val">72%</strong></div>
          <div class="cf-meter"><div class="cf-meter-fill is-ok" id="kit-meter-fill" style="width:72%;"></div></div>
        </div>
        <div class="cf-range-wrap">
          <input class="cf-range" id="kit-slider" type="range" min="0" max="100" value="72" aria-label="调节示例进度"/>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <span style="font-size:12.5px;color:var(--cf-ink-secondary);">气泡从触发器方向展开：</span>
        <details class="cf-popover" id="kit-popover">
          <summary><span class="desktop-notice-dot" aria-hidden="true"></span><span>点我展开说明</span></summary>
          <div class="cf-popover-panel" style="--cf-origin:top right;">这是一个 Origin-aware Popover，外部点击或按 Esc 可随时打断关闭。</div>
        </details>
      </div>
    </article>
  </section>

  <section class="cf-group">
    <div class="cf-group-row">
      <div class="cf-group-meta"><strong>Inset Grouped 设置行 · 主动陪伴</strong><span>Apple 设置风格分组容器，含 macOS 弹性开关</span></div>
      <label class="cf-switch"><input type="checkbox" checked id="kit-sw-1"/><span class="cf-switch-track"><span class="cf-switch-knob"></span></span></label>
    </div>
    <div class="cf-group-row">
      <div class="cf-group-meta"><strong>事件引擎提取</strong><span>每轮对话结束后抽取结构化记忆事件</span></div>
      <label class="cf-switch"><input type="checkbox" checked id="kit-sw-2"/><span class="cf-switch-track"><span class="cf-switch-knob"></span></span></label>
    </div>
    <div class="cf-group-row">
      <div class="cf-group-meta"><strong>输入表单与 Pop-Up 下拉</strong><span>自定义 macOS 风格毛玻璃下拉菜单，支持键盘导航、分组、自动防裁切翻转与动态同步</span></div>
      <div style="display:flex;gap:8px;min-width:300px;">
        <input class="cf-input" type="text" value="deepseek-chat" aria-label="示例输入框"/>
        <select class="cf-select" id="kit-select-main" aria-label="示例模型下拉框" style="max-width:170px;">
          <optgroup label="DeepSeek">
            <option value="deepseek-chat" selected>deepseek-chat</option>
            <option value="deepseek-reasoner">deepseek-reasoner</option>
          </optgroup>
          <optgroup label="OpenAI">
            <option value="gpt-6.3-astra">gpt-6.3-astra</option>
            <option value="gpt-6.2-sol">gpt-6.2-sol</option>
          </optgroup>
          <option value="__manage__">管理模型厂商…</option>
        </select>
      </div>
    </div>
    <div class="cf-group-row">
      <div class="cf-group-meta"><strong>紧凑工具栏下拉与禁用态</strong><span>与顶栏高度对齐的 30px 紧凑样式及只读禁用态</span></div>
      <div style="display:flex;gap:8px;align-items:center;">
        <select class="cf-select" data-cf-size="sm" aria-label="紧凑下拉框" style="width:150px;">
          <option value="active" selected>投递模式</option>
          <option value="shadow">观察模式</option>
          <option value="off">已关闭</option>
        </select>
        <select class="cf-select" data-cf-size="sm" aria-label="禁用下拉框" style="width:128px;" disabled>
          <option selected>只读锁定</option>
        </select>
      </div>
    </div>
  </section>

  <section class="cf-card">
    <div class="cf-kicker">Toast &amp; Feedback Types</div>
    <h2 class="cf-h2" style="margin-bottom:10px;">四种系统反馈（Status / Completion / Warning / Error）</h2>
    <div style="display:flex;flex-wrap:wrap;gap:8px;">
      <button type="button" class="cf-btn is-ghost is-sm" data-kit-toast="|正在连接大脑…">Status 状态</button>
      <button type="button" class="cf-btn is-ghost is-sm" data-kit-toast="ok|保存成功，已立即生效">Completion 完成</button>
      <button type="button" class="cf-btn is-ghost is-sm" data-kit-toast="warn|DSH 正在运行，已切只读">Warning 警告</button>
      <button type="button" class="cf-btn is-ghost is-sm" data-kit-toast="error|鉴权失败 (401)">Error 错误</button>
    </div>
  </section>
</main>`

  const sheetMarkup = `<div class="cf-sheet-backdrop" id="kit-sheet-backdrop" hidden>
  <div class="cf-sheet" role="dialog" aria-modal="true" aria-labelledby="kit-sheet-title">
    <div class="cf-sheet-handle" aria-hidden="true"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <h2 class="cf-h2" id="kit-sheet-title">1:1 物理弹簧抽屉（可拖拽打断）</h2>
      <button type="button" class="cf-btn is-ghost is-sm" id="kit-close-sheet">收起</button>
    </div>
    <p class="cf-lead" style="margin:0 0 14px;">按住卡片空白处向上拖感受边界橡皮筋阻尼（rubberband），向下快甩会根据释放速度做动量投影收起或弹回（damping 0.82 / response 0.34s），动画途中仍可随时重新抓起。</p>
    <div class="cf-group">
      <div class="cf-group-row"><div class="cf-group-meta"><strong>Velocity Handoff</strong><span>松手速度连续注入弹簧求解器</span></div><span class="cf-pill is-accent">Active</span></div>
      <div class="cf-group-row"><div class="cf-group-meta"><strong>Pointer Capture</strong><span>移出抽屉边界仍保持 1:1 跟踪</span></div><span class="cf-pill is-ok">Enabled</span></div>
    </div>
  </div>
</div>`

  const extraCss = `<style>
  .kit-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .kit-swatches { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .kit-swatch { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 12px; background: var(--cf-surface-subtle); }
  .kit-swatch-chip { width: 28px; height: 28px; border-radius: 8px; flex: none; box-shadow: 0 0 0 1px var(--cf-ring-strong); }
  .kit-swatch strong { display: block; font-size: 12.5px; font-weight: 620; }
  .kit-swatch small { display: block; font-size: 11px; color: var(--cf-ink-tertiary); }
  .kit-type-stack { display: grid; gap: 10px; }
  @media (max-width: 720px) { .kit-grid, .kit-swatches { grid-template-columns: 1fr; } }
</style>`

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>组件库 · 大肥鱼</title>
${desktopUiHeadTags()}
${extraCss}
</head>
<body class="cf-app-body">
${renderDesktopWindow({ activeId: 'ui-kit', title: '组件库', notice, hostMode, bodyHtml: bodyHtml + sheetMarkup })}
<script>
;(function () {
  function bootKit() {
    var ui = window.ChonkyFishUI
    if (!ui) return
    var segOut = document.getElementById('kit-seg-out')
    ui.attachSegmented(document.getElementById('kit-segmented'), function (val) {
      if (segOut) segOut.textContent = '当前选中分段：' + val
    })
    var slider = document.getElementById('kit-slider')
    var fill = document.getElementById('kit-meter-fill')
    var mVal = document.getElementById('kit-meter-val')
    if (slider) {
      slider.addEventListener('input', function () {
        var v = slider.value + '%'
        if (fill) fill.style.width = v
        if (mVal) mVal.textContent = v
      })
    }
    document.querySelectorAll('[data-kit-toast]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var parts = btn.getAttribute('data-kit-toast').split('|')
        ui.toast(parts[1] || '', parts[0] || '')
      })
    })
    var mainSelect = document.getElementById('kit-select-main')
    if (mainSelect) {
      mainSelect.addEventListener('change', function () {
        ui.toast('已选择：' + mainSelect.value, 'ok')
      })
    }
    var sheet = ui.attachSheet(document.getElementById('kit-sheet-backdrop'))
    var openSheetBtn = document.getElementById('kit-open-sheet')
    var closeSheetBtn = document.getElementById('kit-close-sheet')
    if (openSheetBtn && sheet) openSheetBtn.addEventListener('click', sheet.open)
    if (closeSheetBtn && sheet) closeSheetBtn.addEventListener('click', function () { sheet.close(0) })

    var dialogBtn = document.getElementById('kit-open-dialog')
    if (dialogBtn) {
      dialogBtn.addEventListener('click', function () {
        ui.dialog({
          title: 'Apple 桌面模态确认',
          message: '仅在不可逆的破坏性操作时使用模态确认；点击背景或按 Esc 可随时取消。',
          okLabel: '确认体验',
          cancelLabel: '取消',
        }).then(function (ok) {
          ui.toast(ok ? '已点击确认' : '已取消操作', ok ? 'ok' : '')
        })
      })
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootKit)
  else bootKit()
})()
</script>
</body>
</html>`
}
