import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createProactiveStore as createStore } from '../../../core/modules/proactive/store.js'
import { createProactiveService as createService } from '../../../core/modules/proactive/proactive.js'

export function createProactiveStore({ file, now }) {
  const storage = {
    read: () => JSON.parse(readFileSync(file, 'utf8')),
    write(data) {
      mkdirSync(dirname(file), { recursive: true })
      const temporary = file + '.' + process.pid + '.tmp'
      writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8')
      renameSync(temporary, file)
    },
  }
  return { file, ...createStore({ storage, now }) }
}

export function createProactiveService(options) {
  const store = createProactiveStore({ file: options.resources.paths.proactive, now: options.now })
  return createService({ ...options, store })
}
