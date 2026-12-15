import { parentPort, workerData } from 'node:worker_threads'
import { usageCache } from './cache.js'
import { scan, resetHistory } from './reader.js'
import { summarize, usageStart } from './algorithms/history.js'
import { parseRateTable } from './algorithms/pricing.js'
import fallback from './rates.json' with { type: 'json' }
import { DESKTOP } from '../../../../core/contracts/spec.js'

const config = DESKTOP.work.usage
const persistent = workerData && usageCache(workerData)
let rates = parseRateTable(fallback), updated = 0
async function refreshRates() {
  // Public LiteLLM list only. No account data, model names or session metadata leave the device.
  const response = await fetch(config.priceSource, { redirect: 'error', signal: AbortSignal.timeout(config.timeoutMs) })
  if (!response.ok) return
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > config.maxPriceBytes) return
    chunks.push(chunk)
  }
  const next = parseRateTable(JSON.parse(Buffer.concat(chunks)))
  if (next.size > rates.size) rates = next
}

let queue = Promise.resolve()
parentPort.on('message', ({ token, entries, options, clear }) => {
  queue = queue.then(async () => {
    if (clear) { resetHistory(); persistent?.clear(); return }
    if (options.saved) {
      const data = persistent?.summary(options.days, options.scope)
      parentPort.postMessage({ token, data: data && data.since === usageStart(options.now, options.days)
        ? { ...data, refreshing:true } : { miss:true } })
      return
    }
    if (entries.length && Date.now() - updated > config.ratesRefreshMs) {
      updated = Date.now()
      refreshRates().catch(() => {})
    }
    const { sources, warnings } = await scan(entries, usageStart(options.now, options.days), persistent)
    const data = { ...summarize([...sources, ...options.remote], options, rates), warnings }
    if (!options.partial && !warnings.length) persistent?.remember(options.days, options.scope, data)
    parentPort.postMessage({ token, data })
  }).catch(() => parentPort.postMessage({ token, failed: true }))
})
