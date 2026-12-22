import { mountMcpPanel, petMcpRequest } from '../mcp-panel.js'
import mcpCss from '../mcp-panel.css'
import { mcpRoutes } from '../../modules/mcp-routes.js'
import { mountCuaPanel, petCuaRequest } from '../cua-panel.js'
import cuaCss from '../cua-panel.css'
import { cuaRoutes } from '../../modules/cua-routes.js'
import { ROUTES } from '../../../../core/contracts/spec.js'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Settings as Gear } from 'lucide-react'
import catalog from '../../../../assets/themes/catalog.json'
import { readSnapshot, resolveTheme, variables } from './algorithms/theme.js'
import { Settings } from './settings.jsx'
import panel from './panel.css'
import { createSettingsShell } from '../settings/shell.js'
import layout from '../settings/shell.css'
import controls from './settings.css'

const spec = __APPEARANCE__
const system = matchMedia('(prefers-color-scheme: dark)')
const root = document.documentElement
const request = (action, data = {}) => window.webkit.messageHandlers.fishAppearance.postMessage({ action, ...data })
const sheet = css => {
  const style = new CSSStyleSheet()
  style.replaceSync(css)
  return style
}
let saved, builtin, dialog, editor, pane, lastChrome, timer, error = ''
const image = id => {
  const revision = builtin.find(theme => theme.asset === id)?.revision || ''
  return spec.scheme + '://image/' + id + '?v=' + revision
}
function setTop(px) {
  if (Number.isFinite(px)) root.style.setProperty('--fish-top', px + 'px')
}
function paint(state) {
  const result = resolveTheme(state, builtin, system.matches)
  const { mode, asset } = result
  if (root.dataset.fish !== mode) {
    root.dataset.fish = mode
    document.dispatchEvent(new Event('fish-appearance-change'))
  }
  root.style.colorScheme = mode
  for (const [name, value] of Object.entries(variables(state, result, asset && image(asset)))) {
    const property = '--' + name
    if (root.style.getPropertyValue(property) !== String(value)) root.style.setProperty(property, value)
  }
  const chrome = state.mode + mode
  if (lastChrome !== chrome) {
    lastChrome = chrome
    request('chrome', { dark: mode === 'dark', system: state.mode === 'system' })
      .then(setTop, () => { lastChrome = null }) // retained, inactive WKWebView
  }
}

function receive(snapshot) {
  setTop(snapshot.top)
  if (timer) return
  const next = readSnapshot(snapshot, catalog, spec)
  saved = next.state
  builtin = next.builtin
  lastChrome = null
  paint(saved)
  render()
}

function render() {
  if (!editor) return
  editor.render(React.createElement(Settings, {
    state: saved, builtin, change, error, request, system, spec, image, dialog, pane,
  }))
}
function flush() {
  if (!timer) return
  clearTimeout(timer)
  timer = null
  const state = saved
  request('save', { state }).catch(e => {
    if (state !== saved) return
    error = e.message || String(e)
    render()
  })
}
function change(state, continuous = false) {
  clearTimeout(timer)
  saved = state
  error = ''
  paint(saved)
  render()
  timer = setTimeout(flush, 150)
  if (!continuous) flush()
}

function companion() {
  const sidebar = document.querySelector('.cf-window > .cf-sidebar')
  const toolbar = document.querySelector('.desktop-right')
  if (!sidebar && !toolbar) return
  const entry = document.createElement('button')
  entry.className = 'companion-preferences'
  entry.setAttribute('aria-label', '设置')
  entry.title = /Win/i.test(navigator.platform || navigator.userAgent || '') ? '设置（Ctrl+,）' : '设置（⌘,）'
  createRoot(entry).render(React.createElement(React.Fragment, null, React.createElement(Gear, { size: 17 }), '设置'))
  const narrow = matchMedia('(max-width: 960px)')
  function place() {
    if ((!sidebar || narrow.matches) && toolbar) toolbar.prepend(entry)
    else sidebar.insertBefore(entry, sidebar.querySelector('.cf-sidebar-foot'))
  }
  narrow.addEventListener('change', place)
  place()
  dialog = document.createElement('dialog')
  pane = document.createElement('section')
  pane.dataset.panel = 'appearance'
  dialog.append(pane)
  if (document.querySelector('a[href="' + ROUTES.mcpPage + '"]')) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet(mcpCss)]
    const mcp = document.createElement('section')
    mcp.dataset.panel = 'mcp'
    mcp.dataset.available = 'true'
    dialog.append(mcp)
    mcp.addEventListener('settings-selected', mountMcpPanel(mcp, petMcpRequest(mcpRoutes)))
  }
  if (document.querySelector('a[href="' + ROUTES.cuaPage + '"]')) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet(cuaCss)]
    const cua = document.createElement('section')
    cua.dataset.panel = 'cua'
    cua.dataset.available = 'true'
    dialog.append(cua)
    cua.addEventListener('settings-selected', mountCuaPanel(cua, petCuaRequest(cuaRoutes)))
  }
  document.body.append(dialog)
  createSettingsShell({ dialog, entry })
}

async function start() {
  const snapshot = await request('load')
  dialog = document.getElementById('workSettings')
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet(panel), ...(dialog ? [] : [sheet(layout)])]
  if (!dialog) companion()
  receive(snapshot)
  globalThis.fishApplyAppearance = receive
  globalThis.fishSetInset = setTop
  system.addEventListener('change', () => { paint(saved); render() })
  if (!dialog) return
  pane = dialog.querySelector('[data-panel=appearance]')
  pane.dataset.available = 'true'
  pane.addEventListener('settings-selected', async event => {
    flush()
    if (!editor) {
      const shadow = pane.shadowRoot || pane.attachShadow({ mode: 'open' })
      shadow.adoptedStyleSheets = [sheet(controls)]
      editor = createRoot(shadow)
    }
    render()
    const query = event.detail || ''
    const next = await request('load')
    if (!editor || pane.hidden) return
    receive(next)
    requestAnimationFrame(() => {
      const target = /背景|壁纸|图片|遮罩/.test(query) ? 'background' : /透明|玻璃|模糊|材质/.test(query) ? 'materials' : 'modes'
      if (pane.shadowRoot) pane.scrollTop = pane.shadowRoot.getElementById(target)?.offsetTop || 0
    })
  })
  dialog.addEventListener('close', () => {
    flush()
    if (editor) request('finish').catch(console.error)
    editor?.unmount()
    editor = null
    dialog.classList.remove('peek')
  })
  dialog.dispatchEvent(new Event('settings-update'))
}
document.addEventListener('DOMContentLoaded', () => start().catch(console.error), { once: true })
