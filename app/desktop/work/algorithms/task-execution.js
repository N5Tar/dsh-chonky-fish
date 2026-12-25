import { driverOf } from './provider-settings.js'
import { isEffort, isModelId } from '../models.js'

export function availableTaskModel(info, model) {
  if (!model || !isModelId(model)) return ''
  const models = info?.models
  return !Array.isArray(models) || models.some(item => item?.id === model) ? model : ''
}

export function safeTaskEffort(provider, model, effort) {
  return driverOf(provider) === 'codex' && model && isEffort(effort) ? effort : ''
}

export function selectTaskExecution({ override, projectDefault, recentThreads, candidates, infoFor }) {
  if (override?.provider) {
    const info = infoFor(override.provider)
    if (!info) return { ok: false, reason: `指定的任务执行器不可用：${override.provider}` }
    const model = availableTaskModel(info, override.model) || info.model || ''
    return {
      ok: true,
      provider: override.provider,
      model,
      effort: safeTaskEffort(override.provider, model, override.effort || info.effort || ''),
    }
  }
  if (projectDefault?.provider) {
    const info = infoFor(projectDefault.provider)
    if (info) {
      const model = availableTaskModel(info, projectDefault.model) || info.model || ''
      return {
        ok: true,
        provider: projectDefault.provider,
        model,
        effort: safeTaskEffort(projectDefault.provider, model, projectDefault.effort || info.effort || ''),
      }
    }
  }
  const threads = typeof recentThreads === 'function' ? recentThreads() : (recentThreads || [])
  for (const thread of threads) {
    const provider = thread.instanceId || thread.provider
    const info = infoFor(provider)
    if (!info) continue
    const model = availableTaskModel(info, thread.model) || info.model || ''
    return { ok: true, provider, model, effort: safeTaskEffort(provider, model, thread.effort) }
  }
  const provider = (candidates || []).find(id => infoFor(id))
  if (!provider) return { ok: false, reason: '没有可用的任务执行器。' }
  const info = infoFor(provider)
  const model = info.model || ''
  return { ok: true, provider, model, effort: safeTaskEffort(provider, model, info.effort || '') }
}
