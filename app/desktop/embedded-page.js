/**
 * 桌面端嵌入式视图页（/page?view=chat|wallet|settings|sense|diary|social）：
 * 给 app/dsh/ui/original.html 套上桌面窗口外壳、会话桥接与聊天模型切换器。
 */
import { DESKTOP, ROUTES } from '../../core/contracts/spec.js'
import { activeMenus, isPluginActive, isViewActive } from './nav.js'
import { safeJsonScript } from './pages/page-shell.js'
import { desktopUiHeadTags, renderDesktopSidebar, renderDesktopToolbar } from './ui/shell.js'

export function embeddedPageHtml({ view, stateBridge, notice, hostMode = null, resources, templateHtml }) {
  const chat = view === 'chat' && isViewActive(hostMode, 'chat')
  const readOnly = Boolean(hostMode?.readOnly || stateBridge?.hostMode?.readOnly)
  const voice = chat && isPluginActive(hostMode, 'companion.voice')
  const models = chat && isViewActive(hostMode, 'models')
  const reportSession = !readOnly && isPluginActive(hostMode, 'companion.proactive')
  const routes = {}
  for (const [key, target] of [['events', 'sense'], ['diary', 'diary'], ['social', 'social']]) {
    if (isViewActive(hostMode, target)) routes[key] = stateBridge?.routes?.[key] || ROUTES[key]
  }
  const bridge = stateBridge && isPluginActive(hostMode, 'companion.state')
    ? {
        endpoint: stateBridge.endpoint, paths: stateBridge.paths, routes, hostMode: { readOnly },
        eventsEndpoint: routes.events, sessionEndpoint: reportSession ? stateBridge.sessionEndpoint : undefined,
      }
    : null
  const { chatStream, chatSend, chatReset } = DESKTOP.routes
  const controls = new Map([
    ['wallet-button', 'wallet'], ['pet-wallet', 'wallet'], ['feed-button', 'wallet'],
    ['sense-button', 'sense'], ['diary-button', 'diary'], ['social-button', 'social'], ['settings-button', 'settings'],
  ])
  const viewTitle = activeMenus(hostMode).find(item => item[0] === view)?.[1] || ''
  const desktopPolishStyle = `
<style id="desktop-shell-style">
  body {
    margin: 0;
    height: 100dvh;
    overflow: hidden;
    background: var(--cf-bg-canvas);
    -webkit-font-smoothing: antialiased;
  }
  .cf-window, .cf-main {
    height: 100dvh;
    min-height: 0;
    overflow: hidden;
  }
  #cf-content-host {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  #cf-content-host > .app {
    flex: 1;
    height: auto !important;
    min-height: 0 !important;
  }
  #cf-content-host.cf-section-view > .app,
  #cf-content-host.cf-section-view > .modal-backdrop {
    display: none !important;
  }
  @keyframes riseIn {
    from { opacity: 0; transform: translateY(7px); }
    to { opacity: 1; transform: translateY(0); }
  }
  #cf-content-host.cf-section-view .cf-page {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 28px 32px 56px;
    background:
      radial-gradient(60% 42% at 88% 0%, rgba(186, 224, 255, 0.34) 0%, rgba(224, 241, 255, 0.14) 44%, transparent 74%),
      linear-gradient(180deg, #fbfdff 0%, #f3f7fc 100%);
  }
  #cf-content-host.cf-section-view .cf-page-inner {
    width: min(840px, 100%);
    margin: 0 auto;
    animation: riseIn 240ms var(--cf-ease-out) both;
  }
  #cf-content-host.cf-section-view .cf-page-head {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 0 0 20px;
  }
  #cf-content-host.cf-section-view .cf-page-icon {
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
  #cf-content-host.cf-section-view .cf-page-title {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
    color: var(--cf-ink);
  }
  #cf-content-host.cf-section-view .cf-page-sub {
    margin: 4px 0 0;
    font-size: 13px;
    line-height: 1.55;
    color: var(--cf-ink-secondary);
  }
  #cf-content-host.cf-section-view .cf-page-body {
    background: var(--cf-surface);
    border-radius: 20px;
    padding: 24px 26px 28px;
    box-shadow: var(--cf-specular), var(--cf-shadow-card);
  }
  #cf-content-host.cf-section-view .cf-field input,
  #cf-content-host.cf-section-view .cf-field textarea,
  #cf-content-host.cf-section-view .cf-inline input,
  #cf-content-host.cf-section-view .cf-social-form select {
    border: 1px solid var(--cf-ring-strong);
    border-radius: 10px;
    background: #ffffff;
    transition: border-color 150ms ease, box-shadow 150ms ease;
  }
  #cf-content-host.cf-section-view .cf-field input:focus,
  #cf-content-host.cf-section-view .cf-field textarea:focus,
  #cf-content-host.cf-section-view .cf-inline input:focus,
  #cf-content-host.cf-section-view .cf-social-form select:focus {
    border-color: var(--cf-accent);
    box-shadow: 0 0 0 3px var(--cf-focus-ring);
  }
  #cf-content-host.cf-section-view .cf-social-card {
    border: 0;
    box-shadow: var(--cf-shadow-card);
    transition: transform 160ms var(--cf-ease-out), box-shadow 180ms ease, background-color 150ms ease;
  }
  #cf-content-host.cf-section-view .cf-social-card:active { transform: scale(0.985); }
  @media (hover: hover) and (pointer: fine) {
    #cf-content-host.cf-section-view .cf-social-card:hover {
      transform: translateY(-2px);
      background: #f8fbff;
      box-shadow: var(--cf-shadow-card-hover);
    }
  }
  @media (max-width: 640px) {
    #cf-content-host.cf-section-view .cf-page { padding: 18px 14px 36px; }
    #cf-content-host.cf-section-view .cf-page-body { padding: 18px 16px 22px; border-radius: 16px; }
  }
  .top-action, .new-chat, .chip, .send-button, .voice-button, .feed-button, .float-wallet,
  .cf-btns button, .cf-item button, .cf-refresh, .cf-ghost, .primary, .cf-diary-date, .cf-social-row button, .reply-audio-button {
    transition: transform 160ms var(--cf-ease-out), background-color 150ms ease, border-color 150ms ease, box-shadow 180ms ease;
  }
  .top-action:active, .new-chat:active, .chip:active, .send-button:active, .voice-button:active,
  .feed-button:active, .float-wallet:active, .cf-btns button:active, .cf-item button:active,
  .cf-refresh:active, .cf-ghost:active, .primary:active, .cf-diary-date:active, .cf-social-row button:active, .reply-audio-button:active {
    transform: scale(0.97);
  }
  .toast { transition: opacity 400ms ease, transform 400ms ease; }
  .modal {
    transform-origin: center;
    animation: modalIn 220ms var(--cf-ease-out) both;
  }
  @keyframes modalIn {
    from { opacity: 0; transform: scale(0.96); }
    to { opacity: 1; transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .modal, #cf-content-host.cf-section-view .cf-page-inner { animation: none; }
    .top-action:active, .new-chat:active, .chip:active, .send-button:active, .voice-button:active,
    .feed-button:active, .float-wallet:active, #cf-content-host.cf-section-view .cf-social-card:active { transform: none !important; }
  }
</style>`
  const boot = `
<script>window.__CHONKYFISH_STATE__ = ${safeJsonScript(bridge)}</script>
${voice ? `<script src="${DESKTOP.routes.voiceBundle}"></script>` : ''}
<script>var RESOURCES = ${safeJsonScript({ ...resources, routes })}; var ChonkyFishVoiceBundle = window.ChonkyFishVoiceBundle || {}</script>
<script src="${DESKTOP.routes.runtime}"></script>
<script>
${chat ? `function createDesktopChat() {
  var ROUTES_DESKTOP = ${safeJsonScript({ chat: DESKTOP.routes.chat, chatStream, chatSend, chatReset })}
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
    getSessionId: function () { return ${JSON.stringify(DESKTOP.sessionId)} },
    reportActiveSession: function (sessionId, panelFocused) {
      if (!${reportSession}) return Promise.resolve()
      var endpoint = STATE_BRIDGE.sessionEndpoint || ${reportSession ? safeJsonScript(ROUTES.session) : 'null'}
      var payload = { sessionId: sessionId || ${JSON.stringify(DESKTOP.sessionId)} }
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
var desktopChat = createDesktopChat()` : 'var desktopChat = null'}
${reportSession ? `if (desktopChat) {
  var syncPanelFocus = function (focused) {
    desktopChat.reportActiveSession(desktopChat.getSessionId(), Boolean(focused))
  }
  syncPanelFocus(!document.hidden)
  document.addEventListener('visibilitychange', function () { syncPanelFocus(!document.hidden) })
  window.addEventListener('focus', function () { syncPanelFocus(true) })
  window.addEventListener('pagehide', function () { syncPanelFocus(false) })
} else {
  fetch(${JSON.stringify(ROUTES.session)}, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ${JSON.stringify(DESKTOP.sessionId)}, panelFocused: false }),
    keepalive: true,
  }).catch(function () {})
}` : ''}
mountChonkyFishPage(document.getElementById('cf-content-host') || document.body, desktopChat, { view: '${view}' })
</script>
${models ? `<script>
;(function () {
  var MODELS_URL = ${JSON.stringify(ROUTES.models)}
  var MODELS_PAGE_URL = ${JSON.stringify(ROUTES.modelsPage)}
  var sel = document.getElementById('desktop-model-select')
  if (!sel) return
  function loadChatModels() {
    fetch(MODELS_URL).then(function (r) { return r.json() }).then(function (b) {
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
    if (sel.value === '__manage__') { window.location.href = MODELS_PAGE_URL; return }
    if (!sel.value || ${readOnly}) return
    fetch(MODELS_URL, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ activeId: sel.value }),
    }).then(loadChatModels).catch(function () {})
  })
  loadChatModels()
})()
</script>` : ''}`
  const modelControl = models ? `<select id="desktop-model-select" class="desktop-model-select" aria-label="选择当前对话模型"${readOnly ? ' disabled' : ''}><option value="">加载模型…</option></select>` : ''
  const windowPrefix = `<div class="cf-window">${renderDesktopSidebar({ activeId: view, hostMode })}<div class="cf-main">${renderDesktopToolbar({ activeId: view, title: viewTitle, notice, hostMode, rightExtra: modelControl })}<div id="cf-content-host">`
  const windowSuffix = `</div></div></div>`
  const confirmMarkup = `<div class="dfy-confirm" id="dfy-confirm" hidden><div class="dfy-confirm-card" role="dialog" aria-modal="true" aria-labelledby="dfy-confirm-text"><p id="dfy-confirm-text"></p><div class="dfy-confirm-actions"><button type="button" class="ghost-btn" id="dfy-confirm-cancel">取消</button><button type="button" class="primary" id="dfy-confirm-ok">确定</button></div></div></div>`
  // 共享模板中的按钮会直接打开弹窗，需与桌面导航一起裁剪。保留面板供共享脚本初始化。
  return templateHtml
    .replace(/<button\b[^>]*\bid="([^"]+)"[^>]*>[\s\S]*?<\/button>/g, (html, id) => {
      if (id === 'voice-button') return voice ? html : ''
      return controls.has(id) && !isViewActive(hostMode, controls.get(id)) ? '' : html
    })
    .replace(/id="(wallet|settings|sense|diary|social)-panel"/g, (html, id) =>
      isViewActive(hostMode, id) ? html : html + ' inert')
    .replace('</head>', desktopUiHeadTags() + '\n' + desktopPolishStyle + '</head>')
    .replace('<body>', '<body>' + windowPrefix)
    .replace('</body>', windowSuffix + confirmMarkup + boot + '</body>')
}
