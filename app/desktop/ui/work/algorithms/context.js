export function contextMeter(usage) {
  if (!Number.isSafeInteger(usage?.used) || usage.used < 0) return null
  const { used, size } = usage
  const label = used.toLocaleString() + (size > 0 ? ' / ' + size.toLocaleString() : '') + ' tokens'
  if (!(size > 0)) return { label, title: '已使用 ' + label + '，执行器未报告窗口大小。' }
  const percent = Math.min(100, Math.round(100 * used / size))
  const tone = used >= size * .9 ? 'high' : used >= size * .8 ? 'warning' : 'normal'
  return { label, percent, tone, title: '上下文已用 ' + percent + '% · ' + label + '。自动压缩时机由执行器决定。' }
}
