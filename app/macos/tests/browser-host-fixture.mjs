// A simulated work turn. All browser commands cross the production socket and
// stdio transport, and operate the WebKit view mounted by the actual work page.
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { browserBroker, createBrowserSession } from '../../desktop/work/browser.js'
import { serveWorkspace } from '../../desktop/work/host.js'

const broker = browserBroker(request => process.stdout.write(JSON.stringify(request) + '\n'))
const tool = process.env.CHONKYFISH_WORK_BROWSER
const workspace = {
  subscribe() {},
  async handle({ requestId, site }) {
    const controller = new AbortController()
    const scope = { threadId: 'a', turnId: 't', signal: controller.signal }
    let session, background
    try {
      assert(tool, 'No packaged FishBrowser command')
      session = await createBrowserSession(tool, broker, scope)
      assert(session, 'Missing per-turn browser session')
      const run = async (op, input = {}, target = session) => {
        try {
          const { stdout } = await promisify(execFile)(tool, [op, JSON.stringify(input)], { env: target.environment })
          return JSON.parse(stdout)
        } catch (error) { throw new Error(op + ' ' + (error.stderr || error.message)) }
      }
      const act = (action, input) => run('act', { action, ...input })
      assert.equal((await run('preview_status')).tabId, null)
      const opened = await run('open', { url: site + '/form' })
      assert(opened.tabId && !opened.loading && opened.tabs[0].floating && opened.tabs[0].visible)
      assert.deepEqual(opened.viewport, { width: 1280, height: 800 })
      assert.deepEqual((await run('evaluate', { expression: '[innerWidth, innerHeight, visualViewport.scale]' })).value, [1280, 800, 1])
      assert.equal(opened.url, site + '/form')
      const snapshot = await run('preview_snapshot', { includeImage: true })
      assert.equal(readFileSync(snapshot.screenshotPath).toString('ascii', 1, 4), 'PNG')
      assert(!JSON.stringify(snapshot).includes('password-marker'))
      const ref = snapshot.accessibilityTree.match(/textbox "名字".*ref=([^\]]+)/)?.[1]
      const button = snapshot.accessibilityTree.match(/button "提交".*ref=([^\]]+)/)?.[1]
      assert(ref && button, snapshot.accessibilityTree)
      await act('type', { locator: 'aria-ref=' + ref, text: '鱼鱼测试', clear: true })
      await act('click', { locator: 'aria-ref=' + button })
      await run('wait_for', { text: '鱼鱼测试', selector: 'output', urlIncludes: '/form' })
      await run('evaluate', { expression: 'setTimeout(() => document.body.dataset.ready = "yes", 400)' })
      await run('wait_for', { selector: 'body[data-ready=yes]' })
      await act('select', { selector: 'select', values: ['two'] })
      await act('scroll', { deltaY: 100 })
      await run('evaluate', { expression: `document.querySelector('#upload').addEventListener('change', e => {
        window.uploadedName = e.target.files[0]?.name
        e.target.remove()
      })` })
      await act('upload', { selector: '#upload', paths: [process.env.HOME + '/attachment-test.txt'] })
      assert.equal((await run('evaluate', { expression: 'window.uploadedName' })).value, 'attachment-test.txt')
      const result = await run('evaluate', { expression: '[document.querySelector("select").value, document.querySelector("output").textContent, typeof window.webkit?.messageHandlers]' })
      assert.deepEqual(result.value, ['two','鱼鱼测试','undefined'])
      await run('snapshot')
      await assert.rejects(act('click', { locator: 'aria-ref=' + ref }), /Stale reference/)
      await assert.rejects(run('navigate', { url: 'file:///etc/hosts' }), /Invalid URL/)
      await assert.rejects(run('snapshot', { tabId: 'another' }), /tab closed/)
      await run('resize', { mode: 'freeform', width: 1920, height: 1080 })
      assert.deepEqual((await run('evaluate', { expression: '[innerWidth, innerHeight, visualViewport.scale]' })).value, [1920, 1080, 1])
      const mobile = await run('resize', { mode: 'preset', preset: 'iphone-12-pro' })
      assert.deepEqual(mobile.viewport, { width: 390, height: 844 })
      const size = (await run('evaluate', { expression: '[innerWidth, innerHeight]' })).value
      assert(Math.abs(size[0] - 390) < 2 && Math.abs(size[1] - 844) < 2, 'WebKit CSS viewport ' + size)
      await act('hover', { x: 30, y: 18 })
      await act('hover', { x: 388, y: 842 })
      await run('set_appearance', { colorScheme: 'dark' })
      assert.equal((await run('evaluate', { expression: 'matchMedia("(prefers-color-scheme: dark)").matches' })).value, true)
      await run('resize', { mode: 'fill' })
      await assert.rejects(broker.request({ ...scope, threadId: 'wrong' }, { operation: 'status' }, scope.signal), /turn has ended/)
      await assert.rejects(broker.request({ ...scope, turnId: 'wrong' }, { operation: 'status' }, scope.signal), /turn has ended/)
      // This other live turn has never been selected. It must not replace
      // the current turn's floating view or gain access to its page.
      background = await createBrowserSession(tool, broker, { ...scope, threadId: 'b', turnId: 'u' })
      const hidden = (op, input) => run(op, input, background)
      await assert.rejects(hidden('snapshot', { tabId: opened.tabId }), /tab closed/)
      const offscreen = await hidden('open', { url: site + '/background' })
      assert.equal(offscreen.tabs.length, 1)
      assert(!offscreen.tabs[0].visible && !offscreen.tabs[0].floating)
      assert.deepEqual(offscreen.viewport, { width: 1280, height: 800 })
      await assert.rejects(run('snapshot', { tabId: offscreen.tabId }), /tab closed/)
      const view = await hidden('snapshot', { includeImage: true })
      assert.equal(readFileSync(view.screenshotPath).toString('ascii', 1, 4), 'PNG')
      await hidden('act', { action: 'type', selector: '#field', text: '后台输入' })
      await hidden('act', { action: 'click', selector: 'button' })
      assert.equal((await hidden('evaluate', { expression: 'document.querySelector("output").innerText' })).value, '后台输入')
      await hidden('act', { action: 'upload', selector: '#upload', paths: [process.env.HOME + '/attachment-test.txt'] })
      assert.equal((await hidden('evaluate', { expression: 'document.querySelector("#upload").files[0].name' })).value, 'attachment-test.txt')
      await hidden('resize', { mode: 'freeform', width: 1000, height: 600 })
      assert.equal((await hidden('evaluate', { expression: 'innerWidth' })).value, 1000)
      await hidden('navigate', { url: site + '/background-2' })
      await hidden('act', { action: 'back' })
      await hidden('wait_for', { selector: '#field', text: '提交' })
      assert.equal((await hidden('evaluate', { expression: 'location.pathname' })).value, '/background')
      const front = await run('status')
      assert.equal(front.tabId, opened.tabId)
      assert(front.tabs[0].floating && front.tabs[0].visible)
      await hidden('close')
      const other = await run('open', { url: site + '/other', reuseExistingTab: false })
      assert.notEqual(other.tabId, opened.tabId)
      assert.equal((await run('status')).tabs.length, 2)
      const back = await run('open', { tabId: opened.tabId, url: site + '/again' })
      assert.equal(back.url, site + '/again')
      await run('close', { tabId: other.tabId })
      await run('open', { tabId: opened.tabId })
      assert.equal((await run('evaluate', { expression: 'location.pathname' })).value, '/again')
      await run('navigate', { url: site + '/next' })
      assert.equal((await run('evaluate', { expression: 'location.pathname' })).value, '/next')
      await run('handoff')
      await assert.rejects(act('click', { selector: 'button' }), /User has control/)
      assert.equal((await run('snapshot')).control.owner, 'human')
      controller.abort()
      assert(!existsSync(session.environment.CHONKYFISH_BROWSER_SOCKET))
      assert(!existsSync(snapshot.screenshotPath))
      return { requestId, ok: true }
    } catch (error) { return { requestId, ok: false, error: error.stack } }
    finally { background?.close(); session?.close() }
  },
}
await serveWorkspace(process.stdin, process.stdout, workspace, broker)
