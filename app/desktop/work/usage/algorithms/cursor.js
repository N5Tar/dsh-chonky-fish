// Adapted from T3 Code provider-cursor/accountUsage.ts. A billed event has
// no unique id. Drop identical page boundaries only when the total proves
// an overlap; repeated identical charges within a page are legitimate.
export function cursorEvents(pages, count, scope, since, until) {
  const length = pages.reduce((n,page) => n + page.length, 0)
  let excess = length - (count ?? length), previous = []
  if (excess < 0) throw new Error()
  const rows = []
  for (const page of pages) {
    let skip = Math.min(excess, previous.length, page.length)
    while (skip && !page.slice(0,skip).every((e,i) =>
      JSON.stringify(e) === JSON.stringify(previous[previous.length - skip + i]))) skip--
    excess -= skip
    previous = page
    for (const event of page.slice(skip)) {
      const timestampMs = Number(event.timestamp), usage = event.tokenUsage, model = event.model
      if (!usage || timestampMs < since || timestampMs > until) continue
      if (!Number.isFinite(timestampMs) || typeof model !== 'string' || !model) throw new Error()
      const totals = { uncachedInputTokens:usage.inputTokens ?? 0, cachedInputTokens:usage.cacheReadTokens ?? 0,
        cacheCreationTokens:usage.cacheWriteTokens ?? 0, outputTokens:usage.outputTokens ?? 0, reasoningTokens:0 }
      if (!Object.values(totals).every(n=>Number.isSafeInteger(n) && n >= 0)) throw new Error()
      const name = model.replace(/^cursor-/, '').replace(/(?:-thinking)?(?:-(?:none|minimal|low|medium|high|xhigh|max))?(?:-fast)?$/, '')
      const rateModel = name.startsWith('grok-') ? 'xai/' + name : name
      rows.push({ model, rateModel, timestampMs, totals, sessionId:event.conversationId || '', speed:'standard',
        reportedCostUsd:Number.isFinite(usage.totalCents) ? usage.totalCents / 100 : null,
        dedupeKey:scope + ':' + timestampMs + ':' + rows.length })
    }
  }
  if (excess) throw new Error()
  return rows
}
