import { browserOwner, postBrowser, toggleControl, trackBrowser } from './browser-panel.jsx'
import { message } from './inspector-tools.jsx'

// One controller per active automation plugin. It only sees the current
// thread and the tab operations contributed by the inspector.
export function startBrowserAutomation({ current, show, select, add, remove }) {
  let player
  // The thread's automation target is independent of the user's selected
  // panel tab. Dock only on identity, never on URL, title or panel visibility.
  function syncPlayer(active) {
    const target = current()?.target
    const tab = target?.url && target !== active && !target.dismissed ? target : null
    if (player && (player.tab !== tab || player.viewport !== tab.viewport ||
        player.scheme !== tab.colorScheme || player.revision !== tab.mountRevision)) {
      player.stop()
      player = null
    }
    if (!tab) return
    const owner = browserOwner(tab)
    if (!player) {
      player = { tab, owner, revision: tab.mountRevision, viewport: tab.viewport, scheme: tab.colorScheme,
        stop: trackBrowser(tab, document.getElementById('feed'), null, true) }
    } else if (player.owner !== owner) {
      player.owner = owner
      postBrowser({ action: 'control', tab: tab.key, owner }).catch(() => {})
    }
  }
  const actionForPlayer = (key, action) => {
    const tab = player?.tab
    if (!tab || tab.key !== key || current()?.target !== tab) return
    if (action === 'dock') select(tab)
    if (action === 'control') toggleControl(tab, show)
    if (action === 'dismiss') { tab.dismissed = true; show() }
  }
  // Resolve only this turn's tab. The agent cannot address a workbench view,
  // select a different conversation, or reclaim a tab the user took over.
  const targetForCommand = async ({ threadId, turnId, command: c }) => {
    const owner = current()
    if (!owner?.turn || owner.key !== threadId || owner.turn !== turnId) return { error: 'This work turn is not visible or has ended.' }
    const tabs = owner.tabs.filter(t => !t.tree && !t.path)
    const op = c.operation
    let tab = c.tabId ? tabs.find(t => t.key === c.tabId) : owner.target || owner.lastWeb
    if (c.tabId && !tab) return { error: 'Browser tab closed. Check status.' }
    function status() {
      return { available: true, tabId: tab?.key || null, title: tab?.title || '', url: tab?.url || '',
        viewportSetting: tab?.viewport || { mode: 'fill' }, colorScheme: tab?.colorScheme || 'system',
        loading: !!tab?.loading, loadError: tab?.error || tab?.mountError || null,
        control: { owner: browserOwner(tab), generation: tab?.generation || 0 },
        tabs: owner.tabs.filter(t => !t.tree && !t.path).map(t => ({
          tabId: t.key, url: t.url, title: t.title || '',
          visible: !!t.mounted && ((owner.visible && t === owner.active) || player?.tab === t),
          floating: !!t.mounted && player?.tab === t,
        })) }
    }
    if (op === 'status' && !c.poll) return status()
    if (op === 'open' && !c.tabId && c.reuseExistingTab === false) tab = null
    if (tab?.human && !['snapshot','status','wait_for'].includes(op)) return { error: 'User has control. Wait until they return it.' }
    if (op === 'open' && !tab) {
      if (tabs.length >= __WORK_BROWSER_TABS__) return { error: 'Close a browser tab first.' }
      tab = add({ url: '' }, false)
    }
    if (!tab) return { error: 'Open a browser tab first.' }
    if (op === 'close') { remove(tab); return { closed: true, tabId: tab.key } }
    if (op === 'open' && !c.poll) {
      tab.dismissed = false
      // Retry only on a fresh request. Polls must observe the failed attempt
      // instead of spinning or dispatching the same navigation repeatedly.
      if (tab.mountError) {
        tab.mountError = ''
        tab.mountRevision = (tab.mountRevision || 0) + 1
      }
    } else if ((owner.target !== tab && (!owner.visible || owner.active !== tab)) || tab.dismissed) {
      return { error: 'Selected tab changed. Check status or reopen the tab.' }
    }
    if (owner.target !== tab) {
      if (owner.target) owner.target.agent = null
      owner.target = tab
      owner.lastWeb = tab
      if (!owner.visible) owner.active = tab
    }
    if (op === 'handoff') { tab.human = true; tab.generation = (tab.generation || 0) + 1 }
    if (!tab.agent) tab.agent = owner.provider
    if (op === 'resize' || op === 'set_appearance') {
      if (op === 'resize') tab.viewport = c.viewport
      else tab.colorScheme = c.colorScheme
      show()
      return { pending: true, tabId: tab.key }
    }
    // A failed navigation has a mounted view but no usable document. An
    // explicit open can retry its last URL. A readiness poll never reloads it.
    const destination = c.url || (op === 'open' && tab.error && tab.url)
    if (['open','navigate'].includes(op) && destination && (destination !== tab.url || tab.error)) {
      if (tab.mountError) return { error: tab.mountError }
      if (tab.url && !tab.mounted) {
        show()
        return { tabId: tab.key, pending: true, resumeOpen: true }
      }
      const previous = { url: tab.url, loading: tab.loading, error: tab.error }
      // WebKit can publish a redirect or completion before the bridge replies.
      Object.assign(tab, { url: destination, loading: true, error: '', mountError: '' })
      if (previous.url) {
        try { await postBrowser({ action: 'navigate', tab: tab.key, url: destination }) }
        catch (e) {
          if (tab.url === destination && tab.loading) Object.assign(tab, previous)
          return { error: message(e) }
        }
      }
    }
    if (current() !== owner || owner.turn !== turnId || owner.target !== tab) return { error: 'Work tab changed.' }
    show()
    if (tab.mountError || tab.error) return { error: tab.mountError || tab.error }
    if (op === 'handoff' || !tab.url && op === 'open') return status()
    if (!tab.url) return { error: 'Navigate to a URL first.' }
    if ((!tab.mounted || tab.loading) && c.readiness !== 'none') return { tabId: tab.key, pending: true }
    return status()
  }
  window.workMiniPlayerAction = actionForPlayer
  window.workBrowserTarget = targetForCommand
  return {
    sync: syncPlayer,
    isFloating: tab => player?.tab === tab,
    dispose() {
      player?.stop()
      player = null
      if (window.workMiniPlayerAction === actionForPlayer) delete window.workMiniPlayerAction
      if (window.workBrowserTarget === targetForCommand) delete window.workBrowserTarget
    },
  }
}
