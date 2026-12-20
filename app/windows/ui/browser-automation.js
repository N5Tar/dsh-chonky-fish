// workBrowserTarget lives in the trusted work document, never in websites.
// It alone knows which tabs belong to a thread and which surface is visible.
export function installAutomation(request, webview) {
  let player
  function dismiss() {
    player?.element.remove()
    player = null
  }
  function label(owner) {
    if (player) player.control.textContent = owner === 'human' ? '交还控制' : '接管'
  }
  function floatingBounds({ tab, owner, x, y, width, height }) {
    if (player?.tab !== tab) {
      dismiss()
      const element = document.createElement('section')
      element.className = 'win-web-player'
      const heading = document.createElement('strong')
      heading.textContent = '网页操作'
      element.append(heading)
      function button(text, action) {
        const node = document.createElement('button')
        node.textContent = text
        node.className = 'cf-btn is-sm is-ghost'
        node.onclick = () => window.workMiniPlayerAction?.(tab, action)
        element.append(node)
        return node
      }
      const control = button('接管', 'control')
      button('在侧栏打开', 'dock')
      button('收起', 'dismiss')
      document.body.append(element)
      player = { tab, element, control }
    }
    label(owner)
    const w = Math.min(420, width - 16)
    const h = Math.min(255, Math.floor(height * 0.55))
    const left = x + width - w - 8
    const top = y + 8
    Object.assign(player.element.style, { left: left + 'px', top: top + 'px', width: w + 'px' })
    const bottom = Math.ceil(player.element.getBoundingClientRect().bottom)
    return { x: left, y: bottom, width: w, height: Math.min(h, y + height - bottom) }
  }
  webview.addEventListener('message', async ({ data }) => {
    if (data.type !== 'browser') return
    const { id, threadId, turnId, command } = data
    let state
    try {
      state = await window.workBrowserTarget({ threadId, turnId, command }, data.foreground)
    } catch { state = { error: 'Browser not ready or unavailable.' } }
    webview.postMessage({ type: 'browserTarget', id, state })
  })
  return { async postMessage(body) {
    // The work document and all native tabs share a single workspace lifetime.
    if (body.action === 'restore') return []
    if (body.tab === player?.tab) {
      if (body.action === 'control') label(body.owner)
      if (body.action === 'close' || (body.action === 'hide' && body.floating) ||
          (body.action === 'show' && !body.floating)) dismiss()
    }
    if (body.action === 'show' && body.floating) body = { ...body, ...floatingBounds(body) }
    try { return await request('browser', body) }
    catch (error) {
      if (body.floating && body.tab === player?.tab) dismiss()
      throw error
    }
  } }
}
