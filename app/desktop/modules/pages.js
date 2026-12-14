/**
 * 桌面独立页面路由装配入口：
 *   - 日程（/desktop/schedule）
 *   - 技能（/desktop/skills）
 *   - 设置（/desktop/settings）
 *   - 组件库预览（/desktop/ui-kit）与桌面 UI 静态资源（/desktop/ui/*）
 */
import { DESKTOP } from '../../../core/contracts/spec.js'
import { FULL_ACCESS_NOTICE } from '../pi-host.js'
import { schedulePageHtml } from '../pages/schedule-page.js'
import { skillsPageHtml } from '../pages/skills-page.js'
import { settingsPageHtml } from '../pages/settings-page.js'
import { uiKitPageHtml } from '../ui/kit-page.js'
import { handleDesktopUiAsset } from '../ui/assets.js'

export { schedulePageHtml, skillsPageHtml, settingsPageHtml, uiKitPageHtml }

function registerHtmlRoute(runtime, path, renderHtml) {
  return runtime.routes.register({
    kind: 'exact',
    path,
    handler(request, response) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, {
          'content-type': 'application/json; charset=utf-8',
          'allow': 'GET, HEAD',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify({ ok: false, error: 'METHOD_NOT_ALLOWED' }))
        return
      }
      const html = renderHtml()
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      response.end(request.method === 'HEAD' ? undefined : html)
    },
  })
}

function registerUiAssetRoute(runtime, path) {
  return runtime.routes.register({
    kind: 'exact',
    path,
    handler(request, response) {
      handleDesktopUiAsset(path, request.method, response)
    },
  })
}

/**
 * 在桌面鱼鱼运行时上安装日程、技能、设置、组件库与 UI 静态资源路由。
 * @param {ReturnType<import('../fish-runtime.js').createFishRuntime>} runtime
 * @param {{ hostMode?: { readOnly?: boolean, label?: string, reason?: string }, notice?: string }} [context]
 */
export function install(runtime, context = {}) {
  const notice = runtime?.notice || context?.notice || FULL_ACCESS_NOTICE
  const hostMode = context?.hostMode || { readOnly: Boolean(runtime?.readOnly) }
  const disposers = [
    registerHtmlRoute(runtime, DESKTOP.routes.schedulePage, () => schedulePageHtml({ notice, hostMode })),
    registerHtmlRoute(runtime, DESKTOP.routes.skillsPage, () => skillsPageHtml({ notice, hostMode })),
    registerHtmlRoute(runtime, DESKTOP.routes.settingsPage, () => settingsPageHtml({ notice, hostMode })),
    registerHtmlRoute(runtime, DESKTOP.routes.uiKitPage, () => uiKitPageHtml({ notice, hostMode })),
    registerUiAssetRoute(runtime, DESKTOP.routes.uiTokens),
    registerUiAssetRoute(runtime, DESKTOP.routes.uiComponentsCss),
    registerUiAssetRoute(runtime, DESKTOP.routes.uiComponentsJs),
  ]
  return {
    close() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* already disposed */ }
      }
    },
  }
}
