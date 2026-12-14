/**
 * 桌面页面宿主：复用现有页面，对话驱动走注入的 Pi。
 *
 *   node app/desktop/tests/run-page.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { createPiChat } from '../pi-chat.js'
import { startPageServer } from '../page-server.js'

const results = []
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    results.push({ name, ok: true })
  }, error => {
    results.push({ name, ok: false, error })
  })
}

await test('假 Pi 的回复经 getMessages 和 onChange 出现', async () => {
  const chat = createPiChat({
    sendTurn: async () => ({ text: '游过来啦' }),
    notice: '全权限：按用户权限执行，没有沙箱。',
  })
  const seen = []
  chat.onChange(() => seen.push(chat.getMessages().map(message => message.text).join('|')))
  await chat.ensure()
  assert.equal(chat.getStatus().phase, 'ready')
  assert.equal(chat.isRunning(), false)
  await chat.send('你好')
  assert.equal(chat.isRunning(), false)
  const messages = chat.getMessages()
  assert.deepEqual(messages.map(message => message.role), ['user', 'fish'])
  assert.equal(messages[1].text, '游过来啦')
  assert.equal(seen.at(-1).includes('游过来啦'), true)
  await chat.reset()
  assert.equal(chat.getMessages().length, 0)
})

await test('找不到 Pi 时页面得到 Pi 没找到，不抛出', async () => {
  const chat = createPiChat({
    sendTurn: async () => {
      const error = new Error('spawn pi ENOENT')
      error.code = 'ENOENT'
      throw error
    },
  })
  await chat.send('你好')
  assert.equal(chat.getStatus().error.message, 'Pi 没找到')
  assert.equal(chat.getMessages().at(-1).text, 'Pi 没找到')
})

await test('点鱼身恢复面板，页面入口由原生导航配置提供', () => {
  const menu = readFileSync(new URL('../../macos/Sources/Pet/PetMenu.m', import.meta.url), 'utf8')
  assert.equal(menu.includes('OpenPanel(PanelResume)'), true)
  assert.equal(menu.includes('/page?view='), false)
  assert.equal(menu.includes('零花钱'), false)
  const view = readFileSync(new URL('../../macos/Sources/Pet/PetView.m', import.meta.url), 'utf8')
  assert.equal(view.includes('if (!dragged) PetOpenMenu(self);'), true)
  assert.equal(view.includes('rightMouseDown:(NSEvent *)event { PetOpenMenu(self); }'), true)
  assert.equal(view.includes('toggleHidden:'), true)
  const app = readFileSync(new URL('../../macos/Sources/Pet/PetApp.m', import.meta.url), 'utf8')
  assert.equal(app.includes('NSApp.mainMenu = mainMenu;'), true)
  assert.equal(app.includes('@selector(paste:)'), true)
  assert.equal(app.includes('@selector(copy:)'), true)
  assert.equal(app.includes('@selector(selectAll:)'), true)
  assert.equal(app.includes('快速对话…'), true)
  assert.equal(app.includes('initWithPetWindow:panel'), true)
  assert.equal(app.includes('view.onQuickChatTap'), true)
  assert.equal(app.includes('view.onAnchorChanged'), true)
  assert.equal(view.includes('PetBubbleOverlay'), false)
  assert.equal(view.includes('PetBubbleController'), false)
  assert.equal(view.includes('self.onQuickChatTap'), true)
  assert.equal(view.includes('self.onAnchorChanged'), true)
  const layout = readFileSync(new URL('../../macos/Sources/Pet/PetOverlayLayout.m', import.meta.url), 'utf8')
  assert.equal(layout.includes('PetComputeOverlayLayout'), true)
  const bubbleView = readFileSync(new URL('../../macos/Sources/Pet/PetSpeechBubbleView.m', import.meta.url), 'utf8')
  assert.equal(bubbleView.includes('PetBubblePanel'), true)
  assert.equal(bubbleView.includes('updateBubbleShapeIfNeeded'), true)
  const inputView = readFileSync(new URL('../../macos/Sources/Pet/PetQuickInputView.m', import.meta.url), 'utf8')
  assert.equal(inputView.includes('PetQuickInputPanel'), true)
  assert.equal(inputView.includes('hasMarkedText'), true)
  const controller = readFileSync(new URL('../../macos/Sources/Pet/PetBubbleController.m', import.meta.url), 'utf8')
  assert.equal(controller.includes('PetComputeOverlayLayout'), true)
  const chatClient = readFileSync(new URL('../../macos/Sources/Pet/PetChatClient.m', import.meta.url), 'utf8')
  assert.equal(chatClient.includes('delegateQueue:NSOperationQueue.mainQueue'), true)
  assert.equal(chatClient.includes('CHONKYFISH_ROUTE_CHAT_STREAM'), true)
  assert.equal(chatClient.includes('CHONKYFISH_ROUTE_CHAT_SEND'), true)
  assert.equal(chatClient.includes('CHONKYFISH_ROUTE_CHAT_STOP'), true)
})

await test('现有页面和原来的模块入口都由桌面宿主提供', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-desktop-'))
  const server = await startPageServer({
    homeRoot: home,
    sendTurn: async text => ({ text: '游过来啦:' + text }),
  })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const page = await fetch(`${base}/page`)
    const html = await page.text()
    assert.equal(page.status, 200)
    assert.equal(html.includes('class="home-card"'), true)
    assert.equal(html.includes('mountChonkyFishPage'), false)
    assert.equal(html.includes('全权限'), true)
    for (const [href, title] of [['/page?view=chat', '悄悄话'], ['/page?view=wallet', '零花钱'], ['/page?view=settings', '人格设定'], ['/page?view=sense', '感知'], ['/page?view=diary', '日记'], ['/page?view=social', '社交'], ['/desktop/schedule', '日程'], ['/desktop/skills', '技能'], ['/page?view=abs', 'ABS 实验台'], ['/desktop/settings', '设置'], ['/chonkyfish/models/page', '模型厂商'], ['/chonkyfish/mcp/page', '外部 MCP'], ['/desktop/ui-kit', '组件库']]) {
      assert.equal(html.includes(`href="${href}"`), true, title)
      assert.equal(html.includes(title), true, title)
    }
    for (const assetPath of ['/desktop/ui/tokens.css', '/desktop/ui/components.css', '/desktop/ui/components.js']) {
      const asset = await fetch(`${base}${assetPath}`)
      assert.equal(asset.status, 200, assetPath)
      assert.equal((await asset.text()).length > 100, true, assetPath)
    }
    const uiKitRes = await fetch(`${base}/desktop/ui-kit`)
    assert.equal(uiKitRes.status, 200)
    const uiKitHtml = await uiKitRes.text()
    assert.equal(uiKitHtml.includes('自定义组件库'), true)
    assert.equal(uiKitHtml.includes('cf-sidebar'), true)
    assert.equal(uiKitHtml.includes('ChonkyFishUI'), true)
    const modelsHtml = await (await fetch(`${base}/chonkyfish/models/page`)).text()
    assert.equal(modelsHtml.includes('cf-sidebar'), true)
    assert.equal(modelsHtml.includes('id="desktop-access-notice"'), true)
    const absPage = await (await fetch(`${base}/page?view=abs`)).text()
    assert.equal(absPage.includes('ABS 实验台'), true)
    assert.equal(absPage.includes('href="/page"'), true)
    const absState = await (await fetch(`${base}/chonkyfish/abs`)).json()
    assert.equal(absState.ok, true)
    assert.equal(typeof absState.state?.drives?.social?.satisfaction, 'number')
    assert.equal(Array.isArray(absState.state?.actionSignals), true)
    const absWake = await (await fetch(`${base}/chonkyfish/abs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'wake' }),
    })).json()
    assert.equal(absWake.ok, true)
    const absActivities = await (await fetch(`${base}/chonkyfish/abs/activities`)).json()
    assert.equal(absActivities.ok, true)
    assert.equal(Array.isArray(absActivities.episodes), true)
    assert.equal(absActivities.episodes.length >= 1, true)
    const chat = await (await fetch(`${base}/page?view=chat`)).text()
    assert.equal(chat.includes("view: 'chat'"), true)
    assert.equal(chat.includes('href="/page"'), true)
    assert.equal(chat.includes('ChonkyFishVoiceBundle'), true)
    assert.equal(chat.includes('/desktop/voice-bundle.js'), true)
    assert.equal(chat.includes('id="desktop-model-select"'), true)
    const voiceBundle = await fetch(`${base}/desktop/voice-bundle.js`)
    assert.equal(voiceBundle.status, 200)
    assert.equal((await voiceBundle.text()).includes('ChonkyFishVoiceBundle'), true)
    const diary = await (await fetch(`${base}/chonkyfish/diary?limit=60`)).json()
    assert.equal(diary.ok, true)
    const events = await (await fetch(`${base}/chonkyfish/events?limit=30`)).json()
    assert.equal(events.ok, true)
    assert.equal(Array.isArray(events.events), true)
    const social = await (await fetch(`${base}/chonkyfish/social`)).json()
    assert.equal(social.ok, true)
    const prefsGet = await (await fetch(`${base}/desktop/preferences`)).json()
    assert.equal(prefsGet.ok, true)
    assert.equal(prefsGet.preferences.preventIdleSleep, true)
    const prefsPut = await (await fetch(`${base}/desktop/preferences`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preventIdleSleep: false }),
    })).json()
    assert.equal(prefsPut.ok, true)
    assert.equal(prefsPut.preferences.preventIdleSleep, false)
    assert.equal((await (await fetch(`${base}/desktop/preferences`)).json()).preferences.preventIdleSleep, false)
    const prefsBad = await fetch(`${base}/desktop/preferences`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preventIdleSleep: 'yes' }),
    })
    assert.equal(prefsBad.status, 400)
    const prefsBrokenJson = await fetch(`${base}/desktop/preferences`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    assert.equal(prefsBrokenJson.status, 400)
    const prefsMethod = await fetch(`${base}/desktop/preferences`, { method: 'DELETE' })
    assert.equal(prefsMethod.status, 405)
    const state = await (await fetch(`${base}/chonkyfish/state`)).json()
    assert.equal(typeof state, 'object')
    const turn = await (await fetch(`${base}/desktop/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你好' }),
    })).json()
    assert.deepEqual(turn, { ok: true, text: '游过来啦:你好' })
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('DSH 运行中时桌面端自动切为只读观察模式，不双写数据', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-shared-'))
  const seed = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '好' }) })
  try {
    const seedBase = `http://127.0.0.1:${seed.port}`
    const wake = await fetch(`${seedBase}/chonkyfish/abs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'wake' }),
    })
    assert.equal(wake.status, 200)
  } finally {
    await seed.close()
  }

  const ro = await startPageServer({ homeRoot: home, dshRunning: true, sendTurn: async () => ({ text: '好' }) })
  try {
    assert.equal(ro.hostMode.readOnly, true)
    assert.equal(ro.hostMode.owner, 'dsh')
    const base = `http://127.0.0.1:${ro.port}`
    const homeHtml = await (await fetch(`${base}/page`)).text()
    assert.equal(homeHtml.includes('共用 DSH · 只读观察'), true)

    const abs = await (await fetch(`${base}/chonkyfish/abs`)).json()
    assert.equal(abs.ok, true)
    assert.equal(abs.readOnly, true)
    assert.equal(typeof abs.state?.drives?.social?.satisfaction, 'number')
    assert.equal(Array.isArray(abs.state?.actionSignals), true)

    const blockedWake = await fetch(`${base}/chonkyfish/abs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'wake' }),
    })
    assert.equal(blockedWake.status, 409)
    assert.equal((await blockedWake.json()).error, 'ABS_HOSTED_BY_DSH')

    const exportRes = await fetch(`${base}/chonkyfish/abs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'export' }),
    })
    assert.equal(exportRes.status, 200)

    const acts = await (await fetch(`${base}/chonkyfish/abs/activities`)).json()
    assert.equal(acts.ok, true)
    assert.equal(acts.readOnly, true)
    assert.equal(acts.episodes.length >= 1, true)

    const social = await (await fetch(`${base}/chonkyfish/social`)).json()
    assert.equal(social.ok, true)
    assert.equal(social.readOnly, true)
    const socialWrite = await fetch(`${base}/chonkyfish/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reload' }),
    })
    assert.equal(socialWrite.status, 409)

    const stateWrite = await fetch(`${base}/chonkyfish/state`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state: { name: '改名' } }),
    })
    assert.equal(stateWrite.status, 409)

    const roSkills = await fetch(`${base}/chonkyfish/skills?action=list`)
    assert.equal(roSkills.status, 200)
    assert.equal((await roSkills.json()).readOnly, true)
    const roSkillsWrite = await fetch(`${base}/chonkyfish/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'import', archive: {} }),
    })
    assert.equal(roSkillsWrite.status, 409)
  } finally {
    await ro.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('配置模型厂商后，悄悄话直接走当前激活的 OpenAI 兼容模型流式回复', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-model-chat-'))
  let lastRequest = null
  const mockApi = createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      lastRequest = { url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write('data: {"choices":[{"delta":{"content":"咕噜"}}]}\n\n')
      res.write('data: {"choices":[{"delta":{"content":"收到啦"}}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve))
  const apiPort = mockApi.address().port
  const server = await startPageServer({ homeRoot: home, dshRunning: false })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const saveRes = await fetch(`${base}/chonkyfish/models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activeId: 'deepseek',
        providers: [{ id: 'deepseek', name: 'DeepSeek', baseUrl: `http://127.0.0.1:${apiPort}`, model: 'deepseek-chat', apiKey: 'sk-test-123' }],
      }),
    })
    assert.equal(saveRes.status, 200)
    const turn = await (await fetch(`${base}/desktop/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '你在干嘛' }),
    })).json()
    assert.deepEqual(turn, { ok: true, text: '咕噜收到啦' })
    assert.equal(lastRequest.url, '/chat/completions')
    assert.equal(lastRequest.auth, 'Bearer sk-test-123')
    assert.equal(lastRequest.body.model, 'deepseek-chat')
    assert.equal(lastRequest.body.stream, true)
  } finally {
    await server.close()
    await new Promise(resolve => mockApi.close(resolve))
    rmSync(home, { recursive: true, force: true })
  }
})

await test('悄悄话前端挂载：正确加载语音包、立绘头像，并拦截表单原生提交跳转', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-chat-boot-'))
  const server = await startPageServer({ homeRoot: home, dshRunning: false, sendTurn: async () => ({ text: '收到' }) })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const html = await (await fetch(`${base}/page?view=chat`)).text()
    const runtimeCode = await (await fetch(`${base}/runtime.js`)).text()
    const voiceCode = await (await fetch(`${base}/desktop/voice-bundle.js`)).text()
    const elements = new Map()
    const mkEl = id => {
      if (id && elements.has(id)) return elements.get(id)
      const listeners = new Map()
      const el = {
        id, className: '', style: {}, dataset: {}, src: '', value: '', innerHTML: '', textContent: '', hidden: false, disabled: false,
        scrollTop: 0, scrollHeight: 0,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
        setAttribute() {}, getAttribute() { return null },
        addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn) },
        removeEventListener() {},
        listeners,
        appendChild() {}, append() {}, prepend() {}, remove() {}, focus() {},
        querySelector(sel) { return sel && sel.startsWith('#') ? mkEl(sel.slice(1)) : mkEl() },
        querySelectorAll() { return [] },
      }
      if (id) elements.set(id, el)
      return el
    }
    const posted = []
    const sandbox = {
      console, setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Promise, Error, Set, Map, Array, Object, JSON, Math, Date, RegExp, Number, String, Boolean,
      fetch: (u, o) => {
        posted.push([String(u), o?.method || 'GET', o?.body])
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, messages: [] }), text: () => Promise.resolve('') })
      },
      localStorage: { getItem: () => null, setItem() {} },
      location: { href: `${base}/page?view=chat`, search: '?view=chat' },
      addEventListener() {}, removeEventListener() {},
      document: {
        hidden: false, body: mkEl('body'), documentElement: mkEl('html'),
        getElementById: id => mkEl(id),
        querySelector: sel => sel && sel.startsWith('#') ? mkEl(sel.slice(1)) : mkEl(),
        querySelectorAll: () => [],
        createElement: () => mkEl(), addEventListener() {}, removeEventListener() {},
      },
      navigator: {},
    }
    sandbox.window = sandbox
    sandbox.self = sandbox
    const ctx = vm.createContext(sandbox)
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    for (let i = 0; i < scripts.length; i += 1) {
      const attrs = scripts[i][1]
      let code = scripts[i][2]
      if (attrs.includes('/desktop/voice-bundle.js')) code = voiceCode
      if (attrs.includes('/runtime.js')) code = runtimeCode
      vm.runInContext(code, ctx, { filename: `chat-script-${i}` })
    }
    assert.equal(html.includes('id="dfy-confirm"'), true)
    assert.equal(elements.get('brand-avatar')?.src?.startsWith('data:image/'), true)
    assert.equal(elements.get('pet-avatar')?.src?.startsWith('data:image/'), true)
    assert.equal(elements.get('voice-button')?.disabled, true)
    const submitHandlers = elements.get('chat-form')?.listeners.get('submit') || []
    assert.equal(submitHandlers.length, 1)
    let prevented = false
    elements.get('chat-input').value = '你好鱼鱼'
    submitHandlers[0]({ preventDefault() { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(posted.some(([u, m]) => u.includes('/desktop/chat/send') && m === 'POST'), true)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

for (const item of results) {
  if (!item.ok) {
    console.error('FAIL', item.name)
    console.error(item.error)
    process.exitCode = 1
  } else {
    console.log('ok', item.name)
  }
}
if (results.some(item => !item.ok)) process.exit(1)
console.log(`${results.length} passed`)
