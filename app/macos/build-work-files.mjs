import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

export function buildWorkFiles(directory) {
  const output = join(directory, DESKTOP.files.workFiles)
  execFileSync('clang', [
    '-std=c11', '-D_DARWIN_C_SOURCE', '-Wall', '-Wextra', '-Werror', '-mmacosx-version-min=14.0',
    '-o', output, fileURLToPath(new URL('./Sources/WorkFiles/main.c', import.meta.url)),
  ], { stdio: 'inherit' })
  return output
}
