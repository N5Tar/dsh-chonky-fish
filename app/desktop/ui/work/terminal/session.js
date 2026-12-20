import { GhosttyTerminalSurface } from './ghostty/surface.ts'
import { trackKeyboardLayout } from './ghostty/keyboardLayout.ts'
import { decodeAsset } from './ghostty/asset.ts'
import { TERMINAL_PALETTES } from './palette.ts'
import { referenceHref } from '../markdown/algorithms/destination.js'

function themeFor(mount) {
  const dark = document.documentElement.dataset.fish === 'dark'
  const style = getComputedStyle(mount)
  function color(value, fallback) {
    const match = /^rgba?\((\d+), (\d+), (\d+)/.exec(value)
    return match ? { r: +match[1], g: +match[2], b: +match[3] } : fallback
  }
  const foreground = color(style.color, dark ? { r:237,g:241,b:247 } : { r:28,g:33,b:41 })
  return {
    foreground, cursor: foreground,
    background: color(style.backgroundColor, dark ? { r:14,g:18,b:24 } : { r:255,g:255,b:255 }),
    palette: TERMINAL_PALETTES[dark ? 'dark' : 'light'],
    selectionBackground: dark ? 'rgba(180,203,255,.25)' : 'rgba(37,63,99,.2)',
  }
}

// The session owns the canvas and PTY. The active tab only borrows its DOM.
export function startTerminals(openLink) {
  const port = window.webkit.messageHandlers.workTerminal
  const sessions = new Map()
  const stopLayout = trackKeyboardLayout()
  function output(key, chunk) {
    sessions.get(key)?.receive(chunk)
  }
  window.workTerminalOutput = output

  function create(tab) {
    const node = document.createElement('div'), mount = document.createElement('div')
    node.className = 'terminal-panel'
    mount.className = 'terminal-surface'
    node.append(mount)
    const decoder = new TextDecoder()
    let surface, started = false, closed = false
    function status(text) {
      if (closed) return
      const note = node.querySelector('[role=status]') || document.createElement('div')
      note.className = 'tree-note'
      note.role = 'status'
      note.textContent = text
      node.append(note)
    }
    function send(action, data = {}) {
      if (closed || tab.ended) return
      port.postMessage({ action, tab: tab.key, ...data }).catch(error => {
        if (action === 'open') tab.ended = true
        status(error?.message || String(error))
      })
    }
    const input = (text, binary = false) => send('write', { text, binary })
    function paint() {
      surface?.setTheme(themeFor(mount))
    }
    return {
      node,
      async start() {
        try {
          surface = await GhosttyTerminalSurface.create(mount, {
            theme: themeFor(mount), linkFolder: tab.cwd,
            get visible() { return mount.isConnected && !closed },
            onData: input, onBinary: text => input(text, true), onReply: input,
            onResize(cols, rows) {
              if (started) send('resize', { cols, rows })
              else if (!closed) { started = true; send('open', { cols, rows, cwd: tab.cwd }) }
            },
            beforeKey: event => !event.defaultPrevented,
            onSelectionChange() {},
            onLinkActivate: (value, event) => {
              if (event.metaKey && mount.isConnected) openLink(referenceHref(value) || value)
            },
          })
          if (closed) { surface.dispose(); return }
          if (mount.isConnected) surface.focus()
        } catch (error) { status('终端加载失败 · ' + error.message) }
      },
      attach() {
        if (!surface) return
        paint()
        surface.setVisible(true)
        surface.fit()
        surface.focus()
      },
      detach() { surface?.setVisible(false) },
      receive(chunk) {
        if (!surface || closed) return
        if (chunk) surface.write(decoder.decode(decodeAsset(chunk), { stream: true }))
        else {
          tab.ended = true
          surface.write(decoder.decode())
          status('终端已退出')
        }
      },
      paint,
      dispose() {
        if (closed) return
        closed = true
        surface?.dispose()
        if (started && !tab.ended) port.postMessage({ action: 'close', tab: tab.key }).catch(() => {})
        node.remove()
      },
    }
  }
  const appearance = new MutationObserver(() => {
    for (const s of sessions.values()) if (s.node.isConnected) s.paint()
  })
  appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-fish'] })
  return {
    mount(tab, parent) {
      const current = sessions.get(tab.key)
      const session = current || create(tab)
      parent.append(session.node)
      if (current) current.attach()
      else { sessions.set(tab.key, session); session.start() }
      return { dispose: () => session.detach() }
    },
    close(tab) {
      sessions.get(tab.key)?.dispose()
      sessions.delete(tab.key)
    },
    dispose() {
      appearance.disconnect()
      stopLayout()
      for (const session of sessions.values()) session.dispose()
      sessions.clear()
      if (window.workTerminalOutput === output) delete window.workTerminalOutput
    },
  }
}
