(async () => {
  const query = selector => document.querySelector(selector)
  const check = (value, reason) => { if (!value) throw new Error(reason) }
  async function wait(predicate, reason) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    throw new Error(reason + ' · ' + JSON.stringify(reports).slice(0, 500) + ' · ' + query('#messages').innerText.slice(-160))
  }
  const reports = []
  window.addEventListener('message', event => reports.push(event.data))
  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>店铺经营看板</title><style>
    :root { color-scheme: light; }
    main { height: 368px; }
</style></head><body>
<main><button onclick="this.textContent='本月';this.parentNode.style.height='408px'">本周</button></main>
<script>
  const button = document.querySelector('button')
  button.click()
  let isolated = false
  try { parent.document.querySelector('#draft').value='unsafe' } catch { isolated = true }
  parent.postMessage({ready:button.textContent, isolated, color:getComputedStyle(document.body).color}, '*')
  let ok = false
  async function testBridge(){
    try { await window.webkit.messageHandlers.workVisual.postMessage({action:'prepare',html:'x'}); ok = true } catch {}
    parent.postMessage({bridge:ok}, '*')
  }
  testBridge()
  addEventListener('message', e => { if (e.data === 'test-click') {
    button.textContent = '交互成功'; button.parentNode.style.height='476px'
    parent.postMessage({clicked:button.textContent}, '*')
  } })
</script></body></html>`
  const user = { id: 'q', role: 'user', text: '做一个 dashboard 试试' }
  const message = { id: 'a', turnId: 't', role: 'assistant', status: 'start', text: html.slice(0,-8) }
  const thread = { id: 'a', projectId: 'p', provider: 'codex', title: '看板', draft: '', status: 'running', messages: [user,message] }
  const state = { revision: 0, projects: [{id:'p',name:'测试',path:'/tmp/project'}], threads: [thread],
    providers: { codex: {available:true}, agy: {available:true} } }
  const push = () => window.receiveWork({ type:'update',state:structuredClone({...state,revision:++state.revision}) })
  window.receiveWork({requestId:window.calls.shift().requestId,ok:true,state:structuredClone(state)})
  check(query('.visual-loading') && !query('iframe') && !query('#messages').textContent.includes(':root'), 'streaming')
  thread.messages.push({ ...message, id:'continued', status:'continuation', text:html.slice(-8) })
  thread.status = 'completed'
  push()
  const frame = query('.visual-frame iframe')
  check(!query('#messages .message > strong'), 'unexpected CLI heading on visual')
  check(frame && frame.title === '店铺经营看板' && frame.sandbox.value === 'allow-scripts allow-forms', 'frame')
  await wait(() => reports.some(x => x.ready === '本月' && x.isolated), 'no app interaction')
  await wait(() => reports.some(x => x.bridge === false), 'subframe reached native bridge')
  await wait(() => parseInt(frame.style.height) >= 408, 'no dynamic height')
  check(frame.contentDocument === null && !query('#messages').textContent.includes(':root') && !window.calls.length, 'source leaked')
  const press = label => query('.visual-actions [aria-label="' + label + '"]').click()
  press('全屏显示')
  await wait(() => query('.visual-frame:modal'), 'fullscreen')
  frame.contentWindow.postMessage('test-click', '*')
  await wait(() => reports.some(x => x.clicked === '交互成功') && parseInt(frame.style.height) >= 476, 'fullscreen state')
  press('退出全屏')
  press('显示源码')
  await wait(() => query('.visual-frame pre')?.textContent.includes(':root'), 'no source')
  press('显示预览')
  push()
  await wait(() => !frame.parentElement.hidden, 'preview switch')
  check(frame === query('iframe') && reports.filter(x=>x.ready).length === 1, 'reload on update')
  press('刷新预览')
  await wait(() => reports.filter(x=>x.ready).length === 2, 'refresh')
  thread.messages = [{...user,text:html}, {...message,text:'~~~html\n<button>代码</button>\n~~~'}]
  push()
  check(!query('iframe') && query('.user').textContent.includes('<title>') && query('pre code').textContent.includes('<button>'), 'user html executed')
  thread.messages = [user,{...message, role:'visual',text:html}]
  push()
  await wait(() => reports.filter(x=>x.ready).length === 3, 'visual history')
  check(query('#feed').scrollWidth <= query('#feed').clientWidth, 'horizontal overflow')
  thread.messages = [user,{...message, id:'vh', text:'<html><body style="min-height:100vh">看板</body></html>'}]
  push()
  await wait(() => query('iframe')?.style.height === '800px', 'viewport height feedback loop')
  return true
})()
