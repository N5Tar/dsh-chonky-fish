/**
 * 桌面版语音前端打包器：
 * 使用与 app/dsh/build.mjs 相同的 esbuild 配置打包 app/dsh/client/voice/bootstrap.js，
 * 在浏览器全局挂载 ChonkyFishVoiceBundle（供 page-server 的 /desktop/voice-bundle.js 使用）。
 */
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

let cachedBundle = null

export function buildVoiceBundle({ refresh = false } = {}) {
  if (cachedBundle && !refresh) return cachedBundle
  const entry = fileURLToPath(new URL('../dsh/client/voice/bootstrap.js', import.meta.url))
  const result = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName: 'ChonkyFishVoiceBundle',
    platform: 'browser',
    target: ['chrome120'],
    define: { 'import.meta.url': 'location.href' },
    legalComments: 'none',
    write: false,
  })
  cachedBundle = result.outputFiles[0].text
  return cachedBundle
}
