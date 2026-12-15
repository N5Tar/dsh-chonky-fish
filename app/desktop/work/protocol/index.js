import { isAbsolute } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { Connection, isReference, isToken } from './rpc.js'

/** Drive one verified CLI child. No launching, provider discovery or retries. */
export async function runTurn(options) {
  const { provider, sessionId, model, child, text, cwd } = options
  if ((provider !== 'codex' && !['agy','dsh','grok','cursor'].includes(provider)) ||
      !child?.stdin || !child.stdout || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      typeof text !== 'string' || !text.trim() || text.length > DESKTOP.work.maxDraftChars ||
      (sessionId != null && sessionId !== '' && !isReference(sessionId)) ||
      (model != null && model !== '' && !isToken(model))) {
    return { status: 'failed', error: '执行器或会话参数无效。' }
  }
  const driver = provider === 'codex' ? (await import('./codex.js')).codex : (await import('./agy.js')).agy
  return new Connection(options).run(driver)
}
