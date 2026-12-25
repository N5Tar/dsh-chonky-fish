(async () => {
  const get = id => document.getElementById(id)
  const q = s => document.querySelector(s)
  function check(ok, reason) { if (!ok) throw new Error(reason) }
  const channel = new MessageChannel()
  async function wait(test, reason) {
    const until = performance.now() + 1600
    while (!await test()) {
      if (performance.now() > until) throw new Error(reason + ' · ' + get('inspector').innerText.slice(0, 150))
      await new Promise(resolve => {
        channel.port1.onmessage = resolve
        channel.port2.postMessage(null)
      })
    }
  }
  const calls = []
  const handlers = window.webkit.messageHandlers
  check(!window.workBrowserTarget && !window.openWorkPreview && !window.workBrowserChanged, 'plugins started before activation')
  Object.defineProperty(document, 'hidden', {value:false})
  let rejectNext = false, redirect
  const bridge = {
    async postMessage(m) {
      calls.push(m)
      if (m.action === 'restore') return []
      if (m.action === 'prepare' && m.navigate && redirect) {
        window.workBrowserChanged({tab:m.tab, url:redirect, loading:false})
        redirect = undefined
      }
      if (rejectNext && m.floating && m.action === 'show') {
        rejectNext = false
        throw new Error('mount rejected')
      }
      if (m.action === 'list') return { kind: 'directory', entries: m.href.endsWith('/src')
        ? [{ name: 'app.js', directory: 0 }] : [{name: 'src', directory: 1}] }
      if (m.action === 'read') return { kind:'text', text:'first\nsecond' }
      return true
    }
  }
  const shell = []
  Object.defineProperty(handlers, 'workTerminal', { configurable:true, value: {
    async postMessage(m) { shell.push(m); return true }
  } })
  for (const name of ['workFiles','workBrowser','workAutomation']) {
    Object.defineProperty(handlers, name, { value: bridge, configurable: true })
  }
  const project = { id:'p', name:'测试', path:'/project' }
  const a = { id:'a', projectId:'p', title:'主对话', worktreePath:'/tree', provider:'codex', status:'completed', draft:'未发送的内容',
    messages:[
      {id:'u', role:'user', text:'读一下 doc/说明.md'},
      {id:'s', role:'step', kind:'read', title:'读取文件', summary:'src/main.js、README.md', text:'ok'},
      {id:'d', role:'diff', text:'--- a/src/test.js\n+++ b/src/test.js\n+true'},
      {id:'m', role:'assistant', text:'[源码](src/app.js:2:4) 与 [文档](README.md#L18) 和 https://example.org\n\n' +
        '查看：reports/week.csv、文档.pdf。 localhost:8080\n\n' +
        '\x60src/page.ts:32\x60 \x60readme.txt\x60 \x60cat main.js\x60\n\n~~~js\nlet a = "foo.js"\n~~~'}
    ] }
  const b = {id:'b',projectId:'p',title:'另一个对话',status:'completed',provider:'agy',draft:'另外一份草稿',messages:[]}
  const state = { revision:0, projects:[project], threads:[a,b], providers:{codex:{available:true},agy:{available:true}} }
  window.receiveWork({requestId:window.calls.shift().requestId,ok:true,state:structuredClone(state)})
  const panel = get('inspector')
  const tabs = () => panel.querySelectorAll('.inspector-tab')
  const tab = value => Array.from(tabs()).find(t => t.dataset.tabId === value)
  const current = () => q('.inspector-tab[data-active=true]')
  const menus = []
  let choice
  Object.defineProperty(handlers, 'workTabMenu', { value: {
    async postMessage(menu) { menus.push(menu); const item = choice; choice = ''; return item || '' }
  }, configurable: true })
  function pick(value) {
    if (value === 'close') return current().querySelector('.tab-close').click()
    if (value === 'expand') return q('#inspectorTabs [data-action=expand]').click()
    if (value === 'new') { choice = 'browser'; return q('#inspectorTabs [data-action=new]').click() }
    tab(value).querySelector('.tab-title').click()
  }
  function context(node, action) {
    choice = action
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true }))
    check(menus.at(-1).items.includes(action), 'context menu missing ' + action)
  }
  function toolbars() {
    const bar = q('.bar').getBoundingClientRect(), tools = q('.inspector-bar')
    const rect = tools.getBoundingClientRect(), actions = get('inspectorActions')
    check(bar.top === 0 && rect.top === bar.top && rect.height === bar.height &&
      rect.bottom === actions.getBoundingClientRect().top &&
      actions.getBoundingClientRect().bottom === get('inspectorBody').getBoundingClientRect().top, 'inspector toolbar alignment')
    check(tools.scrollWidth <= tools.clientWidth && actions.scrollWidth <= actions.clientWidth &&
      q('.bar').scrollWidth <= q('.bar').clientWidth, 'toolbar overflow')
    if (innerWidth > 1040) check(Math.abs(bar.right - panel.getBoundingClientRect().left) < 1, 'thread header covers panel')
  }
  check(panel.hidden && !get('inspectButtons').hidden, 'initial state')
  check(q('#messages .user-message-markdown a[href*="/doc/"]') && !q('a[href*="cat%20main.js"]'), 'user file or inline command')
  check(q('#messages a[href="file:///tree/src/app.js"]')?.dataset.line === '2' &&
        q('#messages a[href="file:///tree/README.md"][data-line="18"]') &&
        q('#messages a[href="file:///tree/src/page.ts"]')?.dataset.line === '32', 'line references')
  check(q('#messages a[href="file:///tree/reports/week.csv"]') && q('#messages a[href="file:///tree/readme.txt"]') &&
        q('#messages a[href="http://localhost:8080/"]') && !q('pre a[href$="foo.js"]'), 'plain and inline links')
  check(q('.step-file[href="file:///tree/src/main.js"]') && q('.patch a[href="file:///tree/src/test.js"]'), 'tool and patch links')
  get('toggleInspector').click()
  await wait(() => q('.inspector-launcher'), 'missing launcher')
  check(!tabs().length && q('[data-surface=browser] kbd').textContent === 'B' &&
    q('[data-surface=terminal] kbd').textContent === 'T' && !q('[data-surface=files]'), 'empty panel choices')
  const key = (element, key) => element.dispatchEvent(new KeyboardEvent('keydown',{ key, bubbles:true, cancelable:true }))
  key(get('draft'), 't')
  check(!shell.length && q('.inspector-launcher'), 'typing in the composer opened a panel')
  key(q('.inspector-launcher'), 't')
  await wait(() => shell.some(m => m.action === 'open') || q('.terminal-panel [role=status]'), 'terminal launch')
  const term = shell.find(m => m.action === 'open')
  check(current().textContent === '终端 1', 'numbered terminal')
  check(term?.cwd === '/tree' && term.cols > 0 && term.rows > 0, 'terminal cwd and size ' + panel.innerText)
  const canvas = q('.terminal-surface canvas'), input = q('.t3-ghostty-input')
  input.value = '你好'
  input.dispatchEvent(new InputEvent('input',{ bubbles:true }))
  check(shell.at(-1).text === '你好', 'terminal input')
  window.workTerminalOutput(term.tab, btoa('test'))
  pick('new')
  await wait(() => tabs().length === 2 && q('.web-tools input'), 'browser next to terminal')
  check(menus.at(-1).items.join('/') === 'browser/terminal/files' && current().textContent === '浏览器', 'available surfaces')
  // Exercise the pointer sensor, not just the pure reorder operation.
  const sourceTab = tab(term.tab), destination = current()
  const start = sourceTab.getBoundingClientRect(), end = destination.getBoundingClientRect()
  const pointer = (node, type, x) => node.dispatchEvent(new PointerEvent(type, {
    pointerId:1, pointerType:'mouse', button:0, buttons:1, isPrimary:true, cancelable:true, bubbles:true,
    clientX:x, clientY:start.top + 10,
  }))
  pointer(sourceTab.querySelector('.tab-title'), 'pointerdown', start.left + 25)
  pointer(document, 'pointermove', start.left + 35)
  await wait(() => sourceTab.dataset.dragging === 'true', 'pointer drag did not start')
  pointer(document, 'pointermove', end.right - 8)
  await wait(() => sourceTab.getBoundingClientRect().left > start.left + 30, 'drag did not move')
  await wait(() => destination.dataset.over === 'true', 'drag target not recognized')
  pointer(document, 'pointerup', end.right - 8)
  await wait(() => tabs()[0] === destination && tabs()[1] === sourceTab, 'horizontal reordering')
  check(current() === destination, 'drag switched tabs')
  // dnd-kit suppresses the synthetic click immediately after pointerup.
  await new Promise(resolve => setTimeout(resolve, 70))
  pick(term.tab)
  await wait(() => q('.terminal-surface canvas') === canvas, 'session was lost when switching tabs')
  q('[aria-label="关闭侧栏"]').click()
  get('toggleInspector').click()
  await wait(() => q('.terminal-surface canvas') === canvas, 'session was lost when reopening panel')
  q('.thread[data-thread-id=b]').click()
  check(panel.hidden, 'terminal leaked into another conversation')
  q('.thread[data-thread-id=a]').click()
  await wait(() => q('.terminal-surface canvas') === canvas, 'switching threads restarted the shell')
  check(shell.filter(m => m.action === 'open').length === 1, 'shell was restarted')
  context(current(), 'all')
  await wait(() => panel.hidden && shell.at(-1).action === 'close', 'terminal close')
  get('toggleInspector').click()
  await wait(() => q('.inspector-launcher'), 'launcher after closing all')
  key(q('.inspector-launcher'), 'b')
  await wait(() => q('.web-tools input') && tabs().length === 1, 'browser launcher shortcut')
  pick('close')
  await wait(() => panel.hidden, 'last tab did not close')
  check(shell.filter(m => m.action === 'confirmClose').length === 1, 'one terminal close confirmation per batch')
  calls.length = 0
  get('showFiles').click()
  await wait(() => q('.file-tree-row button'), 'file tree')
  toolbars()
  q('.file-tree-row button').click()
  await wait(() => q('.tree-children button'), 'expand')
  check(q('.tree-children .file-tree-row')?.textContent === 'app.js', 'ordinary file row rendered extra directory value')
  q('.tree-children button').click()
  await wait(() => q('.preview-source'), 'read file')
  check(calls.find(m => m.action==='read')?.href === 'file:///tree/src/app.js', 'worktree root')
  check(panel.clientWidth > 284 && panel.getBoundingClientRect().right <= innerWidth + 1 &&
    q('.bar').scrollWidth <= q('.bar').clientWidth, 'panel bounds')
  check(current().dataset.preview === 'true', 'file tree opened a permanent tab')
  current().querySelector('.tab-title').dispatchEvent(new MouseEvent('dblclick', { bubbles:true }))
  await wait(() => current().dataset.preview === 'false', 'double click should keep the preview')
  window.openWorkPreview('file:///tree/src/app.js',2)
  await wait(() => q('.preview-source .is-selected')?.textContent==='second', 'jump to line')
  toolbars()
  check(tabs().length === 2, 'duplicate file tab')
  get('showBrowser').click()
  await wait(() => q('.web-tools input'), 'new tab')
  const address = q('.web-tools input')
  function navigate(value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(address,value)
    address.dispatchEvent(new Event('input',{bubbles:true}))
    address.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
  }
  navigate('javascript:alert(1)')
  await wait(() => q('.web-error:not([hidden])'), 'address policy')
  check(!calls.some(m => m.action === 'show'), 'unexpected site')
  navigate('localhost:8173')
  await wait(() => calls.some(m => m.action === 'show'), 'browser was not mounted')
  const frame = calls.find(m => m.action==='show')
  toolbars()
  check(frame.url==='http://localhost:8173/' && frame.width > 275 && frame.height > 160 &&
    frame.x+frame.width <= innerWidth && frame.y+frame.height <= innerHeight &&
    frame.y === get('inspectorBody').getBoundingClientRect().top, 'frame bounds')
  check(address.value === frame.url && q('.web-host').textContent === 'localhost:8173', 'address field lost URL')
  get('workSettings').showModal()
  await wait(() => calls.at(-1).action==='hide', 'settings should cover native page')
  get('workSettings').close()
  await wait(() => calls.at(-1).action==='show', 'restore after settings')
  window.workBrowserChanged({tab:frame.tab,title:'开发站',url:frame.url,loading:false,canGoBack:true})
  await wait(() => q('#inspector [aria-label="后退"]:enabled') && panel.textContent.includes('开发站'), 'browser state')
  q('#inspector [aria-label="后退"]').click()
  check(calls.at(-1).action==='back','browser command')
  if (innerWidth > 1040) {
    // Only a click switches the adaptive width between the two panes.
    const settle = async (test, reason) => {
      const until = performance.now() + 2000
      while (!test()) {
        if (performance.now() > until) throw new Error(reason + ' (width=' + panel.offsetWidth + ')')
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    const available = panel.parentElement.clientWidth
    const maxInspector = Math.max(300, available - 350)
    const click = node => node.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }))
    function passiveActivity(node, width) {
      for (const event of [new WheelEvent('wheel', { deltaY: 60, bubbles: true }),
        new FocusEvent('focusin', { bubbles: true }), new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
        new PointerEvent('pointerdown', { bubbles: true }), new MouseEvent('click', { bubbles: true })]) {
        node.dispatchEvent(event)
        check(panel.offsetWidth === width && !panel.dataset.resizing, event.type + ' changed the width')
      }
    }
    await settle(() => panel.offsetWidth === maxInspector && !panel.dataset.resizing, 'initial browser open should expand inspector')
    passiveActivity(get('draft'), maxInspector)
    click(get('draft'))
    check(panel.offsetWidth > 300, 'width change should animate smoothly instead of snapping immediately')
    await settle(() => panel.offsetWidth === 300 && !panel.dataset.resizing, 'conversation click should shrink inspector to 300px')
    passiveActivity(address, 300)
    const rect = panel.getBoundingClientRect()
    address.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect.left + 10, clientY: rect.top + 10 }))
    window.dispatchEvent(new Event('blur'))
    check(panel.offsetWidth === 300 && !panel.dataset.resizing, 'browser focus or pointer movement expanded inspector')
    click(address)
    check(panel.dataset.resizing === 'true', 'inspector click should start expanding the sidebar')
    click(get('draft'))
    check(panel.offsetWidth === 300 && !panel.dataset.resizing, 'conversation click should cancel inspector expansion before the next frame')
    window.workBrowserChanged({ tab: frame.tab, clicked: true })
    check(panel.offsetWidth < maxInspector, 'inspector expansion should animate smoothly instead of snapping immediately')
    await settle(() => panel.offsetWidth === maxInspector, 'native browser click should expand inspector to max width')
    const grip = get('inspectorGrip')
    for (let i = 0; i < 16; i++) grip.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight' }))
    window.workBrowserChanged({tab:frame.tab,canGoForward:true,human:true,agent:'Codex',colorScheme:'dark'})
    await wait(() => q('.takeover')?.textContent === '交还控制', 'handoff controls')
    toolbars()
    check(panel.offsetWidth === 300 && address.clientWidth > 40 &&
      q('.web-tools').getBoundingClientRect().top >= get('inspectorTabs').getBoundingClientRect().bottom,
      'address field or controls squeezed out during takeover')
    window.workBrowserChanged({tab:frame.tab,human:false,agent:null,colorScheme:'system'})
    grip.dispatchEvent(new MouseEvent('dblclick'))
    await wait(() => !q('.takeover'), 'restore toolbar')
  }
  pick('files')
  await wait(() => calls.at(-1).action==='list' && calls.some(m=>m.action==='hide'), 'hide on switching')
  get('showBrowser').click()
  await wait(() => calls.at(-1).action==='show' && calls.at(-1).tab===frame.tab, 'resume same browser')
  q('[aria-label="关闭侧栏"]').click()
  check(panel.hidden && get('draft').value===a.draft, 'close lost draft')
  window.openWorkPreview('http://localhost:8173/')
  await wait(() => q('.web-tools input'), 'reopen link')
  check(tabs().length === 3, 'duplicate browser tab')
  pick('expand')
  await wait(() => panel.classList.contains('is-wide') && !q('.bar').offsetWidth, 'expand panel')
  pick('expand')
  await wait(() => !panel.classList.contains('is-wide') && q('.bar').offsetWidth, 'restore panel')
  pick('new')
  await wait(() => tabs().length === 4 && q('.web-tools input')?.value === '', 'create from tab menu')
  const extra = current().dataset.tabId
  context(tab(frame.tab), 'duplicate')
  await wait(() => tabs().length === 5 && q('.web-tools input')?.value === frame.url, 'duplicate browser tab')
  const copy = current().dataset.tabId
  check(copy !== frame.tab && copy !== extra, 'duplicate must have its own tab')
  tab(extra).querySelector('.tab-title').dispatchEvent(new MouseEvent('click', { shiftKey:true, bubbles:true }))
  await wait(() => panel.querySelectorAll('[data-range=true]').length === 2, 'shift selection')
  check(current().dataset.tabId === copy, 'range changed active tab')
  key(document.body, 'Escape')
  await wait(() => !q('[data-range=true]') && !panel.hidden, 'escape closed panel instead of clearing selection')
  context(current(),'close')
  await wait(() => tabs().length === 4 && current().dataset.tabId === extra, 'close rightmost tab')
  pick(frame.tab)
  await wait(() => q('.web-tools input')?.value === frame.url, 'select by tab ID')
  pick('close')
  await wait(() => calls.some(m=>m.action==='close' && m.tab===frame.tab), 'native tab not released')
  await wait(() => current()?.dataset.tabId === extra, 'active close should prefer right neighbor')
  for (let i=0; i<6; i++) window.openWorkPreview('file:///tree/src/long-file-name-' + i + '.js')
  const viewport = () => q('.tab-viewport')
  await wait(() => q('[aria-label="向左滚动标签页"]:enabled') && viewport().scrollLeft > 0, 'tab overflow')
  toolbars()
  const before = viewport().scrollLeft
  viewport().dispatchEvent(new WheelEvent('wheel',{deltaY:-80,bubbles:true,cancelable:true}))
  check(viewport().scrollLeft < before, 'vertical wheel did not scroll tabs')
  context(tab(extra), 'right')
  await wait(() => tabs().length === 3 && current().dataset.tabId === extra, 'close tabs on right')
  tab('files').querySelector('.tab-title').dispatchEvent(new MouseEvent('click', { shiftKey:true, bubbles:true }))
  await wait(() => panel.querySelectorAll('[data-range=true]').length === 3, 'batch select')
  context(current(), 'selected')
  await wait(() => panel.hidden, 'close selection')
  check(calls.filter(m => m.action==='close' && m.tab===extra).length===1, 'batch leaked or double closed browser')
  function turn(status) {
    Object.assign(a, { status, turnId:'run' })
    state.revision++
    window.receiveWork({type:'update',state:structuredClone(state)})
  }
  const command = (operation, options) => window.workBrowserTarget({
    threadId:'a',turnId:'run',command:{operation,...options},
  })
  turn('running')
  const url = 'https://example.org/news'
  const {tabId} = await command('open', { url, reuseExistingTab:false })
  const lastFrame = () => calls.findLast(c => c.tab === tabId && c.action === 'show')
  await wait(() => lastFrame()?.floating, 'agent should start in a floating surface')
  check(panel.hidden && lastFrame().y + lastFrame().height <= get('composer').getBoundingClientRect().top + 1,
    'agent opened the panel or covered the composer')
  window.workBrowserChanged({tab:tabId, url, title:'新闻', loading:false})
  const status = async () => (await command('status')).tabs.find(t => t.tabId === tabId)
  q('.thread[data-thread-id=b]').click()
  check(calls.at(-1).action === 'hide' && calls.at(-1).tab === tabId && !(await status()).visible,
    'player leaked into a different thread')
  const background = await command('snapshot', { tabId })
  check(background.tabId === tabId && !background.pending && !background.tabs[0].floating, 'background snapshot blocked')
  const from = calls.length
  const other = await command('open', { url, reuseExistingTab: false })
  check(other.tabId && other.tabId !== tabId && calls.at(-1).action === 'prepare', 'background open blocked')
  window.workBrowserChanged({tab:other.tabId, url, title:'后台', loading:false})
  check((await command('act', {tabId:other.tabId})).tabId === other.tabId, 'background tab not ready')
  await command('close', {tabId:other.tabId})
  await command('open', {tabId})
  check(!calls.slice(from).some(m => m.action === 'show') && panel.hidden, 'background tab stole a surface')
  check((await window.workBrowserTarget({threadId:'a',turnId:'old',command:{operation:'status'}})).error,
    'obsolete turn still controls the tab')
  q('.thread[data-thread-id=a]').click()
  await wait(async () => (await status()).floating && panel.hidden, 'return to running thread did not restore mini player')
  get('showFiles').click()
  await wait(() => q('.file-tree'), 'files alongside mini player')
  check((await status()).floating, 'opening the tree dismissed an unrelated preview')
  pick(tabId)
  await wait(() => q('.web-tools input')?.value === url && !lastFrame().floating, 'dock matching player')
  check(!(await status()).floating, 'visible tab also floated')
  pick('files')
  await wait(() => q('.file-tree') && lastFrame().floating, 'switching away did not restore mini player')
  check(lastFrame().source === null, 'narrow sidebar replaced the default desktop viewport')
  get('workSettings').showModal()
  const lastSurface = () => calls.findLast(c => c.tab === tabId && c.floating)
  await wait(() => lastSurface().action === 'hide', 'modal should hide floating website')
  const hidden = await status()
  check(!hidden.visible && !hidden.floating, 'CLI saw a floating tab behind a modal')
  check((await command('snapshot')).tabId === tabId, 'modal blocked automation')
  get('workSettings').close()
  await wait(() => lastSurface().action === 'show', 'restore player after settings')
  window.workMiniPlayerAction(tabId, 'control')
  check((await command('act')).error?.includes('User has control'), 'mini player takeover')
  window.workMiniPlayerAction(tabId, 'control')
  window.workMiniPlayerAction(tabId, 'dock')
  await wait(() => q('.web-tools input')?.value === url, 'dock from floating controls')
  q('[aria-label="关闭侧栏"]').click()
  await wait(() => panel.hidden && lastFrame().floating, 'close sidebar to mini player')
  window.workMiniPlayerAction(tabId, 'dismiss')
  check(!(await status()).visible && !calls.some(c => c.tab === tabId && c.action === 'close'), 'dismiss closed the document')
  check((await command('snapshot')).tabId === tabId && !(await status()).visible, 'dismiss stopped automation')
  await command('open', {tabId})
  await wait(async () => (await status()).floating && panel.hidden, 'explicit reopen did not restore floating tab')
  const next = await command('open', {url, reuseExistingTab:false})
  check(next.tabId !== tabId && !(await status()).floating, 'agent target matched by URL')
  window.workMiniPlayerAction(tabId, 'dock')
  check(panel.hidden, 'stale mini player stole focus')
  await command('close', {tabId:next.tabId})
  check(panel.hidden && calls.some(c => c.tab === next.tabId && c.action === 'close'), 'agent close reopened the panel')
  rejectNext = true
  const failed = await command('open', { url, reuseExistingTab:false })
  const retry = { tabId: failed.tabId }
  const frames = () => calls.filter(c => c.tab === failed.tabId && c.action === 'show')
  const failure = await command('status', retry)
  const badTab = failure.tabs.find(t => t.tabId === failed.tabId)
  check(!badTab.visible && !badTab.floating && failure.loadError === 'mount rejected', 'failed mount reported as visible')
  await command('open', retry)
  check(frames().length === 2 && !(await command('status', retry)).loadError, 'explicit reopen did not retry')
  window.workBrowserChanged({tab:retry.tabId, url, loading:false, error:'network offline'})
  const beforeRetry = calls.length
  const navigations = () => calls.slice(beforeRetry).filter(c => c.tab === retry.tabId && c.action === 'prepare' && c.navigate)
  check((await command('status', {...retry, poll:true})).error === 'network offline' &&
    !navigations().length, 'poll navigated again after a load error')
  redirect = url + '/redirect'
  const restoredPage = await command('open', retry)
  check(navigations().length === 1 && navigations()[0].url === url && !restoredPage.loading &&
    restoredPage.url === url + '/redirect' && !restoredPage.loadError, 'native completion lost on same-URL retry')
  await command('close', retry)
  rejectNext = true
  const stale = await command('open', { url, reuseExistingTab:false })
  const change = { tabId:stale.tabId, url:url + '/new' }
  await command('open', change)
  check(calls.some(c => c.tab === stale.tabId && c.action === 'prepare' && c.navigate && c.url === change.url),
    'retry lost new URL')
  await command('close', {tabId:stale.tabId})
  await command('open', {tabId})
  turn('completed')
  check(calls.at(-1).action === 'hide' && calls.at(-1).tab === tabId && panel.hidden, 'turn leaked mini player')
  check((await window.workBrowserTarget({threadId:'a',turnId:null,command:{operation:'open',url}})).error,
    'empty turn ID reactivated completed automation')
  turn('running')
  await command('open', { tabId })
  q('.thread[data-thread-id=b]').click()
  turn('cancelling')
  check((await command('act', { tabId })).error?.includes('turn has ended') &&
    calls.some(m => m.tab === tabId && m.action === 'control' && m.release), 'background cancellation retained control')
  turn('completed')
  q('.thread[data-thread-id=a]').click()
  check(panel.hidden && (await command('status')).error, 'finished background turn was reactivated')
  const previous = window.workBrowserTarget
  delete handlers.workAutomation
  turn('running')
  check(!window.workBrowserTarget && !window.workMiniPlayerAction && window.workBrowserChanged &&
    calls.some(c => c.action === 'close' && c.tab === tabId), 'automation survived disposal')
  check((await previous({ threadId:'a', turnId:'run', command:{ operation:'open', url } })).error,
    'old controller retained access after disposal')
  delete handlers.workFiles
  delete handlers.workTerminal
  turn('running')
  check(get('showFiles').hidden && !get('showBrowser').hidden, 'manual toolbar')
  window.openWorkPreview('file:///tree/src/app.js')
  check(panel.hidden, 'disabled files opened a tab')
  window.openWorkPreview(url)
  await wait(() => q('.web-tools input')?.value === url && tabs().length === 1, 'first browser-only tab')
  check(!q('.takeover'), 'manual browser has automation controls')
  pick('close')
  await wait(() => panel.hidden && calls.at(-1).action === 'close', 'first browser-only tab could not close')
  delete handlers.workBrowser
  Object.defineProperty(handlers, 'workFiles', {value:bridge, configurable:true})
  turn('completed')
  check(!get('showFiles').hidden && get('showBrowser').hidden && !window.workBrowserChanged, 'files toolbar')
  window.openWorkPreview(url)
  check(panel.hidden, 'disabled browser opened a tab')
  get('showFiles').click()
  await wait(() => q('.file-tree'), 'files without browser')
  q('#inspectorTabs [data-action=new]').click()
  check(menus.at(-1).items.join('/') === 'files', 'file-only menu created browser tabs')
  delete handlers.workFiles
  turn('completed')
  check(panel.hidden && get('inspectButtons').hidden && !window.openWorkPreview && !get('showFiles').onclick,
    'inactive inspector retained handlers')
  for (const name of ['workBrowser','workAutomation']) {
    Object.defineProperty(handlers, name, {value:bridge, configurable:true})
  }
  turn('running')
  const restored = await command('open', {url})
  await wait(() => calls.some(c => c.tab === restored.tabId && c.action === 'show' && c.floating), 'reactivate')
  window.receiveWork({type:'disconnected'})
  check(!window.workBrowserChanged && !window.workBrowserTarget && !window.openWorkPreview &&
    calls.some(c => c.tab === restored.tabId && c.action === 'close'), 'disconnect retained browser')
  check(!window.calls.length && handlers === window.webkit.messageHandlers, 'unexpected work command')
  channel.port1.close()
  channel.port2.close()
  return true
})()
