// Injected into the two trusted desktop pages before the shared appearance client.
;(() => {
  const channel = window.chrome.webview
  const pending = new Map()
  channel.addEventListener('message', ({ data }) => {
    if (data.type !== 'appearance') return
    if (data.snapshot) return window.fishApplyAppearance?.(data.snapshot)
    const entry = pending.get(data.skinId)
    if (!entry) return
    pending.delete(data.skinId)
    if (data.error) entry.reject(new Error(data.error))
    else entry.resolve(data.value)
  })
  const webkit = window.webkit ??= { messageHandlers: {} }
  webkit.messageHandlers.fishAppearance = {
    postMessage(input) {
      const skinId = crypto.randomUUID()
      return new Promise((resolve, reject) => {
        pending.set(skinId, { resolve, reject })
        try { channel.postMessage({ type: 'appearance', skinId, input }) }
        catch (e) { pending.delete(skinId); reject(e) }
      })
    },
  }
})();
