// A slot owns one native view. A page handle identifies one assignment only.
export const pageId = tab => tab?.pageId || tab?.key

export function workSlots() {
  const archive = new Map()
  const stats = { created:0, reused:0, matched:0, restored:0, peak:0 }
  let clock = 0
  function assign(tab, worker, id) {
    tab.worker = worker
    tab.pageId = id || tab.key
    stats.created++
  }
  function retire(tab) {
    tab.lastRead = ++clock
    tab.retired = true
  }
  function acquire(tabs, active, url, restoreId) {
    let oldest
    for (const tab of tabs) {
      if (!tab.worker || !tab.retired || tab === active || tab.pinned || tab.human || tab.loading) continue
      if (tab.url === url && !tab.error && !tab.mountError && !restoreId) {
        stats.matched++
        tab.retired = false
        return tab
      }
      if (!oldest || tab.lastRead < oldest.lastRead) oldest = tab
    }
    if (!oldest) return
    archive.set(pageId(oldest), {url:oldest.url, title:oldest.title})
    oldest.pageId = restoreId || crypto.randomUUID()
    oldest.retired = false
    stats.reused++
    return oldest
  }
  return { assign, retire, acquire, stats, archive }
}
