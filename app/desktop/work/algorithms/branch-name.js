// T3 Code's static branch naming mode. NFKD alone misses some Latin letters.
const folds = {
  ŀ: 'l', ŉ: 'n', đ: 'd', ð: 'd', ß: 'ss', ł: 'l', ø: 'o', æ: 'ae', œ: 'oe',
  þ: 'th', ħ: 'h', ı: 'i', ĸ: 'q', ŋ: 'n', ŧ: 't',
}
const letters = new RegExp('[' + Object.keys(folds).join('') + ']', 'gui')

export function formatBranchName(raw, limit) {
  const fragment = raw.replace(letters, ch => folds[ch.toLowerCase()])
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .trim().toLowerCase().replace(/['"`]/g, '').replace(/^[./\s_-]+|[./\s_-]+$/g, '')
    .replace(/[^a-z0-9/_-]+/g, '-').replace(/\/+/g, '/').replace(/-+/g, '-')
    .replace(/^[./_-]+|[./_-]+$/g, '').slice(0, limit).replace(/[./_-]+$/g, '')
  return 't3/' + (fragment || 'update')
}

export function branchMessage(text, limit) {
  if (text.length <= limit) return text
  return text.slice(0, limit).replace(/[\ud800-\udbff]$/, '') + '\n\n[truncated]'
}

// T3 falls back within the signed-in account's model list. Never perform a
// fresh model discovery just to name a worktree.
export function branchModel(models) {
  const preferred = 'gpt-6-luna'
  return models.find(m => m.id === preferred)?.id ??
    models.find(m => m.id === 'openai.' + preferred)?.id ??
    models.find(m => m.isDefault)?.id ?? models[0]?.id ?? preferred
}
