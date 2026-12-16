const clean = s => typeof s === 'string' && s.length < 130 ? s.trim() : ''
const timestamp = v => typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v) || undefined
const period = { weekly: '每周', monthly: '每月', daily: '每天', hourly: '每小时', five_hour: '5 小时' }
function window(label, used, reset, minutes) {
  if (!Number.isFinite(used)) return []
  return [{ label, remaining: Math.max(0, Math.min(100, 100 - used)), resetsAt: timestamp(reset),
    minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : undefined }]
}

export function agyLimits(result) {
  return (result.command?.data?.groups ?? []).flatMap(group => (group.buckets ?? []).flatMap(b => {
    if (!Number.isFinite(b.remaining_fraction)) return []
    const name = period[b.window] || clean(b.name) || clean(b.window)
    return window([clean(group.name), name].filter(Boolean).join(' · '), (1 - b.remaining_fraction) * 100,
      b.reset_time, { weekly: 10080, daily: 1440, five_hour: 300 }[b.window])
  }))
}

export function codexLimits(result) {
  const byId = Object.values(result.rateLimitsByLimitId || {})
  return (byId.length ? byId : [result.rateLimits]).flatMap(limit => [limit?.primary,limit?.secondary].flatMap((part,i) => {
    if (!part) return []
    const n = part.windowDurationMins
    const name = n === 10080 ? '每周' : n === 1440 ? '每天' : n && n % 60 === 0 ? n / 60 + ' 小时'
      : n ? n + ' 分钟' : i ? '次要限制' : '主要限制'
    return window([clean(limit.limitName),name].filter(Boolean).join(' · '), part.usedPercent, part.resetsAt, n)
  }))
}

export function cursorLimits({ billingCycleStart, billingCycleEnd, planUsage }) {
  const end = Number(billingCycleEnd), start = Number(billingCycleStart)
  const minutes = start > 0 && end > start ? Math.round((end - start) / 60000) : undefined
  const labels = { totalPercentUsed: '总体', autoPercentUsed: 'Cursor 模型', apiPercentUsed: '其他模型' }
  const entries = Object.entries(labels).filter(([id]) => Number.isFinite(planUsage?.[id]))
  if (entries.length === 2 && entries[1][0] === 'autoPercentUsed' &&
      planUsage.totalPercentUsed === planUsage.autoPercentUsed) entries.pop()
  return entries.flatMap(([id,label]) => window(entries.length === 1 && id === 'totalPercentUsed' ? '' : label,
    planUsage[id], end > 0 ? end : undefined, minutes))
}

export function grokLimits(result) {
  const config = result?.config ?? result
  const p = config?.currentPeriod
  const type = clean(p?.type).replace(/^USAGE_PERIOD_TYPE_/, '').toLowerCase()
  const minutes = (timestamp(p?.end) - timestamp(p?.start)) / 60000
  const missingZero = ['weekly','monthly'].includes(type) && minutes > 0
  return window(period[type] || 'Grok 额度', config?.creditUsagePercent ?? (missingZero ? 0 : undefined), p?.end, minutes)
}

export function prepaid(result) {
  const amount = x => typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x) && Number.isFinite(+x)
  const balances = result.balance_infos.filter(v => ['CNY','USD'].includes(v.currency) &&
    [v.total_balance,v.granted_balance,v.topped_up_balance].every(amount)).map(v =>
    ({ currency: v.currency, remaining: v.total_balance, gift: v.granted_balance, paid: v.topped_up_balance }))
  if (!balances.length) throw new Error()
  return { available: result.is_available === true, balances }
}

export function usedPercent(windows) { return windows?.map(item => 100 - item.remaining) }
