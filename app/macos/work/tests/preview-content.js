(async () => {
  const query = selector => document.querySelector('#inspector .preview-body ' + selector)
  const check = (value, reason) => { if (!value) throw new Error(reason) }
  // The offscreen page can throttle timers to a second per click while the screen
  // is locked. Yield to WebKit's task queue instead, including React commits.
  const channel = new MessageChannel()
  async function wait(predicate, reason) {
    const deadline = performance.now() + 2200
    while (performance.now() < deadline) {
      if (predicate()) return
      await new Promise(resolve => {
        channel.port1.onmessage = resolve
        channel.port2.postMessage(null)
      })
    }
    throw new Error(reason + ' · ' + document.getElementById('inspector').innerText.slice(-180))
  }
  const press = label => query('[aria-label="' + label + '"]').click()
  const project = { id: 'p', name: '示例', path: '/tmp/project' }
  const thread = { id: 'a', projectId: 'p', provider: 'codex', title: '预览', draft: '保留我的草稿', status: 'completed',
    messages: [{ id: 'reply', role: 'assistant', text: '请检查 [源码](src/main.js:2)。' }] }
  const state = { revision: 0, projects: [project], threads: [thread],
    providers: { codex: { available: true }, agy: { available: true } } }
  const files = new Map(), writes = []
  const root = 'file:///tmp/project/'
  const text = text => ({ kind: 'text', text })
  function show(name, data, line) {
    if (data) files.set(name, data)
    window.openWorkPreview(root + name, line)
  }
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async item => writes.push(item) } })
  // Hold this wrapper until the end. WebKit can collect an unreferenced
  // wrapper and lose the test's JS-only property during syntax highlighting.
  const handlers = window.webkit.messageHandlers
  Object.defineProperty(handlers, 'workInspector', { value: {
    async postMessage({ action, href, page }) {
      if (action === 'list') return { kind: 'directory', entries: [] }
      if (action !== 'read' || !href.startsWith(root)) throw new Error('Unexpected inspector request')
      const data = files.get(decodeURIComponent(href.slice(root.length)))
      if (!data) throw new Error('Missing test file')
      return typeof data === 'function' ? data(page) : data
    },
  } })
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state })

  show('src/main.js', text('const i = 1;\r\nlet b = i;'), 2)
  await wait(() => query('[data-line="2"].is-selected .line span'), 'source highlighting')
  check(query('[data-line="2"]').textContent === 'let b = i;', 'line contents')
  press('复制文件内容')
  check(writes.pop() === 'const i = 1;\r\nlet b = i;', 'copy should preserve line endings')
  show('src/main.js', null, 1)
  await wait(() => query('[data-line="1"].is-selected'), 'line change on active tab')

  const guide = text('# 欢迎\n\n[源码](../src/main.js#L2) **正文**\n\n<script>window.unsafe=true</script>')
  show('docs/guide.md', guide)
  await wait(() => query('.chat-markdown h1'), 'Markdown')
  check(!window.unsafe && !query('script'), 'Markdown script executed')
  press('显示源码')
  await wait(() => query('.preview-source'), 'Markdown source')
  press('显示预览')
  await wait(() => query('.chat-markdown h1'), 'Markdown preview')
  query('.chat-markdown a').click()
  await wait(() => query('[data-line="2"].is-selected')?.textContent === 'let b = i;', 'relative Markdown file link')
  show('docs/guide.md', null, 3)
  await wait(() => query('.preview-source [data-line="3"].is-selected'), 'linked line in Markdown')
  show('table.csv', text('a,b,c\n1,"2,\nhi","a""b"\n'))
  await wait(() => query('tbody td:last-child')?.textContent === 'a"b', 'delimited data')
  check(query('tbody td:nth-child(2)').textContent === '2,\nhi', 'quoted CSV cell')
  show('large.txt', text('a\n'.repeat(6001)), 5501)
  await wait(() => query('[data-line="5501"].is-selected') && query('.preview-source').scrollTop > 0, 'long source reveal')
  press('上一页')
  await wait(() => query('[data-line="10"]'), 'previous source page')

  show('dir', { kind: 'directory', entries: [{ name: '页#面%.txt', directory: false }] })
  files.set('dir/页#面%.txt', text('路径编码'))
  await wait(() => query('.preview-directory button'), 'directory list')
  query('.preview-directory button').click()
  await wait(() => query('.preview-source')?.textContent === '路径编码', 'escaped filename')

  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  show('image.png', { kind: 'image', data: pixel })
  await wait(() => query('.preview-media img')?.naturalWidth, 'image decode')
  press('放大')
  await wait(() => query('.preview-media img').style.width === '125%', 'image zoom')
  show('image.svg', text('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><script>parent.unsafe=true</script></svg>'))
  await wait(() => {
    const image = query('.preview-media img')
    return image?.src.startsWith('data:image/svg+xml') && image.naturalWidth > 0
  }, 'SVG image')
  check(!window.unsafe && !query('svg script'), 'SVG script executed')
  show('sample.pdf', page => ({ kind: 'pdf', data: pixel, page, pages: 5 }))
  await wait(() => query('.preview-page')?.textContent === '1 / 5', 'PDF page count')
  press('下一页')
  await wait(() => query('.preview-page')?.textContent === '2 / 5', 'PDF next page')

  const messages = []
  window.addEventListener('message', event => messages.push(event.data))
  show('page.html', text('<!doctype html><html><body>ok<script>parent.postMessage("ready","*")</script></body></html>'))
  await wait(() => query('.visual-frame iframe') && messages.includes('ready'), 'isolated HTML')
  check(query('iframe').contentDocument === null, 'HTML must not share an origin')
  show('unsupported.bin', { kind: 'unsupported' })
  await wait(() => query('.preview-empty [data-external-href]')?.dataset.externalHref === root + 'unsupported.bin', 'Finder fallback')
  show('gone.txt', { error: '文件已移走' })
  await wait(() => query('.preview-empty')?.textContent.includes('文件已移走'), 'read failure')
  let finishRead
  show('slow.txt', () => new Promise(resolve => { finishRead = resolve }))
  await wait(() => finishRead, 'initial read')
  show('fast.txt', text('ready'))
  finishRead(text('stale'))
  await wait(() => query('.preview-source')?.textContent === 'ready', 'stale read after tab switch')
  check(document.getElementById('draft').value === thread.draft && !window.calls.length, 'composer draft or unexpected RPC')
  check(handlers === window.webkit.messageHandlers, 'test bridge replaced')
  channel.port1.close()
  channel.port2.close()
  return true
})()
