// workBrowserTarget lives in the trusted work document, never in websites.
// It alone knows which tabs belong to a thread and which surface is visible.
export function installAutomation(request, webview) {
  // Only the top preview occupies the native HWND rectangle. Covered views
  // stay prepared in their own WebView2, with accessible titles above it.
  const players = new Map()
  let stack, top, bounds
  function layout() {
    if (!players.size) {
      stack?.remove()
      stack = top = bounds = undefined
      return
    }
    top = [...players.values()].at(-1)
    const { x,y,width,height } = top.body
    const w = Math.min(420,width-16)
    const left = x+width-w-8
    const cap = Math.max(44,Math.floor(height*.4))
    Object.assign(stack.style,{left:left+'px',top:y+8+'px',width:w+'px',maxHeight:cap+'px'})
    for (const player of players.values()) {
      player.element.classList.toggle('is-covered',player!==top)
      player.heading.textContent = players.size===1 ? '网页操作' : player.title
    }
    stack.scrollTop = stack.scrollHeight
    const bottom = Math.ceil(stack.getBoundingClientRect().bottom)
    const next = {...top.body,x:left,y:bottom,width:w,height:Math.min(Math.floor(height*.55),255,y+height-bottom)}
    if (w<=0 || next.height<=0) return request('browser',{action:'hide',floating:true,tab:top.body.tab})
    const key = JSON.stringify(next)
    if (key===bounds) return
    bounds=key
    return request('browser',next).catch(e=>{ if (key===bounds) bounds=undefined; throw e })
  }
  function display(body) {
    const {tab}=body
    if (!stack) {
      stack=document.createElement('div')
      stack.className='win-web-stack'
      document.body.append(stack)
    }
    let player=players.get(tab)
    if (!player) {
      const element=document.createElement('section')
      element.className='win-web-player'
      const heading=document.createElement('strong')
      heading.tabIndex=0
      heading.setAttribute('role','button')
      heading.onclick=()=>{
        if (top===player || !players.has(tab)) return
        players.delete(tab)
        players.set(tab,player)
        stack.append(element)
        layout()?.catch(()=>{})
      }
      heading.onkeydown=e=>{
        if (e.key==='Enter'||e.key===' ') { e.preventDefault(); heading.click() }
      }
      element.append(heading)
      function button(text,action) {
        const node=document.createElement('button')
        node.type='button'
        node.textContent=text
        node.className='cf-btn is-sm is-ghost'
        node.onclick=()=>window.workMiniPlayerAction?.(tab,action)
        element.append(node)
        return node
      }
      const control=button('接管','control')
      button('在侧栏打开','dock')
      button('收起','dismiss')
      stack.append(element)
      player={element,heading,control,title:new URL(body.url).host}
      players.set(tab,player)
    }
    player.body=body
    player.control.textContent=body.owner==='human'?'交还控制':'接管'
    return layout()
  }
  webview.addEventListener('message', async ({ data }) => {
    if (data.type==='browserChanged' && players.has(data.tab) && data.title) {
      const p=players.get(data.tab)
      p.title=data.title
      if (players.size>1) p.heading.textContent=p.title
    }
    if (data.type !== 'browser') return
    const { id, threadId, turnId, command } = data
    let state
    try {
      state = await window.workBrowserTarget({ threadId, turnId, command }, data.foreground)
    } catch { state = { error: 'Browser not ready or unavailable.' } }
    webview.postMessage({ type: 'browserTarget', id, state })
  })
  return { multiple:true, isFront:tab=>top?.body.tab===tab, async postMessage(body) {
    // The work document and all native tabs share a single workspace lifetime.
    if (body.action === 'restore') return []
    if (body.action==='show' && body.floating) return display(body)
    const player=players.get(body.tab)
    if (player && body.action==='control') {
      player.control.textContent=body.owner==='human'?'交还控制':'接管'
      player.body.owner=body.owner
    }
    if (player && (body.action==='close' || body.action==='hide' && body.floating ||
        body.action==='show' && !body.floating)) {
      player.element.remove()
      players.delete(body.tab)
      const sent=request('browser',body)
      const [result]=await Promise.all([sent,layout()])
      return result
    }
    return request('browser',body)
  } }
}
