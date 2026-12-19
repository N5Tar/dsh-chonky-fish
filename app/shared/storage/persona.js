import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PERSONAL_PROFILE_DIR } from '../../../core/contracts/spec.js'
import { createPanelSupplement as createSupplement } from '../../../core/modules/persona/supplement.js'

export function createPanelSupplement({ statePath, defaultProfileDirectory, ...options } = {}) {
  if (typeof statePath !== 'string' || statePath === '') throw new Error('createPanelSupplement: statePath is required')
  const fallback = defaultProfileDirectory || join(dirname(statePath), PERSONAL_PROFILE_DIR)
  return createSupplement({
    ...options, defaultProfileDirectory: fallback,
    storage: {
      version() {
        const stat = statSync(statePath)
        return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`
      },
      read: () => JSON.parse(readFileSync(statePath, 'utf8')),
    },
  })
}
