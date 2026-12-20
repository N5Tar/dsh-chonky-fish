import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { buildWorkPage } from '../macos/work/build.mjs'
import { appendWindowsNotices } from './work-notices.mjs'

const hash = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"

// Use the complete workbench at build time. The Windows payload contains only
// the compiled document and its notices, never the macOS host or source tree.
export function buildWindowsWorkPage(outputPath) {
  mkdirSync(dirname(outputPath), { recursive: true })
  buildWorkPage(outputPath)
  const page = readFileSync(outputPath, 'utf8')
  const bridge = buildSync({
    entryPoints: [fileURLToPath(new URL('./ui/bridge.js', import.meta.url))],
    platform: 'browser', format: 'iife', target: 'chrome120', charset: 'utf8',
    bundle: true, minify: true, write: false,
  }).outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
  const css = readFileSync(new URL('./ui/inspector-adapter.css', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
  const script = page.indexOf('<script>')
  const head = page.indexOf('</head>')
  if (head < 0 || script < head || !page.slice(0, head).includes("script-src 'wasm-unsafe-eval'") ||
      !page.slice(0, head).includes("style-src 'sha256-") || /<\/style/i.test(css)) {
    throw new Error('无法识别工作台文档结构或内容安全策略')
  }
  // Both adapters get their own CSP hashes. Leave the original HTML, CSS and
  // script bytes intact so changes upstream cannot silently fork the two UIs.
  const headers = page.slice(0, head)
    .replace('script-src ', 'script-src ' + hash(bridge) + ' ')
    .replace('style-src ', 'style-src ' + hash(css) + ' ')
  writeFileSync(outputPath, headers + '<style>' + css + '</style>' + page.slice(head, script)
    + '<script>' + bridge + '</script>' + page.slice(script))
  appendWindowsNotices(outputPath)
}
