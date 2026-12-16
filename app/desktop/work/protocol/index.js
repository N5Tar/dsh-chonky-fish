import { drivers } from '../drivers.js'
import { isAbsolute } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { Connection, isReference, isToken } from './rpc.js'

/** Drive one verified CLI child. No launching, provider discovery or retries. */
export async function runTurn(options) {
  const { provider, sessionId, model, child, text, cwd } = options
  if (!Object.hasOwn(drivers, provider) ||
      !child?.stdin || !child.stdout || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      typeof text !== 'string' || !text.trim() || text.length > DESKTOP.work.maxDraftChars ||
      (sessionId != null && sessionId !== '' && !isReference(sessionId)) ||
      (model != null && model !== '' && !isToken(model))) {
    return { status: 'failed', error: '执行器或会话参数无效。' }
  }
  let driver
  try {
    driver = drivers[provider].protocol === 'codex' ? (await import('./codex.js')).codex : (await import('./agy.js')).agy
  } catch {
    return { status: 'failed', error: '无法加载执行器适配器。' }
  }
  return new Connection(options).run(driver)
}
