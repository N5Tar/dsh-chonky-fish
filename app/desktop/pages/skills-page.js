/**
 * 桌面端技能管理页（/desktop/skills）。
 */
import { LIMITS, ROUTES } from '../../../core/contracts/spec.js'
import { renderPageShell, safeJsonScript } from './page-shell.js'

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
