import { createHash } from 'node:crypto'
export class SocialError extends Error {
  constructor(code) { super(code); this.name = 'SocialError'; this.code = code }
}
export function fail(code) { throw new SocialError(code) }
export function plain(value) { return !!value && typeof value === 'object' && !Array.isArray(value) }
export function text(value, max = 256) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max }
export function keys(value, allowed) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('SOCIAL_INVALID_INPUT')
}
export function conversation(value) {
  if (!plain(value) || !['direct', 'group', 'channel'].includes(value.type) || !text(value.id)) fail('SOCIAL_INVALID_TARGET')
  keys(value, value.type === 'channel' ? ['type', 'id', 'guildId'] : ['type', 'id'])
  if (value.type === 'channel' && !text(value.guildId)) fail('SOCIAL_INVALID_TARGET')
  return value.type === 'channel' ? { type: value.type, id: value.id, guildId: value.guildId } : { type: value.type, id: value.id }
}
export function sessionKey(platform, connectionId, target) {
  const ref = conversation(target)
  return JSON.stringify([platform, connectionId, ref.type, ref.guildId ?? '', ref.id])
}
export function targetEqual(a, b) { return JSON.stringify(conversation(a)) === JSON.stringify(conversation(b)) }
export function digest(value) { return createHash('sha256').update(value).digest('hex') }
export function serial(maxPending = 128) {
  let chain = Promise.resolve(), pending = 0
  return (fn, shutdown = false) => {
    if (!shutdown && pending >= maxPending) return Promise.reject(new SocialError('SOCIAL_QUEUE_FULL'))
    pending++
    const next = chain.then(fn).finally(() => { pending-- })
    chain = next.catch(() => {})
    return next
  }
}
export function publicError(error) { return typeof error?.code === 'string' && /^(SOCIAL|INBOX)_[A-Z_]+$/.test(error.code) ? error.code : 'SOCIAL_OPERATION_FAILED' }
