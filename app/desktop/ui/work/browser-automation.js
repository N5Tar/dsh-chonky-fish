import { browserOwner, postBrowser, toggleControl, trackBrowser } from './browser-panel.jsx'
import { isWebTab } from './algorithms/inspector-tabs.js'
import { message } from './inspector-tools.jsx'
import { pageId, workSlots } from './algorithms/browser-slots.js'

// The selected thread owns the surfaces. Each live turn owns its own target.
export function startBrowserAutomation({ current, session, show, select, add, remove }) {
  // A workbench content-process reload loses the UI projection, but the
  // native website is still alive. Rebind only to the same running turn.
  const restored = postBrowser({ action: 'restore' }).then(tabs => {
    for (const { threadId, turnId, ...saved } of tabs) {
      const owner = session(threadId)
      if (!owner?.turn || owner.turn !== turnId) {
        postBrowser({ action: 'close', tab: saved.key }).catch(() => {})
        continue
      }
      const tab = add({ ...saved, prepared: true, agent: owner.provider }, false, owner)
      targets(owner).add(tab)
      owner.target = owner.lastWeb = tab
      if (!owner.visible) owner.active = tab
      if (owner === current()) show()
    }
  })
  const automationPort = window.webkit?.messageHandlers?.workAutomation
  const multiple = Boolean(automationPort?.multiple ?? window.workBrowserMultiple)
  const isFront = key => automationPort?.isFront ? automationPort.isFront(key) : [...players.keys()].at(-1)?.key === key
  const targets = owner => owner.targets ??= new Set()
  function releaseTarget(owner) {
    owner.target = null
    owner.workSlots = null
    for (const tab of targets(owner)) {
      tab.worker = false
      tab.pageId = undefined
      tab.agent = null
      tab.prepared = false
      postBrowser({ action: 'control', tab: tab.key, owner: browserOwner(tab), release: true }).catch(() => {})
    }
    targets(owner).clear()
  }
  const players = new Map()
  // Display selection and automation ownership are independent. A later page
  // update never raises a covered preview or retires its control channel.
  function syncPlayer(active) {
    const owner = current()
    const visible = new Set(owner ? [...targets(owner)].filter(t => t.url && t !== active && !t.dismissed && !t.sleeping) : [])
    for (const [tab, player] of players) {
      if (!visible.has(tab) || player.viewport !== tab.viewport ||
          player.scheme !== tab.colorScheme || player.revision !== tab.mountRevision) {
        player.stop()
        players.delete(tab)
      }
    }
    for (const tab of visible) {
      const owner = browserOwner(tab)
      const player = players.get(tab)
      if (!player) {
        players.set(tab, { owner, revision: tab.mountRevision, viewport: tab.viewport, scheme: tab.colorScheme,
          stop: trackBrowser(tab, document.getElementById('feed'), null, true) })
      } else if (player.owner !== owner) {
        player.owner = owner
        postBrowser({ action: 'control', tab: tab.key, owner }).catch(() => {})
      }
    }
  }
  const actionForPlayer = (key, action) => {
    const tab = [...players.keys()].find(t => t.key === key)
    if (!tab || !current()?.targets?.has(tab)) return
    if (action === 'dock') select(tab)
    if (action === 'control') toggleControl(tab, show)
    if (action === 'dismiss') { tab.dismissed = true; show() }
  }
  // Resolve only this turn's tab. The agent cannot address a workbench view,
  // select a different conversation, or reclaim a tab the user took over.
  const targetForCommand = async ({ threadId, turnId, command: c }, foreground = true) => {
    await restored
    const owner = session(threadId)
    if (!owner?.turn || owner.turn !== turnId) return { error: 'This work turn has ended.' }
    const tabs = owner.tabs.filter(isWebTab)
    const op = c.operation
    const controlled = targets(owner)
    if (!c.tabId && controlled.size>1 && op!=='status' && !(op==='open' && c.reuseExistingTab===false))
      return { error: 'Multiple active tabs. Specify tabId.' }
    const pool = multiple && (owner.workSlots ??= workSlots())
    let tab = c.tabId ? tabs.find(t => pageId(t) === c.tabId) : owner.target || owner.lastWeb
    const saved = !tab && c.tabId && pool?.archive?.get(c.tabId)
    if (c.tabId && !tab && !saved) return { error: 'Browser tab closed. Check status.' }
    if (saved) {
      if (op === 'close') {
        pool.archive.delete(c.tabId)
        return {closed:true,tabId:c.tabId}
      }
      if (op === 'status') return {...saved,tabId:c.tabId,archived:true}
      if (op !== 'snapshot') return {error:'Page archived. Take a fresh snapshot before acting.'}
    }
    const identity = () => ({tabId:pageId(tab) || null,...(tab?.pageId && tab.pageId !== tab.key && {slot:tab.key})})
    function status() {
      const displayed = foreground && owner === current() && !document.hidden
      return { available: true, ...identity(), title: tab?.title || '', url: tab?.url || '',
        viewportSetting: tab?.viewport || { mode: 'fill' }, colorScheme: tab?.colorScheme || 'system',
        loading: !!tab?.loading, loadError: tab?.error || (displayed && tab?.mountError) || null,
        control: { owner: browserOwner(tab), generation: tab?.generation || 0 },
        tabs: owner.tabs.filter(isWebTab).map(t => ({
          tabId: pageId(t), url: t.url, title: t.title || '', sleeping: !!t.sleeping,
          visible: displayed && !!t.mounted && ((owner.visible && t === owner.active) ||
            (players.has(t) && (!multiple || isFront(t.key)))),
          floating: displayed && !!t.mounted && players.has(t),
        })) }
    }
    if (op === 'status' && c.retire && tab && controlled.has(tab) && !tab.human) {
      if (pool) pool.retire(tab)
      else tab.retired = true
      if (current()===owner) show()
      await postBrowser({action:'control',tab:tab.key,owner:browserOwner(tab),idle:true})
      return {...identity(),...(pool && {tabPool:{...pool.stats,live:tabs.length}})}
    }
    if (op === 'status' && !c.poll) return status()
    if (op === 'open' && !c.tabId && (c.reuseExistingTab === false ||
        pool && !owner.target && c.reuseExistingTab !== true)) tab = null
    const worker = pool && (saved || op === 'open' && !c.tabId && c.parallelTask && c.url && !c.keepTab)
    const borrowed = worker && pool.acquire(controlled,owner.visible && owner.active,saved?.url || c.url,c.tabId)
    if (borrowed) tab = borrowed
    if (tab?.human && !['snapshot','status','wait_for'].includes(op)) return { error: 'User has control. Wait until they return it.' }
    const created = (op === 'open' || saved) && !tab
    if (created) {
      if (!multiple && tabs.length >= __WORK_BROWSER_TABS__) return { error: 'Close a browser tab first.' }
      tab = add({ url: '' }, false, owner)
      if (pool) {
        pool.assign(tab,!!worker && (controlled.size>0 || !!saved),c.tabId)
        pool.stats.peak = Math.max(pool.stats.peak,tabs.length+1)
      }
    }
    if (!tab) return { error: 'Open a browser tab first.' }
    if (op === 'close') { remove(tab, owner); return { closed: true, tabId: pageId(tab) } }
    if (saved) {
      pool.stats.restored++
      pool.archive.delete(c.tabId)
    }
    if (c.keepTab || ['handoff','evaluate','resize','set_appearance'].includes(op) ||
        op === 'act' && !c.localSearch && !['hover','scroll'].includes(c.action)) tab.pinned = true
    if (tab.retired || borrowed) {
      tab.retired = false
      await postBrowser({action:'control',tab:tab.key,owner:browserOwner(tab),idle:false})
      if (borrowed && (tab.human || tab.pinned) || session(threadId)!==owner || owner.turn!==turnId || !controlled.has(tab))
        return { error:'Work tab changed.' }
    }
    if ((op === 'open' || saved) && !c.poll) {
      tab.dismissed = false
      // Retry only on a fresh request. Polls must observe the failed attempt
      // instead of spinning or dispatching the same navigation repeatedly.
      if (tab.mountError) {
        tab.mountError = ''
        tab.mountRevision = (tab.mountRevision || 0) + 1
      }
    } else if (!controlled.has(tab) && owner.lastWeb !== tab) {
      return { error: 'Selected tab changed. Check status or reopen the tab.' }
    }
    // The local runner can request a persistent sidebar for its first open.
    // Snapshot reads, polling and later actions must never reclaim focus.
    const dock = op === 'open' && c.dock === true && !c.parallelTask && !c.poll && !owner.target && owner.dockedTurn !== turnId
    if (dock) owner.dockedTurn = turnId
    const reveal = dock && foreground && owner === current() && !document.hidden
    if (!controlled.has(tab)) {
      if (!multiple) releaseTarget(owner)
      controlled.add(tab)
      owner.target = tab
      owner.lastWeb = tab
      if (!owner.visible && (!owner.active || controlled.size===1)) owner.active = tab
    }
    if (op === 'handoff') { tab.human = true; tab.generation = (tab.generation || 0) + 1 }
    if (!tab.agent) tab.agent = c.dock ? 'JEV' : owner.provider
    const active = owner.active, visible = owner.visible
    if (op === 'resize') tab.viewport = c.viewport
    if (op === 'set_appearance') tab.colorScheme = c.colorScheme
    const destination = saved?.url || c.url || (op === 'open' && tab.error && tab.url)
    const navigate = (saved || ['open','navigate'].includes(op)) && destination && (destination !== tab.url || tab.error)
    // Prepare the document independently of React layout. Showing it later
    // attaches the same WKWebView, without replaying a navigation or action.
    if (navigate || (tab.url && (!tab.prepared || op === 'resize' || op === 'set_appearance'))) {
      const previous = { url: tab.url, loading: tab.loading, error: tab.error }
      const generation = tab.generation
      if (navigate) Object.assign(tab, { url: destination, loading: true, error: '', mountError: '' })
      try {
        await postBrowser({ action: 'prepare', tab: tab.key, url: tab.url, navigate: !!navigate,
          source: tab.viewport?.width ? tab.viewport : null, colorScheme: tab.colorScheme || 'system',
          target: { threadId, turnId, ...(tab.agent === 'JEV' ? {localPointer:true} : {}), generation: generation || 0, viewport: tab.viewport || null,
            colorScheme: tab.colorScheme || 'system' }, owner: browserOwner(tab) })
      } catch (e) {
        if (saved) pool.archive.set(c.tabId,saved)
        if (navigate && tab.url === destination && tab.loading) Object.assign(tab, previous)
        if (created && owner.tabs.includes(tab) && !tab.human) remove(tab,owner)
        return { error: message(e) }
      }
      if (session(threadId) !== owner || owner.turn !== turnId || !controlled.has(tab) || tab.generation !== generation)
        return { error: 'Work tab changed.' }
      tab.prepared = true
      tab.sleeping = false
    }
    if (current() === owner) {
      // Preparation is asynchronous. A new selection, takeover or dismissal wins.
      if (reveal && !document.hidden && !tab.human && !tab.dismissed &&
          owner.active === active && owner.visible === visible) select(tab)
      else show()
    }
    if (tab.error) return { error: tab.error }
    if (op === 'handoff' || !tab.url && op === 'open') return status()
    if (!tab.url) return { error: 'Navigate to a URL first.' }
    if (op === 'resize' || op === 'set_appearance' || (tab.loading && c.readiness !== 'none')) return { ...identity(), pending: true }
    return status()
  }
  window.workMiniPlayerAction = actionForPlayer
  window.workBrowserTarget = targetForCommand
  return {
    sync: syncPlayer,
    releaseTarget,
    isFloating: tab => players.has(tab),
    dispose() {
      for (const player of players.values()) player.stop()
      players.clear()
      if (window.workMiniPlayerAction === actionForPlayer) delete window.workMiniPlayerAction
      if (window.workBrowserTarget === targetForCommand) delete window.workBrowserTarget
    },
  }
}
