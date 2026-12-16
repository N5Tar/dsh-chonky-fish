export function validPrices(prices, maxNameChars) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) return false
  const fields = ['inputCostPerMillionTokens','outputCostPerMillionTokens','cacheReadCostPerMillionTokens','cacheWriteCostPerMillionTokens']
  return Object.entries(prices).every(([key,v]) => key.length <= maxNameChars && v &&
    fields.every(k => Number.isFinite(v[k]) && v[k] >= 0 && v[k] <= 1e9))
}
