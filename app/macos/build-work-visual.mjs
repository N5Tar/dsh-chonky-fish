import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

export function buildWorkVisual(directory) {
  const output = join(directory, DESKTOP.files.workVisual)
  const theme = readFileSync(new URL('../desktop/ui/work/markdown/' + DESKTOP.files.visualTheme, import.meta.url), 'utf8')
  const preview = DESKTOP.work.visualPreview
  const settings = {
    MAX_BYTES: DESKTOP.work.visualMaxBytes,
    WIDTH: preview.width, MIN_WIDTH: preview.minWidth, MAX_WIDTH: preview.maxWidth,
    HEIGHT: preview.viewportHeight, MAX_CAPTURE_HEIGHT: preview.maxCaptureHeight,
    MESSAGES: preview.maxConsoleMessages, CHARS: preview.maxConsoleChars, TIMEOUT_MS: preview.timeoutMs,
    ORIGIN: DESKTOP.work.visualScheme + '://preview/',
    THEME: theme,
  }
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Wextra', '-Werror', '-mmacosx-version-min=14.0', '-framework', 'Cocoa', '-framework', 'WebKit',
    ...Object.entries(settings).map(([name, value]) => '-DCHONKYFISH_VISUAL_' + name + '=' + JSON.stringify(value)),
    '-o', output, fileURLToPath(new URL('./Sources/WorkVisual/main.m', import.meta.url)),
  ], { stdio: 'inherit' })
  return output
}
