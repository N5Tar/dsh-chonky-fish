// Injected into the two trusted desktop pages before the shared welcome client.
;(() => {
  const channel = window.chrome.webview
  const pending = new Map()
  channel.addEventListener('message', ({ data }) => {
    if (!data || data.type !== 'welcome') return
    const entry = pending.get(data.welcomeId)
    if (!entry) return
    pending.delete(data.welcomeId)
    if (data.error) entry.reject(new Error(data.error))
    else entry.resolve(data.value)
  })
  const webkit = window.webkit ??= { messageHandlers: {} }
  webkit.messageHandlers.fishWelcome = {
    postMessage(input) {
      const welcomeId = crypto.randomUUID()
      return new Promise((resolve, reject) => {
        pending.set(welcomeId, { resolve, reject })
        try { channel.postMessage({ type: 'welcome', welcomeId, input }) }
        catch (e) { pending.delete(welcomeId); reject(e) }
      })
    },
  }
})();
