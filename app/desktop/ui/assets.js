/**
 * 桌面端自定义组件库静态资源（tokens.css / components.css / components.js）的 HTTP 分发。
 * 与纯 HTML 外壳渲染（shell.js）解耦。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'

const here = dirname(fileURLToPath(import.meta.url))

const ASSET_MAP = new Map([
  [DESKTOP.routes.uiTokens, { file: 'tokens.css', type: 'text/css; charset=utf-8' }],
  [DESKTOP.routes.uiComponentsCss, { file: 'components.css', type: 'text/css; charset=utf-8' }],
  [DESKTOP.routes.uiComponentsJs, { file: 'components.js', type: 'text/javascript; charset=utf-8' }],
])

export function handleDesktopUiAsset(pathname, method, response) {
  const entry = ASSET_MAP.get(pathname)
  if (!entry) return false
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD' })
    response.end()
    return true
  }
  const content = readFileSync(join(here, entry.file))
  response.writeHead(200, { 'content-type': entry.type, 'cache-control': 'no-cache' })
  response.end(method === 'HEAD' ? undefined : content)
  return true
}
