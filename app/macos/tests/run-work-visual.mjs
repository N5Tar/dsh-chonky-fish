// Exercise the installed helper's WebKit path with in-memory fixtures, no model or web server.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { createVisualSession } from '../../desktop/work/visuals.js'
import { buildWorkVisual } from '../build-work-visual.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS work visual')
  process.exit(0)
}

const temp = mkdtempSync(join(realpathSync(tmpdir()), 'chonky-work-visual-'))
try {
  const executable = buildWorkVisual(temp)
  const session = join(temp, 'session')
  mkdirSync(session, { mode: 0o700 })
  const settings = DESKTOP.work.visualPreview
  function run(args, input, { fail = false, directory = session } = {}) {
    const result = spawnSync(executable, args, {
      cwd: temp, encoding: 'utf8', input, timeout: settings.timeoutMs + 3000,
      env: { ...process.env, CHONKYFISH_VISUAL_DIR: directory },
    })
    assert.ifError(result.error)
    assert.equal(result.status, fail ? 1 : 0, result.stderr)
    if (fail) return assert.equal(result.stdout, '')
    const preview = JSON.parse(result.stdout)
    const png = readFileSync(preview.screenshot)
    assert.equal(png.readUInt32BE(0), 0x89504e47)
    assert.equal(png.readUInt32BE(16), preview.width)
    assert.equal(png.readUInt32BE(20), preview.capturedHeight)
    assert.equal(statSync(preview.screenshot).mode & 0o777, 0o600)
    return preview
  }

  const source = `<!doctype html><html lang="zh"><head><title>店铺经营看板</title>
    <style>main{height:32px;color:var(--foreground)}</style></head><body>
    <main>本周</main><script>
      console.log(document.title,document.documentElement.dataset.theme,innerWidth);
      requestAnimationFrame(() => {document.querySelector('main').style.height = '260px'});
      throw Error("diagnostic-test")
    </script></body></html>`
  const output = join(temp, '预览.png')
  const preview = run(['preview', '-', '--width', '390', '--appearance', 'dark', '--screenshot', output], source)
  assert.equal(preview.width, 390)
  assert.equal(preview.screenshot, output)
  assert.equal(preview.contentHeight, 276)
  assert.equal(preview.capturedHeight, preview.contentHeight)
  assert.equal(preview.published, undefined)
  assert(preview.consoleMessages.some(row => row.text === '店铺经营看板 dark 390'))
  assert(preview.consoleMessages.some(row => row.level === 'error' && row.text.includes('diagnostic-test')))
  assert.deepEqual(readdirSync(session), [])

  const file = join(temp, '页面.html')
  const page = `<!doctype html><html><body><main style="height:5000px">离线展示</main><script>
    console.log(typeof window.webkit?.messageHandlers,typeof RTCPeerConnection)
  </script></body></html>`
  writeFileSync(file, page)
  const render = run(['render', file])
  assert.equal(render.width, settings.width)
  assert.equal(render.contentHeight, 5016)
  assert.equal(render.capturedHeight, settings.maxCaptureHeight)
  assert.equal(render.published, true)
  assert.equal(render.marker, undefined)
  assert.equal(dirname(render.screenshot), session)
  assert.deepEqual(render.consoleMessages, [{ level: 'log', text: 'undefined undefined' }])
  const id = basename(render.screenshot, '.png')
  assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  assert.equal(readFileSync(join(session, id + '.html'), 'utf8'), page)
  assert.equal(statSync(join(session, id + '.html')).mode & 0o777, 0o600)
  assert.equal(readdirSync(session).length, 2)

  const events = []
  const controller = new AbortController()
  const active = createVisualSession(executable, event => events.push(event), controller.signal)
  const other = createVisualSession(executable, event => events.push(event), controller.signal)
  const directory = active.environment.CHONKYFISH_VISUAL_DIR
  try {
    writeFileSync(join(directory, 'page.html'), source)
    symlinkSync(file, join(directory, randomUUID() + '.html'))
    run(['preview', '-'], source, { directory })
    active.collect()
    assert.deepEqual(events, [])
    run(['render', '-'], page, { directory })
    other.collect()
    assert.deepEqual(events, [])
    const step = { type: 'step', status: 'completed' }
    active.onEvent(step)
    active.collect()
    assert.deepEqual(events, [step, { type: 'visual', text: page }])
    controller.abort()
    writeFileSync(join(directory, randomUUID() + '.html'), source)
    active.collect()
    assert.equal(events.length, 2)
  } finally {
    active.close()
    other.close()
  }
  assert(!existsSync(directory) && !existsSync(other.environment.CHONKYFISH_VISUAL_DIR))
  assert.equal(readFileSync(file, 'utf8'), page)

  const blocked = run(['preview', '-'], `<img src="${pathToFileURL(output)}" onload="console.error('leak')">
    <script>
      fetch("https://example.invalid/").catch(() => console.log("offline"))
    </script>`)
  assert(blocked.consoleMessages.some(row => row.text === 'offline'))
  assert(blocked.consoleMessages.some(row => row.text.includes('connect-src')))
  assert(!blocked.consoleMessages.some(row => row.text === 'leak'))
  run(['render', '-'], '<script>location.replace("https://example.invalid/")</script>', { fail: true })
  const messages = run(['preview', '-'], '<script>for(let i=0;i<100;i++)console.log("a".repeat(1500))</script>')
  assert.equal(messages.consoleMessages.length, settings.maxConsoleMessages)
  assert.equal(messages.consoleMessages[0].text.length, settings.maxConsoleChars)

  const original = readFileSync(output)
  run(['render', '-', '--screenshot', output], page, { fail: true })
  assert.deepEqual(readFileSync(output), original)
  run(['render', '-'], page, { directory: '', fail: true })
  run(['render', '-'], ' ', { fail: true })
  run(['render', '-'], '<p>bad\0input</p>', { fail: true })
  const wrongType = join(temp, 'wrong.txt')
  writeFileSync(wrongType, page)
  run(['render', wrongType], '', { fail: true })
  const wrongContent = join(temp, 'wrong.html')
  writeFileSync(wrongContent, 'unrelated content')
  run(['render', wrongContent], '', { fail: true })
  run(['preview', '-'], 'x'.repeat(DESKTOP.work.visualMaxBytes + 1), { fail: true })
  run(['preview', '页面.html'], '', { fail: true })
  run(['preview', '-', '--width', '391px'], page, { fail: true })
  run(['preview', '-', '--width', '9999999'], page, { fail: true })
  run(['preview', '-', '--appearance', 'auto'], page, { fail: true })
  assert.equal(readdirSync(session).filter(x => x.endsWith('.html')).length, 1)
  assert(!existsSync(join(temp, '页面.png')))
  console.log('PASS offline macOS preview and publish, theme, viewport, PNG, script diagnostics, CSP and no overwrite')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
