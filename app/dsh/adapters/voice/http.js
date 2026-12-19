import { registerVoiceRoutes as registerRoutes } from '../../../shared/adapters/voice/http.js'
import { createDshForeground } from './foreground.js'
import { PRESET } from '../../../../core/contracts/spec.js'

export function registerVoiceRoutes(ctx, options = {}) {
  const { resources } = options
  async function isVisibleOwnedSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return false
    const snapshot = ctx.sessions?.list?.getSnapshot?.() || (typeof ctx.get === 'function' ? ctx.get('sessions')?.list?.getSnapshot?.() : null)
    const summary = snapshot?.byId?.[sessionId] || snapshot?.entries?.find?.(entry => (entry?.sessionId || entry?.id) === sessionId)
    if (snapshot && (!summary || summary.removed === true)) return false
    const summaryCwd = summary?.cwd || summary?.header?.cwd
    if (summaryCwd && summaryCwd !== resources.paths?.workspace) return false
    let header = summary?.header || null
    if (!header) {
      try {
        const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : null
        header = (await persistence?.stat?.(sessionId))?.header || null
      } catch { return false }
    }
    if (!header) {
      try { header = ctx.agents?.get?.(sessionId)?.session?.header || null } catch {}
    }
    return Boolean(header && header.agentPreset === PRESET && header.cwd === resources.paths?.workspace)
  }
  return registerRoutes(ctx, {
    ...options, namespaceId: resources.home || resources.dshHome, isVisibleOwnedSession, logger: options.logger ?? ctx.logger,
    foreground: options.foreground || (ctx.agents && typeof ctx.on === 'function'
      ? createDshForeground({ ctx, ownerPath: resources.paths?.workspace }) : null),
    sessionQuery: options.sessionQuery || ctx.get?.('sessionQuery'),
  })
}
