/**
 * 桌面端日程只读页（/desktop/schedule）。
 */
import { ROUTES } from '../../../core/contracts/spec.js'
import { SCHEDULE_LIST_CLIENT_JS, renderPageShell, safeJsonScript } from './page-shell.js'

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
