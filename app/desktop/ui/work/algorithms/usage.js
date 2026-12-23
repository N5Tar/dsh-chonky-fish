const fields = ['input','cached','writes','output','reasoning','total','cost','savings','requests','unpriced',
  'inputCost','readCost','writeCost','outputCost','premium','reported']
export function sum(rows) {
  const sessions = new Set(), result = {}
  for (const key of fields) result[key] = 0
  for (const row of rows) {
    for (const key of fields) result[key] += row[key] || 0
    for (const id of row.sessions) sessions.add(id)
  }
  return { ...result, sessions: sessions.size }
}
export const percent = (part, total) => total > 0 ? Math.min(100, part / total * 100) : 0
export function grouped(rows, by, metric) {
  const map = new Map()
  for (const r of rows) {
    const key = by === 'model' ? JSON.stringify([r.id,r.model]) : r.time
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(r)
  }
  const data = Array.from(map, ([key, values]) => ({ key, id: values[0].id, model: values[0].model, ...sum(values) }))
  return data.sort((a,b) => by === 'model' ? b[metric] - a[metric] || b.total - a.total : b.key - a.key)
}

// Piecewise monotone cubic interpolation keeps gaps on the zero line.
function line(values, max) {
  const y = values.map(n => 100 - n / max * 100)
  const dx = 100 / (values.length - 1)
  const tangent = y.map((v,i) => {
    if (!i) return y[1] - v
    if (i === y.length - 1) return v - y[i-1]
    const a = v - y[i-1], b = y[i+1] - v
    return a * b <= 0 ? 0 : 2 * a * b / (a+b)
  })
  return y.slice(1).reduce((d,v,i) => d + ' C' + [(i+1/3)*dx,y[i]+tangent[i]/3,(i+2/3)*dx,v-tangent[i+1]/3,(i+1)*dx,v].join(' '), 'M0 ' + y[0])
}

export function chartData(rows, providers, start, days, metric) {
  const times = [], date = new Date(start)
  for (let i=0; i<(days === 1 ? 24 : days); i++) {
    times.push(+date)
    if (days === 1) date.setTime(+date + 3600000)
    else date.setDate(date.getDate() + 1)
  }
  const series = providers.map(p => {
    const values = new Map()
    for (const r of rows) if (r.id === p.id) values.set(r.time,(values.get(r.time) || 0) + r[metric])
    return { ...p, values: times.map(t => values.get(t) || 0) }
  })
  const peak = Math.max(0, ...series.flatMap(p=>p.values)) || 1
  const base = Math.pow(10, Math.floor(Math.log10(peak/3)))
  const step = [1,2,2.5,5,10].find(n => 3*n*base >= peak) * base
  return { times, labels: [3*step,2*step,step,0], series: series.map(p => ({ ...p, path: line(p.values,step*3) })) }
}
// T3 usageLimits.ts measures consumption against elapsed time, with a
// five percentage point band for spending at the expected pace.
export function quotaBar(slot, now) {
  const remaining = Math.round(Math.min(100, Math.max(0, slot.remaining)))
  const timeLeft = slot.resetsAt && slot.minutes > 0 && slot.resetsAt > now ?
    Math.min(100, (slot.resetsAt - now) / (slot.minutes * 600)) : null
  const gap = timeLeft - slot.remaining
  return { remaining, tick: timeLeft == null ? null : Math.round(timeLeft),
    pace: timeLeft == null ? null : gap > 5 ? 'ahead' : gap < -5 ? 'under' : 'on' }
}
export function resetText(ms, now) {
  if (!ms) return ''
  const min = Math.ceil((ms - now)/60000)
  return min <= 0 ? '等待额度更新' : (min >= 1440 ? Math.floor(min/1440) + ' 天 ' : '') +
    (min >= 60 ? Math.floor(min/60)%24 + ' 小时' : min + ' 分钟')
}

export function visibleQuotaProviders(providers, hidden = []) {
  const hiddenSet = new Set(hidden)
  return (providers || []).filter(p => p && p.access && p.plugin && !hiddenSet.has(p.id))
}

export function quotaStripItem(provider) {
  const notice = typeof provider?.notice === 'string' ? provider.notice : ''
  const windows = (provider?.windows || [])
    .filter(w => w && Number.isFinite(w.remaining))
    .map(w => {
      const remaining = Math.round(Math.min(100, Math.max(0, w.remaining)))
      return { label: w.label || '', used: 100 - remaining, remaining, resetsAt: w.resetsAt }
    })
  if (windows.length) {
    const used = Math.max(...windows.map(w => w.used))
    return { kind: 'percent', used, tone: used >= 95 ? 'danger' : 'normal', windows, notice }
  }
  const balances = (provider?.balances || []).filter(b => b && b.remaining != null)
  if (balances.length) {
    const primary = balances.find(b => b.currency === 'CNY') || balances[0]
    const symbol = primary.currency === 'CNY' ? '¥' : '$'
    return {
      kind: 'balance',
      text: symbol + primary.remaining,
      unavailable: provider?.available === false,
      balances,
      notice,
    }
  }
  if (provider?.pending) return { kind: 'pending', notice: '' }
  return { kind: 'warning', notice }
}
