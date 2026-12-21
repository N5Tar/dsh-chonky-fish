import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { DESKTOP, ROUTES } from '../../../../core/contracts/spec.js'
import { embeddedPageHtml } from '../../embedded-page.js'
import { homePageHtml } from '../../home-page.js'
import { installPage, installUiAssets } from '../../modules/pages.js'
import { settingsPageHtml } from '../../pages/settings-page.js'
import { pluginsPageHtml } from '../../plugins-page.js'

function entry(id, title, views = [], options = {}) {
  return { id, title, views, group: '日常陪伴', permissions: [], requires: [], enabled: true, status: 'active', ...options }
}

function catalog(...plugins) {
  const active = plugins.filter(p => ['active', 'readonly'].includes(p.status)).map(p => p.id)
  return { revision: 'revision-1', active, plugins }
}

const management = entry('desktop.plugins', '插件管理', ['plugins'], { group: '桌面', required: true })
const chat = entry('companion.chat', '悄悄话', ['chat'], { permissions: ['会话读写'] })

function runScripts(html, { window = {}, buttons = [] } = {}) {
  const requests = []
  const nodes = new Map()
  const document = {
    getElementById(id) {
      if (!html.includes(`id="${id}"`)) return null
      if (!nodes.has(id)) nodes.set(id, {
        value: '', addEventListener(event, handler) { this[event] = handler }, setAttribute() {},
      })
      return nodes.get(id)
    },
    querySelectorAll(selector) { return selector === 'button[data-plugin]' ? buttons : [] },
    addEventListener() {},
  }
  const context = vm.createContext({
    document, window, mountChonkyFishPage() {},
    fetch(url) { requests.push(url); return new Promise(() => {}) },
  })
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(code, context)
  return { requests, nodes }
}

test('管理页显示权限、传递依赖、待重启和故障原因，只有原生桥可发起变更', () => {
  const data = catalog(management, chat,
    entry('companion.schedule', '日程', ['schedule'], { requires: [chat.id] }),
    entry('companion.diary', '日记', ['diary'], { requires: ['companion.schedule'] }),
    entry('companion.skills', '技能', ['skills'], { pendingRestart: true, enabled: false }),
    entry('companion.voice', '语音', [], { status: 'failed', error: '读取失败 <script>throw 1</script>' }))
  data.revision = '</script><script>throw 1</script>'
  const html = pluginsPageHtml({ catalog: data })
  assert.match(html, /会话读写/)
  assert.match(html, /停用后也将无法加载　日程、日记/)
  assert.match(html, /重启后停用/)
  assert.match(html, /读取失败 &lt;script&gt;/)
  assert.doesNotMatch(html, /data-plugin="desktop\.plugins"/)
  assert.match(html, /disabled\s+aria-label="停用悄悄话" data-plugin="companion.chat" data-enabled="false"/)
  const button = { disabled: true, dataset: { plugin: chat.id, enabled: 'false' }, addEventListener(type, fn) { this[type] = fn } }
  runScripts(html, { buttons: [button] })
  assert.equal(button.disabled, true)
  assert.equal(button.click, undefined)
  const messages = []
  const window = { webkit: { messageHandlers: { desktopPlugins: { postMessage(value) { messages.push({ ...value }) } } } } }
  const { requests } = runScripts(html, { buttons: [button], window })
  assert.equal(button.disabled, false)
  button.click()
  assert.deepEqual(messages, [{ id: chat.id, enabled: false, revision: data.revision }])
  assert.deepEqual(requests, [])
})

test('主页与快捷导航以已加载视图为准，停用或故障的端点不发请求', () => {
  const hostMode = { catalog: catalog(management, entry('desktop.home', '概览主页', ['home']),
    entry('companion.chat', '悄悄话', ['chat'], { enabled: true, status: 'disabled', pendingRestart: true }),
    entry('companion.skills', '技能', ['skills'], { enabled: false, pendingRestart: true }),
    entry('connections.mcp', '外部 MCP', ['mcp'], { status: 'failed' })) }
  const html = homePageHtml({ hostMode })
  assert.ok(html.includes(`href="${DESKTOP.routes.plugins}"`))
  assert.ok(html.includes(`href="${DESKTOP.routes.skillsPage}"`))
  assert.ok(!html.includes('view=chat') && !html.includes(ROUTES.mcpPage))
  assert.deepEqual(runScripts(html).requests, [ROUTES.skills + '?action=list&limit=1'])
  const recovery = pluginsPageHtml({ catalog: catalog(management) })
  assert.ok(!recovery.includes(`href="${DESKTOP.routes.page}"`))
})

test('依赖未启用时给出原因，授权变更和只读状态分别展示', () => {
  const data = catalog(management, { ...chat, status: 'disabled', enabled: false },
    entry('companion.voice', '语音', [], { requires: [chat.id], enabled: false, status: 'disabled' }),
    entry('companion.pi', 'Pi', [], { status: 'disabled', enabled: false, permissions: ['full-access'], error: '权限变化' }),
    entry('companion.skills', '技能', ['skills'], { status: 'readonly' }),
    entry('desktop.migration', '迁移', [], { status: 'blocked', error: '由 DSH 托管' }))
  const hostMode = { catalog: data, readOnly: true }
  const html = pluginsPageHtml({ catalog: data, hostMode })
  assert.match(html, /需先启用　悄悄话/)
  assert.doesNotMatch(html, /data-plugin="companion\.voice"/)
  assert.match(html, /需重新授权/)
  assert.match(html, /无沙箱/)
  assert.match(html, /data-status="readonly"/)
  const settings = settingsPageHtml({ hostMode })
  assert.match(settings, /id="migration-status-btn" disabled/)
  assert.deepEqual(runScripts(settings).requests, [ROUTES.config])
})

test('设置页可任意组合语音、日程、资料迁移与防休眠，未启用的控件和请求均不产生', () => {
  const ids = ['companion.voice', 'companion.schedule', 'desktop.migration', 'desktop.preferences']
  const controls = ['tab-btn-voice', 'tab-btn-schedule', 'tab-btn-transfer', 'desktop-sleep-switch']
  const routes = [ROUTES.voiceSettings, ROUTES.schedule, ROUTES.migrationStatus, DESKTOP.routes.preferences]
  for (let mask = 0; mask < 16; mask++) {
    const active = ids.filter((_, index) => mask & (1 << index))
    const hostMode = { catalog: catalog(...active.map(id => entry(id, id)), entry('companion.memory', '记忆')) }
    const html = settingsPageHtml({ hostMode })
    const { requests, nodes } = runScripts(html)
    assert.match(html, /"key":"memory"/)
    assert.doesNotMatch(html, /"key":"eventEngine"/)
    for (const id of controls.slice(0, 3)) nodes.get(id)?.click()
    for (const [index, id] of ids.entries()) {
      assert.equal(html.includes(`id="${controls[index]}"`), active.includes(id), id)
      assert.equal(requests.includes(routes[index]), active.includes(id), id)
    }
  }
})

test('共享嵌入页不提供已停用的弹窗、语音、模型与主动会话上报', () => {
  const hostMode = { catalog: catalog(chat, entry('companion.state', '状态')) }
  const templateHtml = readFileSync(new URL('../../../dsh/ui/original.html', import.meta.url), 'utf8')
  const html = embeddedPageHtml({ view: 'chat', hostMode, templateHtml, resources: { routes: ROUTES },
    stateBridge: { hostMode, routes: ROUTES, sessionEndpoint: ROUTES.session } })
  for (const id of ['social-button', 'wallet-button', 'pet-wallet', 'feed-button', 'sense-button', 'diary-button',
    'settings-button', 'desktop-model-select', 'voice-button']) assert.ok(!html.includes(`id="${id}"`), id)
  for (const route of [DESKTOP.routes.voiceBundle, ROUTES.diary, ROUTES.session, ROUTES.models]) assert.ok(!html.includes(route), route)
  assert.ok(!html.includes(hostMode.catalog.revision))
  assert.deepEqual(runScripts(html).requests, [])
})

test('按插件登记、卸载精确路由，管理页拒绝 HTTP 写操作，捕获最新修订', () => {
  const routes = new Map()
  const runtime = { routes: { register({ kind, path, handler }) {
    assert.equal(kind, 'exact')
    if (routes.has(path)) throw new Error('重复注册')
    routes.set(path, handler)
    return () => routes.delete(path)
  } } }
  const hostMode = { catalog: catalog(management) }
  const assets = installUiAssets(runtime)
  const page = installPage(runtime, { hostMode }, 'plugins')
  assert.equal(routes.size, 4)
  const handle = routes.get(DESKTOP.routes.plugins)
  for (const [method, status] of [['GET', 200], ['HEAD', 200], ['POST', 405]]) {
    hostMode.catalog.revision = 'revision-2'
    const response = { writeHead(code) { this.code = code }, end(html) { this.html = html } }
    handle({ method }, response)
    assert.equal(response.code, status)
    if (method === 'GET') assert.match(response.html, /revision-2/)
    if (method === 'HEAD') assert.equal(response.html, undefined)
  }
  page.close()
  assert.equal(routes.size, 3)
  assets.close()
  assert.equal(routes.size, 0)
  routes.set(DESKTOP.routes.uiComponentsJs, () => {})
  assert.throws(() => installUiAssets(runtime), /重复注册/)
  assert.deepEqual([...routes.keys()], [DESKTOP.routes.uiComponentsJs])
})

test('宠物陪伴侧栏顶部与工作台切换器一致，点击宠物陪伴默认指向对话页', () => {
  const work = entry('work.workspace', '工作台', [])
  const home = entry('desktop.home', '概览主页', ['home'])
  const hostMode = { catalog: catalog(management, home, chat, work) }
  const homeHtml = homePageHtml({ hostMode })
  assert.match(homeHtml, /<nav class="cf-segmented page-switch" aria-label="切换页面">/)
  assert.match(homeHtml, /class="cf-seg-btn is-active" aria-current="page" href="\/page\?view=chat"[^>]*>.*宠物陪伴<\/a>/)
  assert.match(homeHtml, /class="cf-seg-btn" data-open-work="home" hidden>.*工作台<\/button>/)
  assert.doesNotMatch(homeHtml, /Desktop Studio/)

  const templateHtml = readFileSync(new URL('../../../dsh/ui/original.html', import.meta.url), 'utf8')
  const chatHtml = embeddedPageHtml({
    view: 'chat', hostMode, templateHtml, resources: { routes: ROUTES },
    stateBridge: { hostMode, routes: ROUTES, sessionEndpoint: ROUTES.session },
  })
  assert.match(chatHtml, /<span class="cf-seg-btn is-active" aria-current="page">.*宠物陪伴<\/span>/)
  assert.match(chatHtml, /class="cf-seg-btn" data-open-work="chat" hidden>.*工作台<\/button>/)

  const withoutWork = pluginsPageHtml({ catalog: catalog(management, chat), hostMode: { catalog: catalog(management, chat) } })
  assert.match(withoutWork, /href="\/page\?view=chat"[^>]*>.*宠物陪伴<\/a>/)
  assert.doesNotMatch(withoutWork, /data-open-work/)
})
