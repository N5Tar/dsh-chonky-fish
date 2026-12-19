import { isSocialHeader } from '../../../../core/modules/social/policy.js'
export { toEventEngineEvent, createTurnCollector } from '../../../shared/adapters/event-engine/turn-collector.js'

/** Reduce session events to the identity/model metadata the engine consumes. */
export function toEventEngineSession(session) {
  const header = session?.header ?? {}
  let modelId = null
  try {
    const requestContext = typeof session?.requestContext === 'function' ? session.requestContext() : null
    if (requestContext?.provider && requestContext?.model) modelId = requestContext.provider + '/' + requestContext.model
  } catch { /* default model selection is used by the Host adapter */ }
  return {
    id: session?.id ?? header.id,
    workspacePath: header.cwd,
    preset: header.agentPreset,
    origin: header.origin,
    delegationDepth: header.delegationDepth,
    social: isSocialHeader(header),
    modelId,
  }
}
