/**
 * Build `client.js` from the chat-UI sources.
 *
 * The bundle ships one self-contained Client module: the design's CSS and
 * markup are extracted from `app/dsh/ui/original.html`, adapted for a Shadow DOM page
 * (so its generic class names never leak into the Harness UI), and combined
 * with `app/dsh/ui/runtime.js` — the page's own controller — plus the React shell that
 * registers the sidebar entry and the main panel. `assets/assets.json` carries the
 * optimised illustration poses as data URIs; they are injected into the module
 * so the client bundle needs no extra network fetches.
 *
 *   node app/dsh/build.mjs    # writes ./client.js
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { ABS_ACTION_VIEWS, ASSETS, DEFAULT_PANEL_PROMPT, PERSONAL_PROFILE_OVERVIEW_FILE, PRESET, ROUTES, STORAGE_KEYS, WORKSPACE_DIR } from '../../core/contracts/spec.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const ui = join(here, 'ui')
const sourcePath = process.env.DFY_SOURCE || join(ui, 'original.html')

const raw = readFileSync(sourcePath, 'utf8')
const assets = JSON.parse(readFileSync(join(root, 'assets/assets.json'), 'utf8'))

// 资源管理模块的客户端投影：存储 key / 路由 / 预设名 / 素材目录全部来自 spec，
// 在构建时嵌入 client.js，避免客户端再写死这些常量。
for (const pose of ASSETS.poses) {
  if (!assets.poses || typeof assets.poses[pose] !== 'string') {
    throw new Error(`assets/assets.json 缺少立绘姿态 "${pose}"（资源规格 ASSETS.poses）`)
  }
}
if (typeof assets.avatar !== 'string' || assets.avatar === '') {
  throw new Error('assets/assets.json 缺少 avatar（资源规格 ASSETS.avatar）')
}
const clientResources = {
  preset: PRESET,
  workspaceName: WORKSPACE_DIR,
  routes: ROUTES,
  storageKeys: STORAGE_KEYS,
  absActions: ABS_ACTION_VIEWS,
  defaultPanelPrompt: DEFAULT_PANEL_PROMPT,
  profileOverviewFile: PERSONAL_PROFILE_OVERVIEW_FILE,
  assets: { avatar: assets.avatar, poses: assets.poses },
}
const moduleSurface = readFileSync(join(ui, 'module-surface.css'), 'utf8')
const styleMatch = raw.match(/<style>([\s\S]*?)<\/style>/)
const bodyMatch = raw.match(/<body>([\s\S]*)<\/body>/)
if (!styleMatch || !bodyMatch) throw new Error(`cannot extract <style>/<body> from ${sourcePath}`)

/* ------------------------------------------------------------------ markup */

let html = bodyMatch[1]
  .replace(/<script>[\s\S]*?<\/script>/g, '')
  .trim()

// The page draws its icons through <symbol> + <use href="#…">. A fragment
// lookup inside a shadow tree is not portable, so inline every symbol at build
// time: same markup, no cross-tree reference.
const spriteMatch = html.match(/<svg[^>]*class="icon-defs"[^>]*>([\s\S]*?)<\/svg>/)
if (!spriteMatch) throw new Error('cannot find the icon-defs SVG sprite')
const spriteInner = spriteMatch[1]
const symbols = new Map()
for (const match of spriteInner.matchAll(/<symbol id="([^"]+)" viewBox="([^"]+)">([\s\S]*?)<\/symbol>/g)) {
  symbols.set(match[1], { viewBox: match[2], inner: match[3].trim() })
}
if (!symbols.size) throw new Error('no <symbol> definitions found')

html = html.replace(/<svg([^>]*)><use href="#([^"]+)"\s*\/><\/svg>/g, (whole, attrs, symbolId) => {
  const symbol = symbols.get(symbolId)
  if (!symbol) return whole
  const viewBox = /\bviewBox=/.test(attrs) ? '' : ` viewBox="${symbol.viewBox}"`
  return `<svg${attrs}${viewBox}>${symbol.inner}</svg>`
})
html = html.replace(spriteMatch[0], '')

// A confirmation dialog replaces window.confirm(), which is unreliable in the
// desktop shell and cannot be styled from a shadow tree.
html += `
<div class="dfy-confirm" id="dfy-confirm" hidden>
  <div class="dfy-confirm-card" role="dialog" aria-modal="true" aria-labelledby="dfy-confirm-text">
    <p id="dfy-confirm-text"></p>
    <div class="dfy-confirm-actions">
      <button type="button" class="ghost-btn" id="dfy-confirm-cancel">取消</button>
      <button type="button" class="primary" id="dfy-confirm-ok">确定</button>
    </div>
  </div>
</div>`

/* ---------------------------------------------------------------------- css */

let css = styleMatch[1]

// `:root` / `html` / `body` never match inside a shadow tree: move the page
// shell onto the wrapper element instead.
css = css.replace(/:root\s*\{/g, '.dfy-page {')
css = css.replace(/\bhtml\s*,\s*body\s*\{/g, '.dfy-page {')
css = css.replace(/(^|\n)(\s*)body\s*\{/g, '$1$2.dfy-page {')
// The demo's embed switch has no meaning inside the panel: the shell is not
// part of this page at all.
css = css.replace(/body\.embed[^{]*\{[^}]*\}/g, '')

// The chat UI was laid out against the window. Inside a Harness panel the
// available width is the pane, so breakpoints become container queries and
// viewport-relative sizes follow the pane (cqw).
css = css.replace(/@media\s*\(max-width:\s*(\d+)px\)\s*and\s*\(min-width:\s*(\d+)px\)/g, '@container (max-width: $1px) and (min-width: $2px)')
css = css.replace(/@media\s*\(max-width:\s*(\d+)px\)/g, '@container (max-width: $1px)')
css = css.replace(/(\d+(?:\.\d+)?)vw\b/g, '$1cqw')
// A container query cannot style its own container; the design's breakpoint
// overrides for --stage must land on a descendant instead.
css = css.replace(/\.dfy-page\s*\{--stage:([^}]*)\}/g, '.dfy-page .app{--stage:$1}')

// The demo's chrome (modal, toast, confirm) is viewport-fixed; in the panel it
// belongs to the pane, and the pane — not a floating window — owns the wrapper.
css += `
:host { display:block; height:100%; min-height:0; }
.dfy-page { position:relative; container-type:inline-size; height:100%; min-height:0; display:flex; flex-direction:column; overflow:hidden; }
.dfy-page > .app { flex:1 1 auto; width:100%; height:100%; min-height:0; max-height:none; overflow:hidden; }
.dfy-page .modal-backdrop { position:absolute; }
.dfy-page .toast { position:absolute; }
.dfy-page .dfy-confirm { position:absolute; }

/* Section pages share the shell but hide the chat layout: the existing
   .cf-section markup is moved out of the modal into a full-page card. */
.dfy-page.cf-section-view > .app { display: none; }
.dfy-page.cf-section-view > .modal-backdrop { display: none; }
${moduleSurface}
`

/* ------------------------------------------------------------------ runtime */

const runtime = readFileSync(join(ui, 'runtime.js'), 'utf8')
const absLab = readFileSync(join(ui, 'abs/lab.js'), 'utf8')
const absEventsPanel = readFileSync(join(ui, 'abs/events-panel.js'), 'utf8')
const absActivityPanel = readFileSync(join(ui, 'abs/activity-panel.js'), 'utf8')
const helloPanel = readFileSync(join(ui, 'hello/panel.js'), 'utf8')
const skillsPanel = readFileSync(join(ui, 'skills/panel.js'), 'utf8')
const perceptionPanel = readFileSync(join(ui, 'perception/client.js'), 'utf8')
const settingsPanel = readFileSync(join(ui, 'settings/panel.js'), 'utf8')
const avatarPlayer = buildSync({
  entryPoints: [join(root, 'core/modules/avatar/algorithms/player.js')],
  bundle: true,
  format: 'iife',
  globalName: 'ChonkyFishAvatar',
  platform: 'browser',
  target: ['chrome120'],
  legalComments: 'none',
  write: false,
}).outputFiles[0].text
const avatarWidget = readFileSync(join(ui, 'avatar/widget.js'), 'utf8')
const voiceBundleResult = buildSync({
  entryPoints: [join(here, 'client/voice/bootstrap.js')],
  bundle: true,
  format: 'iife',
  globalName: 'ChonkyFishVoiceBundle',
  platform: 'browser',
  target: ['chrome120'],
  define: { 'import.meta.url': 'location.href' },
  legalComments: 'none',
  write: false,
})
const voiceBundle = voiceBundleResult.outputFiles[0].text
const avatarAsset = JSON.parse(readFileSync(join(root, 'assets/avatar/random/manifest.json'), 'utf8'))
if (!avatarAsset.frames[avatarAsset.idleFrame] || !avatarAsset.actions?.length) throw new Error('Invalid avatar frame manifest')
avatarAsset.frames = avatarAsset.frames.map(frame => {
  if (!/^[a-z]+\/\d{2}\.png$/.test(frame.file) || !(frame.durationMs > 0)) throw new Error('Invalid avatar frame')
  return { durationMs: frame.durationMs, src: 'data:image/png;base64,' + readFileSync(join(root, 'assets/avatar/random', frame.file)).toString('base64') }
})

/* -------------------------------------------------------------- client.js */

const moduleSource = `/**
 * 大肥鱼 · chat UI — browser half.
 *
 * Registers flat sidebar panel entries (\`sidebar.panellist\`) and their
 * matching main panels (\`main\`): chat, wallet, persona, senses, diary,
 * social, skills and ABS pages. The panel renders the ported design inside a Shadow DOM
 * subtree: the concept UI keeps its own palette and its generic class names
 * (.app/.message/…) never reach the Harness stylesheet. Chat data lives in the
 * DSH Session log; the panel's own state (persona/name, wallet, ledger) stays
 * on the Host (\`$DSH_HOME/chonkyfish/state.json\`) with localStorage as cache.
 *
 * While active, the module also stacks the fish-pond palette onto the Harness
 * theme as a token override layer, so the whole application — not just this
 * panel — picks up the little-pond blue tone in light and dark mode. The base
 * theme and the user's light/dark preference stay untouched.
 *
 * Generated by build.mjs from app/dsh/ui/original.html + app/dsh/ui/runtime.js — edit those.
 */
window.__ModuleLoader__.load({
  id: '@local/chonkyfish-dashboard',
  factory: function (require) {
    /*__CHONKYFISH_VOICE_BUNDLE__*/
    var React = require('react')
    var h = React.createElement

    var NS = 'chonkyfish'

    var zh = {
      nav: '大肥鱼',
      navWallet: '零花钱',
      navPersona: '人格',
      navSense: '感知',
      navDiary: '日记',
      navSocial: '社交',
      navModels: '模型厂商',
      navMcp: '外部 MCP',
      navAbs: 'ABS 实验台',
      title: '大肥鱼 · 小鱼塘管理台',
    }
    var en = {
      nav: 'ChonkyFish',
      navWallet: 'Wallet',
      navPersona: 'Persona',
      navSense: 'Senses',
      navDiary: 'Diary',
      navSocial: 'Social',
      navModels: 'Models',
      navMcp: 'External MCP',
      navAbs: 'ABS Lab',
      title: 'ChonkyFish · Little Fish Pond',
    }

    var CSS = ${JSON.stringify(css)}
    var PAGE_HTML = ${JSON.stringify(html)}
    var RESOURCES = ${JSON.stringify(clientResources)}

    /**
     * The Harness-wide skin. Every Web UI colour derives from the static palette
     * (--dsw-static-*) that the light and dark alias maps both reference:
     * bg-base ← neutral-bluish-00 / -950, labels ← the scale ends, links ←
     * deepseek-*, states ← green/red/amber, and so on. Retinting that palette
     * therefore re-tints every surface, border, label, link, state and menu at
     * once — including the ~100 tokens the 14-name Theme inspect directory does
     * not list. A handful of alias tokens carrying literal colours (borders,
     * menu material, diff fills) are set explicitly. The layer composes over the
     * built-in light/dark themes; the preference is untouched and unload restores
     * the original palette.
     */
    var SKIN_SOURCE = '@local/chonkyfish-dashboard'
    var SKIN = {
      // neutral-bluish scale: surfaces, borders, every label
      '--dsw-static-neutral-bluish-50': { light: '#f5faff', dark: '#f5faff' },
      '--dsw-static-neutral-bluish-60': { light: '#f1f8ff', dark: '#f1f8ff' },
      '--dsw-static-neutral-bluish-75': { light: '#edf6ff', dark: '#edf6ff' },
      '--dsw-static-neutral-bluish-100': { light: '#e6f0fb', dark: '#e6f0fb' },
      '--dsw-static-neutral-bluish-150': { light: '#e1edfa', dark: '#e1edfa' },
      '--dsw-static-neutral-bluish-200': { light: '#d8e7f6', dark: '#d8e7f6' },
      '--dsw-static-neutral-bluish-300': { light: '#c2d5e8', dark: '#c2d5e8' },
      '--dsw-static-neutral-bluish-400': { light: '#9db4cc', dark: '#9db4cc' },
      '--dsw-static-neutral-bluish-500': { light: '#8099b4', dark: '#8099b4' },
      '--dsw-static-neutral-bluish-600': { light: '#5b7794', dark: '#5b7794' },
      '--dsw-static-neutral-bluish-700': { light: '#56748f', dark: '#56748f' },
      '--dsw-static-neutral-bluish-750': { light: '#445e77', dark: '#445e77' },
      '--dsw-static-neutral-bluish-800': { light: '#354d63', dark: '#354d63' },
      '--dsw-static-neutral-bluish-850': { light: '#2b3f53', dark: '#2b3f53' },
      '--dsw-static-neutral-bluish-875': { light: '#223447', dark: '#223447' },
      '--dsw-static-neutral-bluish-900': { light: '#1a2a3b', dark: '#1a2a3b' },
      '--dsw-static-neutral-bluish-950': { light: '#0e1a29', dark: '#0e1a29' },
      '--dsw-static-neutral-bluish-1000': { light: '#283d59', dark: '#283d59' },
      '--dsw-static-neutral-bluish-00': { light: '#ffffff', dark: '#ffffff' },
      // neutral scale: inline code, scrollbars, idle states
      '--dsw-static-neutral-50': { light: '#fafdff', dark: '#fafdff' },
      '--dsw-static-neutral-100': { light: '#f4f9ff', dark: '#f4f9ff' },
      '--dsw-static-neutral-150': { light: '#ecf3fb', dark: '#ecf3fb' },
      '--dsw-static-neutral-200': { light: '#e3ecf7', dark: '#e3ecf7' },
      '--dsw-static-neutral-250': { light: '#dae6f3', dark: '#dae6f3' },
      '--dsw-static-neutral-300': { light: '#d2e0ef', dark: '#d2e0ef' },
      '--dsw-static-neutral-400': { light: '#a5b8cc', dark: '#a5b8cc' },
      '--dsw-static-neutral-500': { light: '#7f97ae', dark: '#7f97ae' },
      '--dsw-static-neutral-550': { light: '#657f97', dark: '#657f97' },
      '--dsw-static-neutral-600': { light: '#546b82', dark: '#546b82' },
      '--dsw-static-neutral-700': { light: '#3c5268', dark: '#3c5268' },
      '--dsw-static-neutral-800': { light: '#293d51', dark: '#293d51' },
      '--dsw-static-neutral-850': { light: '#213345', dark: '#213345' },
      '--dsw-static-neutral-900': { light: '#0f1c2a', dark: '#0f1c2a' },
      '--dsw-static-neutral-1000': { light: '#06101a', dark: '#06101a' },
      '--dsw-static-neutral-00': { light: '#ffffff', dark: '#ffffff' },
      // blue scale: selections and blue accents
      '--dsw-static-blue-50': { light: '#f2f8ff', dark: '#f2f8ff' },
      '--dsw-static-blue-75': { light: '#e8f3ff', dark: '#e8f3ff' },
      '--dsw-static-blue-100': { light: '#e0f0ff', dark: '#e0f0ff' },
      '--dsw-static-blue-300': { light: '#a8cef1', dark: '#a8cef1' },
      '--dsw-static-blue-400': { light: '#7db4e8', dark: '#7db4e8' },
      '--dsw-static-blue-450': { light: '#68a3e0', dark: '#68a3e0' },
      '--dsw-static-blue-500': { light: '#4f92d4', dark: '#4f92d4' },
      '--dsw-static-blue-600': { light: '#3a7cbf', dark: '#3a7cbf' },
      '--dsw-static-blue-800': { light: '#245a94', dark: '#245a94' },
      '--dsw-static-blue-900': { light: '#1c4f7e', dark: '#1c4f7e' },
      '--dsw-static-blue-950': { light: '#15293f', dark: '#15293f' },
      '--dsw-static-blue-50p': { light: '#edf5ff', dark: '#edf5ff' },
      // deepseek scale: links, focus ring, business state
      '--dsw-static-deepseek-50': { light: '#f0f7ff', dark: '#f0f7ff' },
      '--dsw-static-deepseek-100': { light: '#e5f1fd', dark: '#e5f1fd' },
      '--dsw-static-deepseek-200': { light: '#cfe3f7', dark: '#cfe3f7' },
      '--dsw-static-deepseek-300': { light: '#b3d2ee', dark: '#b3d2ee' },
      '--dsw-static-deepseek-400': { light: '#75b0e8', dark: '#75b0e8' },
      '--dsw-static-deepseek-450': { light: '#5b9ede', dark: '#5b9ede' },
      '--dsw-static-deepseek-500': { light: '#3273bd', dark: '#3273bd' },
      '--dsw-static-deepseek-600': { light: '#3f6da8', dark: '#3f6da8' },
      '--dsw-static-deepseek-800': { light: '#344a63', dark: '#344a63' },
      '--dsw-static-deepseek-900': { light: '#283a4e', dark: '#283a4e' },
      '--dsw-static-deepseek-700-delete': { light: '#335f8c', dark: '#335f8c' },
      // green scale: success
      '--dsw-static-green-100': { light: '#e5f8ef', dark: '#e5f8ef' },
      '--dsw-static-green-400': { light: '#5fb894', dark: '#5fb894' },
      '--dsw-static-green-500': { light: '#2f8a68', dark: '#2f8a68' },
      '--dsw-static-green-900': { light: '#1f3a30', dark: '#1f3a30' },
      '--dsw-static-green-500-a08': { light: '#2f8a6814', dark: '#2f8a6814' },
      '--dsw-static-green-500-a12': { light: '#2f8a681f', dark: '#2f8a681f' },
      // red scale: error
      '--dsw-static-red-50': { light: '#fff5f6', dark: '#fff5f6' },
      '--dsw-static-red-100': { light: '#ffe9ec', dark: '#ffe9ec' },
      '--dsw-static-red-400': { light: '#e88b96', dark: '#e88b96' },
      '--dsw-static-red-500': { light: '#d96a74', dark: '#d96a74' },
      '--dsw-static-red-600': { light: '#c0525c', dark: '#c0525c' },
      '--dsw-static-red-900': { light: '#4a2328', dark: '#4a2328' },
      '--dsw-static-red-400-a12': { light: '#e88b961f', dark: '#e88b961f' },
      '--dsw-static-red-600-a08': { light: '#c0525c14', dark: '#c0525c14' },
      // amber scale: warning
      '--dsw-static-amber-100': { light: '#fff2ce', dark: '#fff2ce' },
      '--dsw-static-amber-400': { light: '#d9a441', dark: '#d9a441' },
      '--dsw-static-amber-500': { light: '#96701c', dark: '#96701c' },
      '--dsw-static-amber-600': { light: '#8a6417', dark: '#8a6417' },
      '--dsw-static-amber-900': { light: '#3a2f1c', dark: '#3a2f1c' },
      // light-mode surfaces and primary action keep the pond blue visible
      '--dsw-alias-brand-primary': { light: '#3478c2', dark: '#f5faff' },
      '--dsw-alias-button-primary-hover': { light: '#2b66a8', dark: '#e6f0fb' },
      '--dsw-alias-bg-layer-2': { light: '#f5faff', dark: '#2b3f53' },
      '--dsw-specific-sidebar-fill': { light: '#eaf4ff', dark: '#1a2a3b' },
      // chrome: borders, menu material, brand sparkle, diff fills
      '--dsw-alias-border-l1': { light: '#2b4a7012', dark: '#ffffff0f' },
      '--dsw-alias-border-l2': { light: '#2b4a701f', dark: '#ffffff1f' },
      '--dsw-alias-border-l2-darkmode-thin': { light: '#2b4a701f', dark: '#ffffff0f' },
      '--dsw-alias-border-l3': { light: '#2b4a7026', dark: '#ffffff29' },
      '--dsw-alias-border-l4': { light: '#2b4a7033', dark: '#ffffff33' },
      '--dsw-alias-brand-primary-new-colorprimary-new-color': { light: '#3478c2', dark: '#5b9ede' },
      '--dsw-menu-surface-fill': { light: '#f8fbff94', dark: '#14243273' },
      '--dsw-alias-menu-group-header-fill': { light: '#f8fbfff0', dark: '#11202ff0' },
      '--dsw-specific-menu': { light: '#f8fbfff0', dark: '#162433f0' },
      '--dsw-alias-label-document-preview': { light: '#4a637c', dark: '#c2d5e8' },
      '--dsw-alias-file-diff-added-bg': { light: '#e6f6ee', dark: '#16302a' },
      '--dsw-alias-file-diff-added-gutter': { light: '#eef9f3', dark: '#122720' },
      '--dsw-alias-file-diff-added-marker': { light: '#2f8a68', dark: '#63c79e' },
      '--dsw-alias-file-diff-deleted-bg': { light: '#fdeef0', dark: '#33201f' },
      '--dsw-alias-file-diff-deleted-gutter': { light: '#fdf4f5', dark: '#281a1a' },
      '--dsw-alias-file-diff-deleted-marker': { light: '#c0525c', dark: '#f0909a' },
    }

${runtime}
var MODULE_SURFACE = ${JSON.stringify(moduleSurface)}
${absEventsPanel}
${absActivityPanel}
${absLab}
${skillsPanel}
${helloPanel}
${perceptionPanel}
${settingsPanel}
    var AVATAR_ASSET = ${JSON.stringify(avatarAsset)}
${avatarPlayer}
${avatarWidget}

    /**
     * Bridge between the fish panel and a real DSH Session.
     *
     * The panel lives in a root-scoped 'main' cell, so it gets no Session of its
     * own. This bridge creates (or reuses) one chat-only Session under the
     * "chonkyfish" agent preset, keeps a Client reference to it, sends prompts
     * through the Session API, and turns the Session event window into bubbles.
     * The Session log stays the source of truth; nothing is copied into
     * localStorage except the Session id.
     */
    var fishChat = null
    /** 侧栏未读数字（主动搭话）；与 core/modules/proactive/unread-label.js 保持一致。 */
    var proactiveUnread = 0
    var mainChatFocused = false
    var refreshPanellist = function () {}
    function applyProactiveUnread(count) {
      var next = Math.max(0, Math.floor(Number(count) || 0))
      if (next === proactiveUnread) return
      proactiveUnread = next
      refreshPanellist()
    }
    function formatProactiveNavLabel(base) {
      if (proactiveUnread <= 0) return base
      if (proactiveUnread > 99) return base + ' 99+'
      return base + ' ' + proactiveUnread
    }
    function reportPanelFocus(focused) {
      mainChatFocused = focused === true
      if (!fishChat || typeof fishChat.reportActiveSession !== 'function') return
      var sid = typeof fishChat.getSessionId === 'function' ? fishChat.getSessionId() : null
      if (typeof sid === 'string' && sid) fishChat.reportActiveSession(sid, mainChatFocused)
    }
    function pullProactiveUnread() {
      try {
        if (typeof fetch !== 'function' || (typeof document !== 'undefined' && document.hidden)) return
        var bridge = typeof window !== 'undefined' ? window.__CHONKYFISH_STATE__ : null
        var url = (bridge && bridge.proactiveEndpoint) || (RESOURCES.routes && RESOURCES.routes.proactive) || '/chonkyfish/proactive'
        fetch(url, { method: 'GET' }).then(function (response) {
          return response && response.ok ? response.json() : null
        }).then(function (data) {
          if (data && typeof data.unreadCount === 'number') applyProactiveUnread(data.unreadCount)
        }).catch(function () { /* ignore */ })
      } catch (error) {
        /* ignore */
      }
    }

    function createFishChat(ctx) {
      var STORAGE = RESOURCES.storageKeys
      var SESSION_KEY = STORAGE.session
      var WORKSPACE_KEY = STORAGE.workspace
      var POND_DIR_NAME = RESOURCES.workspaceName
      var PRESET = RESOURCES.preset
      var listeners = new Set()
      var voiceLocalInputListeners = new Set()
      var voiceControllerListeners = new Set()
      var voiceController = null
      var voiceResetBarrier = ChonkyFishVoiceBundle.createVoiceResetBarrier()
      var status = { phase: 'idle', error: null }
      var reference = null
      var binding = null
      var bindingSessionId = null
      var ensurePromise = null
      var voiceResetPromise = null
      var ensureGeneration = 0
      var unsubscribes = []
      var disposed = false
      var messageCache = { revision: -1, list: [] }
      var fishWorkspaceId = null
      var workspacePromise = null
      var voiceBindingRevision = 0

      function emit() {
        listeners.forEach(function (listener) {
          try {
            listener()
          } catch (error) {
            console.error('[chonkyfish] chat listener failed', error)
          }
        })
      }
      function setStatus(phase, error) {
        status = { phase: phase, error: error || null }
        emit()
      }
      function readStoredId() {
        try {
          return localStorage.getItem(SESSION_KEY)
        } catch (error) {
          return null
        }
      }
      function storeId(id) {
        try {
          localStorage.setItem(SESSION_KEY, id)
        } catch (error) {
          /* keep the live reference even when storage is blocked */
        }
      }
      function forgetStoredId() {
        try {
          localStorage.removeItem(SESSION_KEY)
        } catch (error) {
          /* ignore */
        }
      }
      // 告诉 Host「面板现在显示的是这条鱼鱼会话」。主动消息只投这一条会话，
      // 所以不会跑到别的会话、也不会新建会话。上报失败只影响主动消息，聊天照常。
      // panelFocused: true/false 时兼报主聊天选中态（未读清零 / 离开主入口）。
      function reportActiveSession(sessionId, panelFocused) {
        try {
          var bridge = typeof window !== 'undefined' ? window.__CHONKYFISH_STATE__ : null
          if (!bridge || typeof sessionId !== 'string' || sessionId === '') return
          if (typeof fetch !== 'function') return
          var endpoint = bridge.sessionEndpoint || RESOURCES.routes.session
          var payload = { sessionId: sessionId }
          if (panelFocused === true || panelFocused === false) payload.panelFocused = panelFocused
          fetch(endpoint, {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify(payload),
            keepalive: true,
          }).then(function (response) {
            if (!response || !response.ok || response.status === 204) return null
            return response.json()
          }).then(function (data) {
            if (data && typeof data.unreadCount === 'number') applyProactiveUnread(data.unreadCount)
          }).catch(function () {
            /* the panel works without the host route */
          })
        } catch (error) {
          /* best effort */
        }
      }
      function readWorkspaceId() {
        try {
          return localStorage.getItem(WORKSPACE_KEY)
        } catch (error) {
          return null
        }
      }
      function rememberWorkspaceId(id) {
        try {
          localStorage.setItem(WORKSPACE_KEY, id)
        } catch (error) {
          /* ignore */
        }
      }
      function forgetWorkspaceId() {
        try {
          localStorage.removeItem(WORKSPACE_KEY)
        } catch (error) {
          /* ignore */
        }
      }
      function listedWorkspaces() {
        try {
          var snapshot = ctx.workspaces.list.getSnapshot()
          return (snapshot && snapshot.items) || []
        } catch (error) {
          return []
        }
      }
      function workspaceEntry(id) {
        if (!id) return null
        var items = listedWorkspaces()
        for (var i = 0; i < items.length; i += 1) {
          if (items[i] && items[i].workspaceId === id) return items[i]
        }
        return null
      }
      // 面板只认资源模块注入的 canonical 工作区路径。历史遗留的软链工作区
      // （例如迁移前注册在 $DSH_HOME/小鱼塘 的条目）不能复用：DSH 校验会话
      // 归属时会 realpath(cwd) 与工作区记录路径严格比较，软链会让新建会话
      // 附件失败（session/workspace-attach-failed）。
      function reusableWorkspaceId(id, canonicalPath) {
        var entry = workspaceEntry(id)
        if (entry === null) return null
        if (!canonicalPath) return id
        return entry.path === canonicalPath ? id : null
      }
      function voicePresetMatches(targetBinding) {
        var session = targetBinding && targetBinding.session
        try {
          var projections = session && session.projections
          if (projections && typeof projections.faceOf === 'function') {
            var presetFace = projections.faceOf('agentPreset')
            if (presetFace && typeof presetFace.getSnapshot === 'function') {
              var projectedPreset = presetFace.getSnapshot()
              return typeof projectedPreset === 'string' && projectedPreset === PRESET
            }
          }
        } catch (error) {
          // Older DSH clients may not expose the projection face; use the
          // explicit selection event as a compatibility fallback below.
        }
        try {
          var eventSource = targetBinding && targetBinding.eventSource
          var snapshot = eventSource && eventSource.getSnapshot()
          var entries = snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : null
          if (!entries) return false
          for (var i = entries.length - 1; i >= 0; i -= 1) {
            var event = entries[i] && entries[i].event
            if (!event || event.type !== 'agent-preset/selected') continue
            var data = event.data
            if (typeof data === 'string') return data === PRESET
            if (!data || typeof data !== 'object' || Array.isArray(data)) return false
            var selected = data.agentPreset
            return typeof selected === 'string' && selected === PRESET
          }
          return false
        } catch (error) {
          return false
        }
      }
      function injectedPaths() {
        try {
          var bridge = typeof window !== 'undefined' ? window.__CHONKYFISH_STATE__ : null
          return bridge && bridge.paths && typeof bridge.paths === 'object' ? bridge.paths : null
        } catch (error) {
          return null
        }
      }
      // 工作区路径只从资源管理模块注入，客户端不自己拼 .dsh。
      function workspaceResourcePaths() {
        var injected = injectedPaths()
        if (injected && typeof injected.workspace === 'string' && injected.workspace) {
          return {
            workspace: injected.workspace,
            workspaceParent: typeof injected.workspaceParent === 'string' ? injected.workspaceParent : null,
            workspaceName: typeof injected.workspaceName === 'string' ? injected.workspaceName : POND_DIR_NAME,
          }
        }
        // 没有注入信息就不猜路径：让调用方退回「最近使用的工作区」。
        return null
      }
      async function ensureFishWorkspace() {
        var paths = workspaceResourcePaths()
        var canonical = paths ? paths.workspace : null
        if (fishWorkspaceId && reusableWorkspaceId(fishWorkspaceId, canonical)) return fishWorkspaceId
        if (workspacePromise) return workspacePromise
        workspacePromise = (async function () {
          var stored = readWorkspaceId()
          var storedId = reusableWorkspaceId(stored, canonical)
          if (storedId) {
            fishWorkspaceId = storedId
            return storedId
          }
          if (stored) forgetWorkspaceId()
          if (!paths) return undefined
          var items = listedWorkspaces()
          for (var i = 0; i < items.length; i += 1) {
            if (items[i] && items[i].path === paths.workspace) {
              fishWorkspaceId = items[i].workspaceId
              rememberWorkspaceId(fishWorkspaceId)
              return fishWorkspaceId
            }
          }
          var parent = paths.workspaceParent
          if (!parent && paths.workspace) parent = paths.workspace.replace(/[\/][^\/]*$/, '')
          if (!parent) return undefined
          try {
            await ctx.uiWorkspace.createDirectory(parent, paths.workspaceName || POND_DIR_NAME)
          } catch (error) {
            /* the folder may already exist; creating the workspace adopts it */
          }
          var created = await ctx.workspaces.create({ path: paths.workspace })
          var workspaceId = created && created.workspaceId
          if (!workspaceId) throw new Error('创建小鱼塘工作区失败')
          fishWorkspaceId = workspaceId
          rememberWorkspaceId(workspaceId)
          return workspaceId
        })()
        try {
          return await workspacePromise
        } catch (error) {
          workspacePromise = null
          fishWorkspaceId = null
          throw error
        }
      }
      function workspaceIdForChat() {
        try {
          var workspaceState = ctx.workspaces.list.getSnapshot()
          var workspaces = (workspaceState && workspaceState.items) || []
          if (!workspaces.length) return undefined
          var sessionState = ctx.sessions.list.getSnapshot()
          var ids = (sessionState && sessionState.ids) || []
          var newest = null
          for (var i = 0; i < ids.length; i += 1) {
            var summary = sessionState.byId[ids[i]]
            if (!summary || summary.removed) continue
            var stamp = summary.updatedAt || summary.createdAt || 0
            if (!newest || stamp > (newest.updatedAt || newest.createdAt || 0)) newest = summary
          }
          if (newest && newest.cwd) {
            for (var j = 0; j < workspaces.length; j += 1) {
              if (workspaces[j].path === newest.cwd) return workspaces[j].workspaceId
            }
          }
          return workspaces[0].workspaceId
        } catch (error) {
          console.error('[chonkyfish] cannot resolve a workspace', error)
          return undefined
        }
      }
      function textOfBlocks(blocks) {
        if (!Array.isArray(blocks)) return ''
        var text = ''
        for (var i = 0; i < blocks.length; i += 1) {
          var block = blocks[i]
          if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
        }
        return text
      }
      function displayText(role, text) {
        if (role !== 'user') return text
        var PREFIX = '【角色补充设定】'
        var MARKER = '【用户消息】'
        if (text.indexOf(PREFIX) !== 0) return text
        var markerIndex = text.indexOf(MARKER)
        if (markerIndex === -1) return text
        var rest = text.slice(markerIndex + MARKER.length)
        if (rest.charAt(0) === '\\n') rest = rest.slice(1)
        return rest
      }
      function timeOf(ms) {
        try {
          return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
        } catch (error) {
          return ''
        }
      }
      // The DingTalk body lives only in the tool arguments. Remember it until the result says the send was accepted.
      function ownerSendCall(event) {
        var data = event && event.data
        if (!event || event.type !== 'tool/call' || !data || data.name !== 'social_send_owner_message' || typeof data.callId !== 'string') return null
        var args = data.arguments
        if (typeof args === 'string') {
          try { args = JSON.parse(args) } catch (error) { return null }
        }
        if (!args || typeof args.text !== 'string' || !args.text) return null
        return { callId: data.callId, text: args.text }
      }
      function ownerSendAccepted(event) {
        var message = event && event.type === 'tool/result' && event.data && event.data.message
        if (!message || typeof message.toolCallId !== 'string' || message.isError === true) return null
        var raw = textOfBlocks(message.content)
        var parsed
        try { parsed = JSON.parse(raw) } catch (error) { return null }
        if (!parsed || parsed.ok !== true || parsed.status !== 'accepted') return null
        return message.toolCallId
      }
      function getMessages() {
        if (!binding) return []
        var windowSnapshot = binding.eventSource.getSnapshot()
        if (!windowSnapshot || !Array.isArray(windowSnapshot.entries)) return []
        if (windowSnapshot.revision === messageCache.revision) return messageCache.list
        var out = []
        var ownerSends = {}
        for (var i = 0; i < windowSnapshot.entries.length; i += 1) {
          var entry = windowSnapshot.entries[i]
          var event = entry && entry.event
          if (!event) continue
          var surfaceReplacement = false
          if (event.type === 'assistant/message' && event.surfaceOp && typeof event.surfaceOp === 'object' && event.surfaceOp.op === 'replace'
            && Number.isSafeInteger(event.surfaceOp.startSeq) && Number.isSafeInteger(event.surfaceOp.endSeq)) {
            out = out.filter(function (message) { return !(message._surfaceSeq >= event.surfaceOp.startSeq && message._surfaceSeq <= event.surfaceOp.endSeq) })
            surfaceReplacement = true
          }
          var role
          var raw
          if (event.type === 'user/message') {
            var source = event.data && event.data.source
            if (!source || source.kind !== 'user') continue
            role = 'user'
            raw = textOfBlocks(event.data && event.data.content)
          } else if (event.type === 'assistant/message') {
            role = 'fish'
            raw = textOfBlocks(event.data && event.data.message && event.data.message.content)
          } else {
            var called = ownerSendCall(event)
            if (called) ownerSends[called.callId] = called.text
            var accepted = ownerSendAccepted(event)
            if (!accepted || typeof ownerSends[accepted] !== 'string') continue
            role = 'fish'
            raw = ownerSends[accepted]
          }
          if (!raw) continue
          if (event.surfaceOp !== undefined && event.surfaceOp !== 'append' && !surfaceReplacement) continue
          var projected = { role: role, text: displayText(role, raw), time: timeOf(event.time), _surfaceSeq: event.seq }
          if (role === 'fish' && !surfaceReplacement && typeof bindingSessionId === 'string' && Number.isSafeInteger(event.seq) && event.seq >= 0) {
            projected.sourceRef = { sessionId: bindingSessionId, seq: event.seq }
          }
          out.push(projected)
        }
        var visible = out.map(function (message) {
          var projected = { role: message.role, text: message.text, time: message.time }
          if (message.sourceRef) projected.sourceRef = message.sourceRef
          return projected
        })
        messageCache = { revision: windowSnapshot.revision, list: visible }
        return visible
      }
      function isRunning() {
        if (!binding) return false
        try {
          return binding.session.getSnapshot().running === true
        } catch (error) {
          return false
        }
      }
      function attach(nextReference, sessionId) {
        // 会话刚绑定时若已在主聊天，补报 focus:true（清零）；否则不改 Host focus。
        reference = nextReference
        binding = nextReference.binding
        bindingSessionId = sessionId
        voiceBindingRevision += 1
        unsubscribes.push(binding.eventSource.subscribe(emit))
        unsubscribes.push(binding.session.subscribe(emit))
        reportActiveSession(sessionId, mainChatFocused ? true : undefined)
      }
      function releaseReference() {
        for (var i = 0; i < unsubscribes.length; i += 1) {
          try {
            unsubscribes[i]()
          } catch (error) {
            /* ignore */
          }
        }
        unsubscribes = []
        if (reference) {
          try {
            reference.release()
          } catch (error) {
            /* ignore */
          }
        }
        reference = null
        binding = null
        bindingSessionId = null
      }
      async function ensure() {
        if (disposed) throw new Error('大肥鱼面板已关闭')
        if (voiceResetBarrier.isResetting()) throw Object.assign(new Error('大肥鱼会话正在切换，请稍后重试'), { code: 'VOICE_TARGET_RESETTING', outcome: 'not_applied' })
        if (binding) return binding
        if (ensurePromise) return ensurePromise
        var generation = ensureGeneration
        ensurePromise = (async function () {
          setStatus('connecting')
          var pondWorkspaceId
          try {
            pondWorkspaceId = await ensureFishWorkspace()
          } catch (error) {
            console.warn('[chonkyfish] 小鱼塘工作区创建失败，暂时使用最近的项目', error)
          }
          if (generation !== ensureGeneration || voiceResetBarrier.isResetting()) throw Object.assign(new Error('大肥鱼会话正在切换，请稍后重试'), { code: 'VOICE_TARGET_RESETTING', outcome: 'not_applied' })
          var stored = readStoredId()
          if (stored) {
            try {
              var existing = ctx.sessions.retain(stored, { source: 'controllerOperation' })
              await existing.ready
              if (generation !== ensureGeneration || voiceResetBarrier.isResetting()) { existing.release(); throw Object.assign(new Error('大肥鱼会话正在切换，请稍后重试'), { code: 'VOICE_TARGET_RESETTING', outcome: 'not_applied' }) }
              attach(existing, stored)
              setStatus('ready')
              return binding
            } catch (error) {
              if (generation !== ensureGeneration || voiceResetBarrier.isResetting()) throw error
              forgetStoredId()
            }
          }
          var workspaceId = pondWorkspaceId || workspaceIdForChat()
          if (!workspaceId) throw new Error('找不到可用的 DSH 工作区')
          var created = await ctx.uiWorkspace.connectWorkspace(workspaceId, { agentPreset: PRESET })
          if (generation !== ensureGeneration || voiceResetBarrier.isResetting()) throw Object.assign(new Error('大肥鱼会话正在切换，请稍后重试'), { code: 'VOICE_TARGET_RESETTING', outcome: 'not_applied' })
          storeId(created)
          var next = ctx.sessions.retain(created, { source: 'controllerOperation' })
          await next.ready
          if (generation !== ensureGeneration || voiceResetBarrier.isResetting()) { next.release(); throw Object.assign(new Error('大肥鱼会话正在切换，请稍后重试'), { code: 'VOICE_TARGET_RESETTING', outcome: 'not_applied' }) }
          attach(next, created)
          setStatus('ready')
          return binding
        })()
        try {
          return await ensurePromise
        } catch (error) {
          setStatus('error', error)
          ensurePromise = null
          throw error
        }
      }
      // Voice may only address the canonical fish pond Session. Unlike the
      // chat panel, this strict path never falls back to a recent workspace.
      function getVoiceTarget(runtimeId) {
        if (voiceResetBarrier.isResetting()) return null
        var paths = workspaceResourcePaths()
        var canonicalPath = paths && paths.workspace
        if (!canonicalPath || typeof runtimeId !== 'string' || !runtimeId || !binding || !reference) return null
        var sessionId = bindingSessionId
        if (!sessionId) return null
        var state = ctx.sessions.list.getSnapshot()
        var summary = state && state.byId && state.byId[sessionId]
        if (!summary || summary.removed || summary.cwd !== canonicalPath || !voicePresetMatches(binding)) return null
        var workspace = workspaceEntry(fishWorkspaceId)
        if (!workspace || workspace.path !== canonicalPath) return null
        return { runtimeId: runtimeId, conversationId: sessionId, bindingRevision: String(voiceBindingRevision) }
      }
      function getVoiceBinding(ref) {
        if (voiceResetBarrier.isResetting() || !ref || !binding || !reference || String(voiceBindingRevision) !== ref.bindingRevision) return null
        var sessionId = bindingSessionId
        if (!sessionId || ref.conversationId !== sessionId) return null
        var paths = workspaceResourcePaths()
        var state = ctx.sessions.list.getSnapshot()
        var summary = state && state.byId && state.byId[sessionId]
        if (!paths || !paths.workspace || !summary || summary.removed || summary.cwd !== paths.workspace || !voicePresetMatches(binding)) return null
        var workspace = workspaceEntry(fishWorkspaceId)
        if (!workspace || workspace.path !== paths.workspace) return null
        return { session: binding.session, eventSource: binding.eventSource, sessionId: sessionId }
      }
      async function retainVoiceBinding(ref) {
        var current = getVoiceBinding(ref)
        if (!current) return null
        var retained = ctx.sessions.retain(current.sessionId, { source: 'controllerOperation' })
        try {
          await retained.ready
          var paths = workspaceResourcePaths()
          var state = ctx.sessions.list.getSnapshot()
          var summary = state && state.byId && state.byId[current.sessionId]
          if (!paths || !paths.workspace || !summary || summary.removed || summary.cwd !== paths.workspace || !voicePresetMatches(retained.binding) || String(voiceBindingRevision) !== ref.bindingRevision) {
            retained.release()
            return null
          }
          return { session: retained.binding.session, eventSource: retained.binding.eventSource, sessionId: current.sessionId, release: function () { retained.release() } }
        } catch (error) {
          try { retained.release() } catch (ignored) {}
          throw error
        }
      }
      async function send(text) {
        var current = await ensure()
        var foregroundTarget = null
        var foregroundExpected = null
        try {
          foregroundTarget = await voiceController?.foregroundTarget?.()
          if (foregroundTarget && voiceController?.foreground?.inspect) {
            var observed = await voiceController.foreground.inspect(foregroundTarget)
            if (observed?.available === true) foregroundExpected = observed.expected
          }
        } catch (error) { foregroundExpected = null }
        var submission = current.session.beginSubmission({ text: text, mode: 'steer', attachments: [] })
        var localInput = { sessionId: bindingSessionId, bindingRevision: String(voiceBindingRevision), requestId: submission.requestId }
        function emitVoiceLocalInput(state) {
          var event = { sessionId: localInput.sessionId, bindingRevision: localInput.bindingRevision, requestId: localInput.requestId, state: state }
          voiceLocalInputListeners.forEach(function (listener) { try { listener(event) } catch (error) { console.error('[chonkyfish] voice keyboard observer failed', error) } })
        }
        var preAdmissionCodes = { 'gateway/bad-request': true, 'session/invalid-time-zone': true, 'session/attachment-invalid': true, 'session/not-found': true, 'session/agent-busy': true, 'session/model-unavailable': true, 'subagent/attachment-invalid': true }
        emitVoiceLocalInput('prepared')
        try {
          var result = await current.session.prompt([{ type: 'text', text: text }], 'steer', undefined, submission.requestId)
          if (!result || result.ok !== true) {
            var failure = result && result.error
            throw Object.assign(new Error(failure && (failure.message || failure.code) ? failure.message || failure.code : '发送失败'), {
              code: failure && failure.code,
              outcome: failure && failure.outcome || 'unknown',
            })
          }
          if (result.value && result.value.accepted === true) {
            emitVoiceLocalInput('accepted')
            if (foregroundTarget && foregroundExpected && voiceController?.foreground?.interrupt) {
              var interruptionId = 'typed-interruption:' + submission.requestId
              var foregroundResult = null
              try {
                foregroundResult = await voiceController.foreground.interrupt({ conversationRef: foregroundTarget, interruptionId: interruptionId, expected: foregroundExpected, acceptedInputId: submission.requestId, acceptedSubmissionId: submission.requestId })
              } catch (error) { console.warn('[chonkyfish] accepted text could not conditionally interrupt foreground generation', error) }
              if (foregroundResult?.status !== 'applied' && foregroundResult?.status !== 'stale' && voiceController.foreground.query) {
                for (var queryAttempt = 0; queryAttempt < 2; queryAttempt++) {
                  try {
                    foregroundResult = await voiceController.foreground.query({ conversationRef: foregroundTarget, interruptionId: interruptionId })
                    if (foregroundResult?.status === 'applied' || foregroundResult?.status === 'stale') break
                  } catch (error) { foregroundResult = { status: 'outcome-unknown', reason: 'receipt-query-failed', interruptionId: interruptionId } }
                }
              }
            }
            return { accepted: true, foreground: foregroundExpected ? undefined : { status: 'unavailable', reason: 'foreground-generation-unobserved' } }
          }
        } catch (error) {
          if (preAdmissionCodes[error && error.code] === true) {
            try { submission.abandon && submission.abandon() } catch (ignored) {}
            emitVoiceLocalInput('rejected')
          }
          throw error
        }
      }
      function onVoiceLocalInput(listener) {
        if (typeof listener !== 'function') throw new TypeError('voice local input listener must be a function')
        voiceLocalInputListeners.add(listener)
        return function () { voiceLocalInputListeners.delete(listener) }
      }
      function onVoiceReset(listener) {
        return voiceResetBarrier.subscribe(listener)
      }
      function setVoiceController(next) {
        voiceController = next || null
        voiceControllerListeners.forEach(function (listener) { try { listener(voiceController) } catch (error) { console.error('[chonkyfish] voice controller observer failed', error) } })
      }
      function clearVoiceController(expected) {
        if (voiceController === expected) setVoiceController(null)
      }
      function onVoiceController(listener) {
        if (typeof listener !== 'function') throw new TypeError('voice controller listener must be a function')
        voiceControllerListeners.add(listener)
        try { listener(voiceController) } catch (error) { console.error('[chonkyfish] voice controller observer failed', error) }
        return function () { voiceControllerListeners.delete(listener) }
      }
      function isVoiceResetting() {
        return voiceResetBarrier.isResetting() || !!voiceResetPromise
      }
      async function reset() {
        if (voiceResetPromise) return voiceResetPromise
        ensureGeneration += 1
        var pendingEnsure = ensurePromise
        var previousSessionId = bindingSessionId
        var previousRevision = String(voiceBindingRevision)
        voiceResetPromise = voiceResetBarrier.run({ sessionId: previousSessionId, bindingRevision: previousRevision }, async function () {
          if (pendingEnsure) { try { await pendingEnsure } catch (ignored) {} }
          releaseReference()
          forgetStoredId()
          ensurePromise = null
          messageCache = { revision: -1, list: [] }
          setStatus('idle')
        }).then(function () {
          return ensure()
        })
        try { return await voiceResetPromise }
        catch (error) {
          ensurePromise = null
          throw error
        } finally { voiceResetPromise = null }
      }
      function onChange(listener) {
        listeners.add(listener)
        return function () {
          listeners.delete(listener)
        }
      }
      function getStatus() {
        return status
      }
      function dispose() {
        disposed = true
        releaseReference()
        setVoiceController(null)
        listeners.clear()
        voiceLocalInputListeners.clear()
        voiceControllerListeners.clear()
        ensurePromise = null
      }
      return {
        ensure: ensure,
        getVoiceTarget: getVoiceTarget,
        getVoiceBinding: getVoiceBinding,
        retainVoiceBinding: retainVoiceBinding,
        onVoiceLocalInput: onVoiceLocalInput,
        onVoiceReset: onVoiceReset,
        isVoiceResetting: isVoiceResetting,
        setVoiceController: setVoiceController,
        clearVoiceController: clearVoiceController,
        onVoiceController: onVoiceController,
        send: send,
        reset: reset,
        getMessages: getMessages,
        isRunning: isRunning,
        getStatus: getStatus,
        onChange: onChange,
        getSessionId: function () { return bindingSessionId },
        reportActiveSession: reportActiveSession,
        dispose: dispose,
      }
    }

    /**
     * One main panel per sidebar entry: mount the same ported page into its own
     * shadow tree. The chat entry gets the DSH Session bridge; the section
     * entries mount their standalone page (wallet / persona / senses / diary /
     * social) inside the same shell and pass no bridge.
     */
    function createExternalPage(url) {
      return function ExternalPage() {
        return h('iframe', {
          src: url,
          title: url,
          style: { display: 'block', width: '100%', height: '100%', border: '0', background: '#fff' },
        })
      }
    }

    function createPanelPage(view) {
      return function FishPanelPage() {
        var hostRef = React.useRef(null)

        React.useEffect(function () {
          reportPanelFocus(view === 'chat')
          var host = hostRef.current
          if (!host) return undefined
          var shadow
          try {
            shadow = host.shadowRoot || host.attachShadow({ mode: 'open' })
          } catch (error) {
            console.error('[chonkyfish] shadow root unavailable', error)
            host.textContent = '大肥鱼面板无法初始化：当前浏览器不支持 Shadow DOM。'
            return undefined
          }

          shadow.innerHTML = ''
          var style = document.createElement('style')
          style.textContent = CSS
          var wrap = document.createElement('div')
          wrap.className = 'dfy-page'
          wrap.innerHTML = PAGE_HTML
          shadow.appendChild(style)
          shadow.appendChild(wrap)

          var chat = view === 'chat' ? fishChat : null
          var dispose = function () {}
          try {
            dispose = mountChonkyFishPage(wrap, chat, { view: view }) || dispose
          } catch (error) {
            console.error('[chonkyfish] page mount failed', error)
            wrap.textContent = '大肥鱼面板初始化失败：' + (error && error.message ? error.message : String(error))
          }

          return function () {
            try {
              dispose()
            } catch (error) {
              console.error('[chonkyfish] page dispose failed', error)
            }
            shadow.innerHTML = ''
            if (view === 'chat') reportPanelFocus(false)
          }
        }, [])

        return h('div', {
          ref: hostRef,
          className: 'chonkyfish-host',
          style: { display: 'block', height: '100%', minHeight: 0, overflow: 'hidden' },
        })
      }
    }

    /**
     * Sidebar glyphs: each follows the host's icon color. Stroke icons reuse the
     * design's own symbol geometry; the fish stays filled.
     */
    function makePanelIcon(parts, filled) {
      return function PanelIcon(props) {
        var size = (props && props.size) || 18
        var active = props && props.active === true
        var style = { display: 'block', opacity: active ? 1 : 0.82 }
        if (filled) {
          style.fill = 'currentColor'
        } else {
          style.fill = 'none'
          style.stroke = 'currentColor'
          style.strokeWidth = 1.7
          style.strokeLinecap = 'round'
          style.strokeLinejoin = 'round'
        }
        return h('svg', {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          focusable: false,
          style: style,
        }, parts)
      }
    }

    var ICON_CHAT = makePanelIcon([
      h('path', {
        key: 'body',
        fill: 'currentColor',
        fillRule: 'evenodd',
        clipRule: 'evenodd',
        d: 'M2.6 12.2c2.3 3.9 6 6.1 9.9 6.1 4.7 0 8.1-3 9.2-6.1-1.1-3.1-4.5-6.1-9.2-6.1-3.9 0-7.6 2.2-9.9 6.1Zm15 0a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 0 1 2.8 0Z',
      }),
      h('path', {
        key: 'tail',
        fill: 'currentColor',
        d: 'M8.3 6.5c-.8-1.5-.7-2.6.4-3.5.3 1.1.9 1.7 1.7 2.1a8.6 8.6 0 0 1-2.1 1.4Z',
      }),
    ], true)

    var ICON_WALLET = makePanelIcon([
      h('rect', { key: 'body', x: 3, y: 6, width: 18, height: 15, rx: 3 }),
      h('path', { key: 'flap', d: 'M3 9V6a3 3 0 0 1 3-3h11' }),
      h('path', { key: 'clasp', d: 'M17 14h4' }),
    ])

    var ICON_PERSONA = makePanelIcon([
      h('circle', { key: 'head', cx: 12, cy: 8, r: 3.4 }),
      h('path', { key: 'body', d: 'M5 20c.8-3.8 3.5-6 7-6s6.2 2.2 7 6' }),
    ])

    var ICON_SENSE = makePanelIcon([
      h('path', { key: 'spark', d: 'M11 3l1.7 5.1L18 10l-5.3 1.9L11 17l-1.7-5.1L4 10l5.3-1.9z' }),
      h('path', { key: 'star', d: 'M18 16l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7z' }),
    ])

    var ICON_DIARY = makePanelIcon([
      h('path', { key: 'book', d: 'M7 3h11a2 2 0 0 1 2 2v16H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z' }),
      h('path', { key: 'spine', d: 'M8 3v18' }),
      h('path', { key: 'lines', d: 'M11 8h6M11 12h6M11 16h4' }),
    ])

    var ICON_SKILLS = makePanelIcon([
      h('path', { key: 'book', d: 'M12 5C8 2 4 3 3 4v15c3-2 6-1 9 1 3-2 6-3 9-1V4c-3-2-6-1-9 1Z' }),
      h('path', { key: 'spine', d: 'M12 5v15M6 8l3 1M6 12l3 1M15 9l3-1M15 13l3-1' }),
    ])

    var ICON_SETTINGS = makePanelIcon([
      h('path', { key: 'gear', d: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z' }),
      h('path', { key: 'shape', d: 'm19.4 15 .1.1a1.7 1.7 0 1 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 1 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 1 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 1 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 1 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 1 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 1 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 1 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z' }),
    ])

    var ICON_SOCIAL = makePanelIcon([
      h('rect', { key: 'frame', x: 3, y: 3, width: 18, height: 18, rx: 2 }),
      h('path', { key: 'split', d: 'M9 3v18' }),
    ])

    /**
     * Sidebar entries. Each id addresses the main panel with the same id, so the
     * layout can switch both together; the fish chat stays first.
     */
    var PANELS = [
      { id: 'chonkyfish', view: 'chat', label: 'nav', icon: ICON_CHAT, order: 20 },
      { id: 'chonkyfish-wallet', view: 'wallet', label: 'navWallet', icon: ICON_WALLET, order: 21 },
      { id: 'chonkyfish-persona', view: 'settings', label: 'navPersona', icon: ICON_PERSONA, order: 22 },
      { id: 'chonkyfish-diary', view: 'diary', label: 'navDiary', icon: ICON_DIARY, order: 24 },
      { id: 'chonkyfish-social', view: 'social', label: 'navSocial', icon: ICON_SOCIAL, order: 25 },
      { id: 'chonkyfish-skills', view: 'skills', label: 'navSkills', icon: ICON_SKILLS, order: 25.5 },
      { id: 'abs-lab', view: 'abs', label: 'navAbs', icon: ICON_SENSE, order: 26 },
      { id: 'chonkyfish-settings', view: 'preferences', label: 'navSettings', icon: ICON_SETTINGS, order: 27 },
      { id: 'chonkyfish-models', view: 'models', label: 'navModels', icon: ICON_SETTINGS, order: 28 },
      { id: 'chonkyfish-mcp', view: 'mcp', label: 'navMcp', icon: ICON_SKILLS, order: 29 },
    ]

    function apply(ctx) {
      var t = ctx.locale.bind(NS)

      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: zh, en: en })
      }, 'chonkyfish: dictionaries')

      // Real DSH chat bridge: one chat-only Session under the "chonkyfish"
      // agent preset. The Session log owns the messages; this layer only keeps
      // a Client reference while the plugin is mounted.
      var chatBridge = createFishChat(ctx)
      fishChat = chatBridge
      ctx.effect(function () {
        return function () {
          chatBridge.dispose()
          if (fishChat === chatBridge) fishChat = null
        }
      }, 'chonkyfish: DSH chat bridge')

      // Skin the whole harness: one token override layer under this plugin's
      // id. Disposing the effect (plugin unload) removes exactly this layer.
      ctx.effect(function () {
        return ctx.theme.overrideTokens(SKIN_SOURCE, SKIN)
      }, 'chonkyfish: fish-pond skin')

      // One flat sidebar entry per destination (the shipped sidebar has no
      // submenu API): each registration's id also addresses its main panel.
      // Global additive overlay: survives panel switches and stays click-through.
      var AvatarWidget = createAvatarComponent(t)
      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register({ name: 'shell.overlay', id: 'chonkyfish-avatar', order: -100, locale: NS }, AvatarWidget)
      })
      var VoiceOverlay = ChonkyFishVoiceBundle.createVoiceOverlay(ctx, chatBridge, RESOURCES.routes)
      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register({ name: 'shell.overlay', id: 'chonkyfish-voice', order: -90, locale: NS }, VoiceOverlay)
      })
      ctx.slots.inject('main', function () {
        return PANELS.map(function (panel) {
          return ctx.slots.register({
            name: 'main',
            key: panel.id,
            locale: NS,
          }, createHelloGate(panel.view === 'abs' ? AbsLabPage : panel.view === 'skills' ? createSafeSkillsPage(t) : panel.view === 'preferences' ? createMigrationSettings(t) : panel.view === 'models' ? createExternalPage(RESOURCES.routes.modelsPage) : panel.view === 'mcp' ? createExternalPage(RESOURCES.routes.mcpPage) : createPanelPage(panel.view), t))
        })
      })

      // DSH 仅在 panellist 条目变化 / locale 变化时 resolve label；未读变了要重注册。
      ctx.slots.inject('sidebar.panellist', function () {
        var alive = true
        var disposers = []
        function remount() {
          for (var i = 0; i < disposers.length; i += 1) {
            try { disposers[i]() } catch (error) { /* ignore */ }
          }
          disposers = []
          if (!alive) return
          disposers = PANELS.map(function (panel) {
            return ctx.slots.register({
              name: 'sidebar.panellist',
              id: panel.id,
              order: panel.order,
              label: function () {
                var base = t(panel.label)
                return panel.id === 'chonkyfish' ? formatProactiveNavLabel(base) : base
              },
              locale: NS,
            }, panel.icon)
          })
        }
        remount()
        refreshPanellist = remount
        return function () {
          alive = false
          refreshPanellist = function () {}
          for (var j = 0; j < disposers.length; j += 1) {
            try { disposers[j]() } catch (error) { /* ignore */ }
          }
          disposers = []
        }
      })

      ctx.effect(function () {
        var stopped = false
        function tick() {
          if (stopped) return
          pullProactiveUnread()
        }
        tick()
        var timer = setInterval(tick, 8000)
        function onVisibility() {
          if (!document.hidden) tick()
        }
        document.addEventListener('visibilitychange', onVisibility)
        return function () {
          stopped = true
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, 'chonkyfish: proactive unread poll')
    }

    return { apply: apply, inject: ['slots', 'locale', 'theme', 'sessions', 'workspaces', 'uiWorkspace', 'remote'] }
  },
})
`

// Keep the ESM voice sources in their own esbuild graph; inject its finished
// browser bundle into the Client factory only after the legacy shell template
// has been rendered, so no imports are string-concatenated into a faux module.
const marker = '    /*__CHONKYFISH_VOICE_BUNDLE__*/'
if (!moduleSource.includes(marker)) throw new Error('voice bundle injection marker is missing')
const bundledModuleSource = moduleSource.replace(marker, voiceBundle)

writeFileSync(join(root, 'client.js'), bundledModuleSource)
console.log(`client.js written (${(bundledModuleSource.length / 1024).toFixed(1)} KiB) from ${sourcePath}`)
