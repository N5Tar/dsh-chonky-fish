import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { buildWorkPage } from '../desktop/ui/work/build.mjs'

export function buildWindowsWorkPage(outputPath) {
  mkdirSync(dirname(outputPath), { recursive: true })
  const bridge = buildSync({
    entryPoints: [fileURLToPath(new URL('./ui/bridge.js', import.meta.url))],
    platform: 'browser', format: 'iife', target: 'chrome120', charset: 'utf8',
    bundle: true, minify: true, write: false, metafile: true,
  })
  const style = readFileSync(new URL('./ui/inspector-adapter.css', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
  buildWorkPage(outputPath, { bridge, style })
}
