export function createTaskAdapterRegistry(adapters = []) {
  const values = Array.isArray(adapters) ? adapters : [...adapters.values()]
  const byId = new Map()
  for (const adapter of values) {
    if (!adapter || typeof adapter.id !== 'string' || !adapter.id || byId.has(adapter.id)) {
      throw new TypeError('Task adapters must have unique ids')
    }
    if (!adapter.capabilities || typeof adapter.testConnection !== 'function' || typeof adapter.listChanges !== 'function'
      || typeof adapter.createTask !== 'function' || typeof adapter.postComment !== 'function') {
      throw new TypeError(`Task adapter contract is incomplete: ${adapter.id}`)
    }
    byId.set(adapter.id, adapter)
  }
  return Object.freeze({
    get(id) { return byId.get(id) ?? null },
    list() { return [...byId.values()] },
    has(id) { return byId.has(id) },
  })
}

export class TaskAdapterError extends Error {
  constructor(code, message = 'Task adapter request failed', status = 0) {
    super(message)
    this.name = 'TaskAdapterError'
    this.code = code
    this.status = status
  }
}
