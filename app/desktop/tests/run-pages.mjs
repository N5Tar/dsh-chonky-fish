/**
 * 桌面独立页（日程 / 技能 / 设置）测试。
 *
 *   node app/desktop/tests/run-pages.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
import { startPageServer } from '../page-server.js'

const results = []
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    results.push({ name, ok: true })
  }, error => {
    results.push({ name, ok: false, error })
  })
}

function extractInlineScript(html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>\s*<\/body>/)
  assert.ok(match, 'page must contain inline script')
  return match[1]
}

function createFakeElement(id = '') {
  const listeners = new Map()
  const attrs = new Map()
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    open: false,
    className: '',
    tabIndex: 0,
    classList: {
      add() {},
      remove() {},
      toggle() {},
    },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.get(k) ?? null },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    click() {
      for (const fn of listeners.get('click') || []) fn({ target: this, preventDefault() {} })
    },
    closest() { return null },
    contains() { return false },
  }
}

await test('三张桌面独立页返回 200、包含标题、顶栏导航且脚本语法合法', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-pages-'))
  const server = await startPageServer({
    homeRoot: home,
    dshRunning: false,
    sendTurn: async () => ({ text: '好' }),
  })
  try {
    const base = `http://127.0.0.1:${server.port}`

    const pages = [
      {
        path: DESKTOP.routes.schedulePage,
        navId: 'schedule',
        title: '鱼鱼的日程',
        markers: ['改日程请跟鱼鱼说，让它用 fish_schedule 调整', ROUTES.schedule],
      },
      {
        path: DESKTOP.routes.skillsPage,
        navId: 'skills',
        title: '鱼鱼的技能',
        markers: ['使用指南', '学习经验', '版本历史', '导入技能', '导出技能', ROUTES.skills],
      },
      {
        path: DESKTOP.routes.settingsPage,
        navId: 'preferences',
        title: '设置',
        markers: [
          '通用开关', '主动搭话', '事件引擎', '日记', '技能', '感知', '记忆',
          '锁屏保持运行（不休眠）', 'desktop-sleep-switch', DESKTOP.routes.preferences,
          '语音设置', '鱼鱼的日程', '资料导入 / 导出',
          ROUTES.config, ROUTES.voiceSettings, ROUTES.voiceCapabilities,
          ROUTES.migrationExport, ROUTES.migrationImportInspect,
          ROUTES.migrationImportCommit, ROUTES.migrationImportCancel, ROUTES.migrationStatus,
          'application/zip',
        ],
      },
      {
        path: DESKTOP.routes.uiKitPage,
        navId: 'ui-kit',
        title: '自定义组件库',
        markers: ['cf-sidebar', 'cf-segmented', 'cf-sheet', 'ChonkyFishUI', 'kit-open-sheet'],
      },
    ]

    for (const spec of pages) {
      const res = await fetch(`${base}${spec.path}`)
      assert.equal(res.status, 200, `${spec.path} status`)
      assert.match(res.headers.get('content-type') || '', /text\/html/)
      const html = await res.text()
      assert.equal(html.includes(spec.title), true, `${spec.path} title`)
      assert.equal(html.includes('id="desktop-access-notice"'), true, `${spec.path} topbar`)
      assert.equal(html.includes('class="cf-window"'), true, `${spec.path} cf-window`)
      assert.equal(html.includes('href="/page"'), true, `${spec.path} back home`)
      assert.equal(html.includes('全权限'), true, `${spec.path} full access notice`)
      assert.equal(
        html.includes(`class="desktop-nav-pill is-active" href="${spec.path}" aria-current="page"`),
        true,
        `${spec.path} active nav pill (${spec.navId})`,
      )
      for (const marker of spec.markers) {
        assert.equal(html.includes(marker), true, `${spec.path} includes ${marker}`)
      }
      const script = extractInlineScript(html)
      assert.doesNotThrow(() => new vm.Script(script), `${spec.path} inline script syntax`)
    }

    const headRes = await fetch(`${base}${DESKTOP.routes.skillsPage}`, { method: 'HEAD' })
    assert.equal(headRes.status, 200)
    assert.equal(await headRes.text(), '')

    const postRes = await fetch(`${base}${DESKTOP.routes.schedulePage}`, { method: 'POST' })
    assert.equal(postRes.status, 405)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('日程页在有日程数据时能拉取并渲染每条日程的全部字段', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-pages-schedule-'))
  const server = await startPageServer({
    homeRoot: home,
    dshRunning: false,
    sendTurn: async () => ({ text: '好' }),
  })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const createdText = await server.runtime.tools.execute('fish_schedule', {
      action: 'create',
      title: '喝水提醒',
      prompt: '提醒主人起来喝口水伸伸懒腰',
      recurrence: 'weekly',
      at: '09:30',
      daysOfWeek: [1, 3, 5],
      timezone: 'Asia/Shanghai',
    })
    assert.match(createdText, /已创建日程「喝水提醒」/)

    const apiRes = await fetch(`${base}${ROUTES.schedule}`)
    assert.equal(apiRes.status, 200)
    const apiBody = await apiRes.json()
    assert.equal(apiBody.ok, true)
    assert.equal(apiBody.items.length, 1)
    assert.equal(apiBody.items[0].title, '喝水提醒')
    assert.deepEqual(apiBody.items[0].daysOfWeek, [1, 3, 5])

    const html = await (await fetch(`${base}${DESKTOP.routes.schedulePage}`)).text()
    const script = extractInlineScript(html)

    const elements = new Map()
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, createFakeElement(id))
      return elements.get(id)
    }
    const sandbox = {
      Intl,
      Date,
      Math,
      Number,
      String,
      Array,
      Object,
      JSON,
      Error,
      Promise,
      setTimeout,
      clearTimeout,
      fetch: (url, opts) => fetch(url.startsWith('http') ? url : `${base}${url}`, opts),
      document: {
        getElementById: getEl,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
    }
    vm.runInNewContext(script, sandbox)

    // 等待异步 fetch 渲染完成
    await new Promise(resolve => {
      const deadline = Date.now() + 2000
      const check = () => {
        const rendered = getEl('schedule-list-wrap').innerHTML
        if (rendered.includes('喝水提醒') || Date.now() >= deadline) return resolve()
        setTimeout(check, 20)
      }
      check()
    })

    const rendered = getEl('schedule-list-wrap').innerHTML
    assert.equal(rendered.includes('喝水提醒'), true, 'renders title')
    assert.equal(rendered.includes('开启'), true, 'renders enabled state')
    assert.equal(rendered.includes('每周 · 09:30'), true, 'renders recurrence and time')
    assert.equal(rendered.includes('周一、周三、周五'), true, 'renders daysOfWeek')
    assert.equal(rendered.includes('下次触发'), true, 'renders nextFireAt label')
    assert.equal(rendered.includes('上次触发'), true, 'renders lastFiredAt label')
    assert.equal(rendered.includes('退避至'), true, 'renders backoffUntil label')
    assert.equal(rendered.includes('提醒主人起来喝口水伸伸懒腰'), true, 'renders prompt')
    assert.equal(getEl('stat-total').textContent, '1')
    assert.equal(getEl('stat-enabled').textContent, '1')
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('DSH 只读观察模式下三页均显示只读提示并禁用写操作按钮', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-pages-ro-'))
  const ro = await startPageServer({
    homeRoot: home,
    dshRunning: true,
    sendTurn: async () => ({ text: '好' }),
  })
  try {
    assert.equal(ro.hostMode.readOnly, true)
    const base = `http://127.0.0.1:${ro.port}`
    for (const path of [DESKTOP.routes.schedulePage, DESKTOP.routes.skillsPage, DESKTOP.routes.settingsPage]) {
      const res = await fetch(`${base}${path}`)
      assert.equal(res.status, 200)
      const html = await res.text()
      assert.equal(html.includes('共用 DSH · 只读观察'), true, `${path} readonly banner`)
    }
    const skillsHtml = await (await fetch(`${base}${DESKTOP.routes.skillsPage}`)).text()
    assert.equal(skillsHtml.includes('id="skills-import-btn" disabled'), true)

    const settingsHtml = await (await fetch(`${base}${DESKTOP.routes.settingsPage}`)).text()
    assert.equal(settingsHtml.includes('id="voice-save-btn" disabled'), true)
    assert.equal(settingsHtml.includes('id="migration-export-btn" disabled'), true)
    assert.equal(settingsHtml.includes('id="migration-import-btn" disabled'), true)
  } finally {
    await ro.close()
    rmSync(home, { recursive: true, force: true })
  }
})

await test('组件库 CSS Token 完整定义，且 /desktop/ui-kit 等待 defer 脚本后正确挂载', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chonkyfish-uikit-'))
  const server = await startPageServer({
    homeRoot: home,
    dshRunning: false,
    sendTurn: async () => ({ text: '好' }),
  })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const tokensCss = await (await fetch(`${base}${DESKTOP.routes.uiTokens}`)).text()
    const componentsCss = await (await fetch(`${base}${DESKTOP.routes.uiComponentsCss}`)).text()
    const defined = new Set([...tokensCss.matchAll(/(--cf-[a-z0-9-]+)\s*:/g)].map(m => m[1]))
    const missing = [...new Set([...componentsCss.matchAll(/var\((--cf-[a-z0-9-]+)\s*\)/g)].map(m => m[1]))]
      .filter(token => !defined.has(token))
    assert.deepEqual(missing, [], `undefined tokens in components.css: ${missing.join(', ')}`)

    const kitHtml = await (await fetch(`${base}${DESKTOP.routes.uiKitPage}`)).text()
    const script = extractInlineScript(kitHtml)
    const domListeners = new Map()
    const calls = []
    const sandbox = {
      window: {},
      document: {
        readyState: 'loading',
        addEventListener(type, fn) {
          if (!domListeners.has(type)) domListeners.set(type, [])
          domListeners.get(type).push(fn)
        },
        getElementById(id) { return createFakeElement(id) },
        querySelectorAll() { return [] },
      },
    }
    sandbox.window = sandbox
    vm.runInNewContext(script, sandbox)
    assert.equal(calls.length, 0, 'defer 期间不应同步执行挂载')
    sandbox.ChonkyFishUI = {
      attachSegmented() { calls.push('segmented') },
      attachSheet() { calls.push('sheet'); return { open() {}, close() {} } },
      toast() {},
      dialog: async () => true,
    }
    for (const fn of domListeners.get('DOMContentLoaded') || []) fn()
    assert.deepEqual(calls, ['segmented', 'sheet'])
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
