// The menu has one row per model. agy still requires the exact invocation ID
// returned by the CLI, even when only the thought level changes.
const agyOrder = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const effortLabel = id => id === 'xhigh' ? 'Extra High' : id.charAt(0).toUpperCase() + id.slice(1)

export function modelOptions(models = []) {
  const choices = new Map()
  for (const item of models) {
    if (!item.familyId) {
      choices.set(item.id, item)
      continue
    }
    let family = choices.get(item.familyId)
    if (!family) {
      family = { id: item.familyId, name: item.familyName, variants: new Map(), initial: item.id }
      choices.set(item.familyId, family)
    }
    if (item.favorite) family.favorite = true
    family.variants.set(item.effort, item.id)
  }
  for (const choice of choices.values()) {
    if (choice.variants) choice.efforts = [...choice.variants.keys()].sort((a, b) => agyOrder.indexOf(a) - agyOrder.indexOf(b))
  }
  return [...choices.values()]
}

export function selectedOption(state, thread) {
  const { provider, model, effort } = thread
  const models = state.providers?.[provider]?.models
  const item = models?.find(m => m.id === model)
  const choice = item?.familyId ? modelOptions(models).find(c => c.id === item.familyId) : item
  return { choice, level: item?.effort || effort || '', name: choice?.name || model || '跟随 CLI 设置' }
}
