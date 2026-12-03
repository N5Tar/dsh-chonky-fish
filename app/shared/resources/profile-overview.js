import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PERSONAL_PROFILE_OVERVIEW_FILE } from '../../../core/contracts/spec.js'

export function readProfileOverview(profileDirectory, warn) {
  try {
    // A named pipe at this path must not block synchronous prompt assembly.
    const file = openSync(join(profileDirectory, PERSONAL_PROFILE_OVERVIEW_FILE), constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      return fstatSync(file).isFile() ? readFileSync(file, 'utf8') : ''
    } finally {
      closeSync(file)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warn('[chonkyfish/persona] 读取常驻速览失败', error)
    return ''
  }
}
