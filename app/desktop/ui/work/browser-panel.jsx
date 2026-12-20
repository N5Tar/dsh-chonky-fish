import React, { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, ExternalLink, Globe, RotateCcw, RotateCw, X } from 'lucide-react'
import { browserAddress } from './algorithms/inspector.js'
import { Tool, InspectorTools, message } from './inspector-tools.jsx'
import { trackViewport } from './native-viewport.js'

const get = id => document.getElementById(id)
export function postBrowser(body) {
  const port = body.floating || ['control', 'prepare', 'restore'].includes(body.action) ? 'workAutomation' : 'workBrowser'
  const handler = window.webkit?.messageHandlers?.[port]
  return handler ? handler.postMessage(body) : Promise.reject(new Error('浏览器插件未启用'))
}

export const browserOwner = tab => tab?.human ? 'human' : tab?.agent ? 'agent' : 'unclaimed'

// Both presentations own the same native document. Scope cleanup to the
// originating slot so a late React unmount cannot hide the other surface.
export function trackBrowser(tab, area, changed, floating = false) {
  const slot = Symbol()
  tab.slot = slot
  tab.mounted = false
  tab.mountError = ''
  return trackViewport(area, bounds => {
    // A fill-mode panel describes the slot, not the desktop page the agent
    // previews. Only an explicit viewport follows the tab across surfaces.
    const source = tab.viewport?.width ? tab.viewport : null
    return postBrowser({ action: 'show', tab: tab.key, url: tab.url, owner: browserOwner(tab),
      floating, colorScheme: tab.colorScheme || 'system', ...bounds, source })
  }, () => {
    if (tab.slot === slot) tab.mounted = false
    postBrowser({ action: 'hide', tab: tab.key, floating }).catch(() => {})
  }, error => {
    if (tab.slot !== slot) return
    tab.mounted = !error
    tab.mountError = error
    changed?.(error)
  }, floating ? [get('changes'), get('inspectorBody')] : [])
}

export function toggleControl(tab, update) {
  tab.pinned = true
  tab.human = !tab.human
  tab.generation = (tab.generation || 0) + 1
  update()
}

export function Browser({ tab, update, automation }) {
  const area = useRef(null), field = useRef(null)
  const [edit, setEdit] = useState(null)
  const [error, setError] = useState('')
  const [mountError, setMountError] = useState('')
  const [retry, remount] = useState(0)
  const loaded = !!tab.url
  const command = (action, fields = {}) => {
    setError('')
    postBrowser({ action, tab: tab.key, ...fields }).catch(e => setError(message(e)))
  }
  useLayoutEffect(() => {
    if (!loaded) { field.current.focus(); return }
    return trackBrowser(tab, area.current, setMountError)
  }, [tab.key, loaded, retry, tab.mountRevision, tab.viewport, tab.colorScheme])
  // A takeover or a turn ending must also update a stationary pointer.
  // Keep the actual web view mounted so focus and playback survive.
  useLayoutEffect(() => {
    if (automation && tab.mounted) command('control', { owner: browserOwner(tab) })
  }, [automation, tab.key, tab.agent, tab.human])
  function go() {
    const next = browserAddress(edit ?? tab.url)
    if (!next) { setError('请输入有效的 HTTP 或 HTTPS 地址'); return }
    setEdit(null)
    setError('')
    field.current.blur()
    if (loaded && !tab.mountError) command('navigate', { url: next })
    else {
      tab.url = next
      if (mountError) remount(n => n + 1)
      update()
    }
  }
  const owner = tab.human ? '你正在操作网页' : tab.agent ? tab.agent + ' 正在操作网页' : ''
  const reset = tab.viewport?.width || (tab.colorScheme && tab.colorScheme !== 'system')
  const size = tab.viewport?.width ? tab.viewport.width + ' × ' + tab.viewport.height + ' · ' : ''
  return <>
    <InspectorTools className="web-tools">
      <Tool label="后退" icon={ChevronLeft} disabled={!tab.canGoBack} onClick={() => command('back')} />
      <Tool label="前进" icon={ChevronRight} disabled={!tab.canGoForward} onClick={() => command('forward')} />
      <Tool label={tab.loading ? '停止载入' : '重新载入'} icon={tab.loading ? X : RotateCw}
        disabled={!loaded} onClick={() => command(tab.loading ? 'stop' : 'reload')} />
      <div className="inspector-input web-address" title={[tab.title, tab.url].filter(Boolean).join(' · ')}>
        <input ref={field} type="url" value={edit ?? tab.url} aria-label="网页地址" placeholder="输入网址"
          autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={__WORK_BROWSER_URL__}
          onFocus={e => e.target.select()} onChange={e => setEdit(e.target.value)}
          onKeyDown={e => {
            if (e.isComposing || e.nativeEvent.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); go() }
            if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); setError(''); field.current.blur() }
          }} />
        {edit !== null ? <Tool label="前往" icon={ArrowRight} onClick={go} /> : loaded && <>
          <span className="web-host truncate" aria-hidden="true">{new URL(tab.url).host}</span>
        </>}
      </div>
      {(owner || reset) && <div className="browser-control" data-human={!!tab.human}>
        {reset && <Tool label="恢复窗口大小和系统外观" title={size + '恢复窗口大小和系统外观'} icon={RotateCcw} onClick={() => {
          tab.viewport = undefined
          tab.colorScheme = 'system'
          update()
        }} />}
        {tab.agent && !tab.human && <span className="operator">{tab.agent}</span>}
        {owner && <button type="button" className="takeover" title={owner}
          aria-label={owner + (tab.human ? '，交还控制' : '，接管')}
          onClick={() => toggleControl(tab, update)}>{tab.human ? '交还控制' : '接管'}</button>}
      </div>}
      <Tool label="在默认浏览器中打开" disabled={!loaded} icon={ExternalLink} data-external-href={tab.url} />
    </InspectorTools>
    {(error || mountError || tab.error) && <div className="web-error" role="alert">{error || mountError || tab.error}</div>}
    <div className="web-viewport" ref={area}>
      {!loaded && <div className="web-start"><Globe /><strong>浏览器</strong><span>在地址栏输入网址，或点击对话中的链接</span></div>}
    </div>
  </>
}
