(async () => {
  const handlers = window.webkit.messageHandlers
  for (const name of ['workFiles','workBrowser']) {
    Object.defineProperty(handlers, name, { value: { postMessage() { throw new Error('unexpected panel request') } } })
  }
  const query = selector => document.querySelector(selector)
  const check = (value, reason) => { if (!value) throw new Error(reason) }
  async function wait(predicate, reason) {
    // Let React flush click updates before polling. Offscreen WebKit can
    // throttle each timer to a second when the display is locked.
    await Promise.resolve()
    for (let attempt = 0; attempt < 80; attempt++) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 12))
    }
    throw new Error(reason)
  }
  const writes = [], blocked = []
  document.addEventListener('securitypolicyviolation', event => blocked.push(event.violatedDirective))
  Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async text => { writes.push(text) },
    write: async data => { writes.push(data) },
  } })
  const user = { id: 'u', role: 'user', text: '**问题**\n<b>保留源标签</b>\n~路径~' }
  const answer = { id: 'r', role: 'assistant', text: '## 进度\n\n~~~js title="test.js"\nconst number = 12' }
  const thread = { id: 'a', projectId: 'p', provider: 'codex', title: '测试', draft: '', status: 'running', messages: [user, answer] }
  const state = { revision: 0, projects: [{ id: 'p', name: '测试', path: '/tmp/project' }], threads: [thread],
    providers: { codex: { available: true }, agy: { available: true } } }
  const update = () => {
    state.revision++
    window.receiveWork({ type: 'update', state: structuredClone(state) })
  }
  const request = window.calls.shift()
  window.receiveWork({ requestId: request.requestId, ok: true, state: structuredClone(state) })
  const body = query('#messages .message:not(.user) .chat-markdown')
  const q = selector => body.querySelector(selector)
  const prompt = query('#messages .user .body')
  check(prompt.querySelector('strong').textContent === '问题' && prompt.querySelector('br') &&
    !prompt.querySelector('b,del') && prompt.textContent.includes('<b>保留源标签</b>'), 'prompt HTML policy')
  const heading = q('h2'), code = q('[data-language="js"]')
  check(heading?.textContent === '进度' && code?.textContent.includes('test.js'), 'Words or fence parser failed')
  const icon = code.querySelector('[data-icon-token=javascript]')
  check(icon && document.getElementById(icon.dataset.pierreIcon), 'Pierre filename icon missing')
  await wait(() => code.querySelector('.line span'), 'no syntax tokens')
  code.querySelector('[aria-label="关闭自动换行"]').click()
  await wait(() => code.dataset.wrap === 'false', 'wrap toggle')
  answer.text += '3\n~~~\n\n正在检查'
  update()
  check(q('h2') === heading && q('pre code').textContent.includes('123'), 'streamed code did not extend')
  const range = document.createRange()
  range.selectNodeContents(heading)
  getSelection().removeAllRanges()
  getSelection().addRange(range)
  answer.text += '。'
  thread.status = 'completed'
  update()
  check(getSelection().toString() === '进度' && q('h2') === heading && code === q('[data-language="js"]') &&
    code.dataset.wrap === 'false', 'completion replaced selection or code')
  code.querySelector('[aria-label="复制代码"]').click()
  check(writes.pop() === 'const number = 123', 'copy code source')
  query('#messages .copy-reply').click()
  check(writes.pop() === answer.text, 'copy full markdown')
  const rich = { id: 'extra', role: 'assistant', text: [
    '# 概览', '**好。**中文 ~~已结束~~ 和 `inline`，[链接](https://example.org) 与 [源码](src/app.js:82)。',
    '- [x] 完成\n- [ ] 等待', '> [!TIP]\n> 使用 $E=mc^2$', '1. 一\n2. 二',
    '| 项目 | 比例 |\n| :-- | --: |\n| 大肥鱼 | 50% |',
    '<details open><summary>更多</summary><kbd>⌘</kbd> <em>说明</em></details>',
    '~~~html\n<img src="x" onerror="bad()">\n~~~',
    '~~~markdown\n### 子标题\n~~~',
    '~~~mermaid\nflowchart LR\n A --> B\n~~~',
    '文献[^n]\n\n[^n]: 引用',
  ].join('\n\n') }
  thread.messages.push(rich)
  update()
  const card = query('#messages .message:last-child .chat-markdown')
  const inCard = selector => card.querySelector(selector)
  check(inCard('h1')?.textContent === '概览' && inCard('strong')?.textContent === '好。' &&
    inCard('del') && inCard('ol') && inCard('input[type=checkbox]:checked:disabled') && inCard('[data-alert=tip]'),
    'CJK or GFM missing')
  check(inCard('[data-markdown-math] svg') && inCard('[data-footnotes]') &&
    inCard('details[open] summary') && inCard('kbd') && inCard('em'), 'math, footnotes or HTML')
  check(handlers === window.webkit.messageHandlers && inCard('a[href="file:///tmp/project/src/app.js"]') &&
    inCard('a[href="https://example.org/"]'), 'link destinations')
  check(inCard('.chat-markdown-file-link [data-icon-token=javascript]') &&
    inCard('[data-language=html] [data-icon-token=html]') && inCard('[data-alert=tip] svg'), 'file, language or alert icon')
  check(inCard('[data-language="html"] code').textContent.includes('<img ') && !inCard('[data-language="html"] img'), 'active HTML fence')
  check(inCard('table td').textContent === '大肥鱼' && getComputedStyle(inCard('td:last-child')).textAlign === 'right', 'table layout')
  async function copyTable(format) {
    inCard('.table-actions button').click()
    const selector = '[data-format="' + format + '"]'
    await wait(() => query(selector), 'missing copy menu')
    query(selector).click()
    await wait(() => !query(selector) && writes.length, 'copy ' + format)
    return writes.pop()
  }
  check((await copyTable('csv')).includes('大肥鱼,50%'), 'copy CSV')
  check((await copyTable('tsv')).includes('大肥鱼\t50%'), 'copy TSV')
  check((await copyTable('markdown')).includes('| 大肥鱼 | 50% |'), 'copy Markdown')
  for (const format of ['html', 'chat']) {
    const [item] = await copyTable(format)
    const html = await (await item.getType('text/html')).text()
    check(html.includes('大肥鱼') && html.includes(format === 'chat' ? '<pre>' : '<table '), 'copy rich table')
  }
  const [png] = await copyTable('png')
  check((await png.getType('image/png')).size > 0, 'copy table image')
  inCard('[aria-label="预览 Markdown"]').click()
  await wait(() => inCard('.code-preview h3')?.textContent === '子标题', 'missing rendered fence')
  await wait(() => inCard('[data-markdown-mermaid] img')?.naturalWidth > 0, 'diagram decode')
  inCard('[aria-label="放大图表"]').click()
  await wait(() => inCard('dialog[open]'), 'diagram preview')
  inCard('[aria-label="放大细节"]').click()
  await wait(() => inCard('dialog [aria-pressed=true]'), 'diagram zoom')
  inCard('[aria-label="关闭预览"]').click()
  await wait(() => !inCard('dialog'), 'close diagram preview')
  inCard('[data-language="mermaid"] [aria-label="显示源码"]').click()
  await wait(() => inCard('[data-language="mermaid"] pre')?.textContent.includes('A --> B'), 'diagram source')
  check(getComputedStyle(inCard('strong')).fontWeight >= 600 && query('#feed').scrollWidth <= query('#feed').clientWidth, 'rich layout')
  rich.text = [
    '<button id="send">发送</button><form><input autofocus name="draft"></form>',
    '<img src="https://example.org/pixel" onerror="window.pwn=true">',
    '<a href="javascript:alert(1)">危险</a> [危险](data:text/html,bad)',
    '<iframe srcdoc="bad"></iframe><script>window.pwn=true</script>',
    '<svg onload="window.pwn=true"><foreignObject>bad</foreignObject></svg>',
    '<div style="position:fixed" id="draft" onclick="window.pwn=true">文本</div>',
  ].join('\n\n')
  update()
  check(!inCard('script, iframe, img, button, input:not([disabled]), form, svg, [onclick], [onerror], [style], #send, #draft') &&
    !inCard('a[href^="javascript:"], a[href^="data:"]') && !window.pwn && !window.calls.length && !blocked.length,
    'unsafe content or resource request: ' + blocked.join())
  thread.messages = [user, { id: 's', role: 'step', kind: 'reasoning', title: '分析', text: '**分支**\n第二行' }]
  update()
  query('#messages [data-kind=reasoning] summary').click()
  check(query('.work-prose strong')?.textContent === '分支' && query('.work-prose br'), 'reasoning markdown')
  // Regression for macOS 14 WebKit maxNumWebAssemblyFastMemories=4 SIMD BBQ OSR crash:
  // streaming 6 code fences in one running turn must reuse the single highlights instance.
  const multi = { id: 'multi-fence', role: 'assistant', text: [
    '```json\n{"a": 1}\n```',
    '```sql\nSELECT 1 FROM t;\n```',
    '```bash\necho "ok"\n```',
    '```python\ndef f(x): return x\n```',
    '```ts\nconst n: number = 1\n```',
    '```rust\nfn main() {}\n```',
  ].join('\n\n') }
  thread.status = 'running'
  thread.messages = [user, multi]
  update()
  await wait(() => document.querySelectorAll('#messages [data-language] .line span').length >= 6, 'multi-fence streaming highlight')
  multi.text += '\n\n```sql\nSELECT 2;\n```'
  update()
  await wait(() => document.querySelectorAll('#messages [data-language="sql"]').length === 2, 'appended streaming fence')
  return true
})()
