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
      if (m.action === 'navigate' && redirect) {
        window.workBrowserChanged({tab:m.tab, url:redirect, loading:false})
        redirect = undefined
      }
      if (rejectNext && m.floating && m.action === 'show') {
        rejectNext = false
        throw new Error('mount rejected')
      }
      if (m.action === 'list') return { kind: 'directory', entries: m.href.endsWith('/src')
        ? [{ name: 'app.js', directory: false }] : [{name: 'src', directory: true}] }
      if (m.action === 'read') return { kind:'text', text:'first\nsecond' }
      return true
    }
  }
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
  const tabs = () => panel.querySelectorAll('.tab-picker optgroup:first-child option')
  function pick(value) {
    const menu = q('.tab-picker select')
    menu.value = value
    check(menu.value === value, 'tab action missing')
    menu.dispatchEvent(new Event('change', { bubbles:true }))
  }
  function singleToolbar() {
    const bar = q('.bar').getBoundingClientRect(), tools = q('.inspector-bar')
    const rect = tools.getBoundingClientRect()
    check(bar.top === 0 && rect.top === bar.top && rect.height === bar.height &&
      rect.bottom === get('inspectorBody').getBoundingClientRect().top, 'stacked inspector toolbar')
    check(tools.scrollWidth <= tools.clientWidth && q('.bar').scrollWidth <= q('.bar').clientWidth, 'toolbar overflow')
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
  get('showFiles').click()
  await wait(() => q('.file-tree-row button'), 'file tree')
  singleToolbar()
  q('.file-tree-row button').click()
  await wait(() => q('.tree-children button'), 'expand')
  q('.tree-children button').click()
  await wait(() => q('.preview-source'), 'read file')
  check(calls.find(m => m.action==='read')?.href === 'file:///tree/src/app.js', 'worktree root')
  check(panel.clientWidth > 284 && panel.getBoundingClientRect().right <= innerWidth + 1 &&
    q('.bar').scrollWidth <= q('.bar').clientWidth, 'panel bounds')
  window.openWorkPreview('file:///tree/src/app.js',2)
  await wait(() => q('.preview-source .is-selected')?.textContent==='second', 'jump to line')
  singleToolbar()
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
  singleToolbar()
  check(frame.url==='http://localhost:8173/' && frame.width > 275 && frame.height > 160 &&
    frame.x+frame.width <= innerWidth && frame.y+frame.height <= innerHeight &&
    frame.y === q('.bar').getBoundingClientRect().bottom, 'frame bounds')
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
    const grip = get('inspectorGrip')
    for (let i = 0; i < 10; i++) grip.dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight' }))
    window.workBrowserChanged({tab:frame.tab,canGoForward:true,human:true,agent:'Codex',colorScheme:'dark'})
    await wait(() => q('.takeover')?.textContent === '交还控制', 'handoff controls')
    singleToolbar()
    check(panel.offsetWidth === 300 && address.clientWidth > 40 &&
      q('.web-tools').getBoundingClientRect().right <= get('inspectorTabs').getBoundingClientRect().left,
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
  await wait(() => tabs().length === 4 && !q('.web-tools input').value, 'create from tab menu')
  pick(frame.tab)
  await wait(() => q('.web-tools input')?.value === frame.url, 'select by tab ID')
  pick('close')
  await wait(() => calls.some(m=>m.action==='close' && m.tab===frame.tab), 'native tab not released')
  q('[aria-label="关闭侧栏"]').click()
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
  check(calls.at(-1).action === 'hide' && calls.at(-1).tab === tabId &&
    (await command('status')).error?.includes('not visible'), 'player leaked into a different thread')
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
  const navigations = () => calls.filter(c => c.tab === retry.tabId && c.action === 'navigate')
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
  check((await command('open', change)).resumeOpen, 'new URL should remount before navigating')
  await command('open', { ...change, poll:true })
  check(calls.some(c => c.tab === stale.tabId && c.action === 'navigate' && c.url === change.url), 'retry lost new URL')
  await command('close', {tabId:stale.tabId})
  await command('open', {tabId})
  turn('completed')
  check(calls.at(-1).action === 'hide' && calls.at(-1).tab === tabId && panel.hidden, 'turn leaked mini player')
  check((await window.workBrowserTarget({threadId:'a',turnId:null,command:{operation:'open',url}})).error,
    'empty turn ID reactivated completed automation')
  const previous = window.workBrowserTarget
  delete handlers.workAutomation
  turn('running')
  check(!window.workBrowserTarget && !window.workMiniPlayerAction && window.workBrowserChanged &&
    calls.some(c => c.action === 'close' && c.tab === tabId), 'automation survived disposal')
  check((await previous({ threadId:'a', turnId:'run', command:{ operation:'open', url } })).error,
    'old controller retained access after disposal')
  delete handlers.workFiles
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
  check(!q('.tab-picker option[value=new]') && !q('[data-action=new]'), 'file-only menu created browser tabs')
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
