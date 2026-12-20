/**
 * connections.cua 插件的本地 HTTP 管理处理器。
 * 路由归属 core/contracts/spec.js 的 ROUTES.cua 前缀，严格执行 loopback + 同源与只读保护。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
import { classifyCuaTool, cuaRegistry } from '../../../core/modules/cua/registry.js'
import { readCuaConfig, writeCuaConfig } from '../../shared/cua/store.js'
import { resolveCuaBinary, runCuaDoctor, runCuaPermissionsGrant } from '../../shared/cua/driver.js'
import { createCuaSession } from '../../shared/cua/session.js'
import { loopbackRejection } from '../fish-runtime.js'
import { renderDesktopDocument } from '../ui/shell.js'
import { mountCuaPanel, petCuaRequest } from '../ui/cua-panel.js'
import { cuaRoutes } from './cua-routes.js'

const here = dirname(fileURLToPath(import.meta.url))

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

function sendHtml(response, html) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  response.end(html)
}

function readJsonBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    request.on('data', chunk => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (!chunks.length) { resolve({}); return }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('请求体须为 JSON 对象'), { status: 400 }))
          return
        }
        resolve(parsed)
      } catch {
        reject(Object.assign(new Error('JSON 格式无效'), { status: 400 }))
      }
    })
    request.on('error', err => reject(err))
  })
}

export function cuaPlugin({ resources, hostMode, route, notice, signal, onChange }) {
  const cuaFile = resources.paths.cua
  let lastDoctor = null

  function isCrossSite(request) {
    if (loopbackRejection(request)) return true
    const origin = request.headers?.origin
    if (!origin) return false
    if (origin === 'null') return true
    try {
      return new URL(origin).host !== request.headers.host
    } catch {
      return true
    }
  }

  route(ROUTES.cua, async (request, response) => {
    if (isCrossSite(request)) {
      return sendJson(response, 403, { ok: false, error: '拒绝跨站访问' })
    }
    if (hostMode.readOnly && !['GET', 'HEAD'].includes(request.method)) {
      return sendJson(response, 409, { ok: false, error: 'HOSTED_BY_DSH', reason: hostMode.reason })
    }

    const url = new URL(request.url, 'http://127.0.0.1')
    const pathname = url.pathname
    const scope = url.searchParams.get('scope') === 'work' ? 'work' : 'pet'

    if (pathname === ROUTES.cuaPage) {
      if (!['GET', 'HEAD'].includes(request.method)) return sendJson(response, 405, { ok: false })
      const css = readFileSync(join(here, '../ui/cua-panel.css'), 'utf8')
      const html = renderDesktopDocument({
        activeId: 'cua',
        title: '桌面操控',
        notice,
        hostMode,
        headExtra: '<style>' + css + '</style>',
        bodyHtml: '<main id="cuaPage"></main>',
        tailHtml: `<script>(${mountCuaPanel})(document.getElementById('cuaPage'), (${petCuaRequest})(${JSON.stringify(cuaRoutes)}))()</script>`,
      })
      return sendHtml(response, html)
    }

    if (pathname === ROUTES.cua && ['GET', 'HEAD'].includes(request.method)) {
      const config = readCuaConfig(cuaFile)
      const binary = resolveCuaBinary(config)
      return sendJson(response, 200, {
        ok: true,
        scope,
        config,
        binary,
        doctor: lastDoctor,
        backends: cuaRegistry.backends,
        toolGroups: cuaRegistry.toolGroups,
        installCommand: process.platform === 'win32' ? DESKTOP.windows.workTools.cuaInstall : DESKTOP.cua.installCommand,
        windows: process.platform === 'win32',
        workActive: hostMode.catalog?.active?.includes('work.cua') ?? false,
        companionActive: hostMode.catalog?.active?.includes('companion.cua-tools') ?? false,
        readOnly: Boolean(hostMode.readOnly),
      })
    }

    if (pathname === ROUTES.cua && request.method === 'PUT') {
      let body
      try {
        body = await readJsonBody(request, DESKTOP.cua.requestBytes)
      } catch (error) {
        return sendJson(response, error.status || 400, { ok: false, error: error.message || '请求无效' })
      }
      const config = writeCuaConfig(cuaFile, body)
      const binary = resolveCuaBinary(config)
      lastDoctor = null
      try { await onChange?.(scope) } catch { /* ignore listener failure */ }
      return sendJson(response, 200, { ok: true, config, binary })
    }

    if (pathname === ROUTES.cuaDoctor && request.method === 'POST') {
      const config = readCuaConfig(cuaFile)
      const doctor = await runCuaDoctor(config, { signal })
      lastDoctor = doctor
      return sendJson(response, 200, { ok: true, doctor })
    }

    if (pathname === ROUTES.cuaGrant && request.method === 'POST') {
      const config = readCuaConfig(cuaFile)
      const result = await runCuaPermissionsGrant(config, { signal })
      return sendJson(response, result.ok ? 200 : 400, result)
    }

    if (pathname === ROUTES.cuaTools && request.method === 'POST') {
      const config = readCuaConfig(cuaFile)
      const binary = resolveCuaBinary(config)
      if (!binary.found) {
        return sendJson(response, 400, { ok: false, error: '本机未检测到 cua-driver，无法拉取工具列表' })
      }
      const session = createCuaSession({ binaryPath: binary.path, idleMs: 0, requestTimeoutMs: DESKTOP.cua.doctorTimeoutMs })
      try {
        const rawTools = await session.listTools({ signal })
        const tools = rawTools
          .filter(t => t && typeof t.name === 'string')
          .map(t => ({
            name: t.name,
            description: typeof t.description === 'string' ? t.description : '',
            group: classifyCuaTool(t.name),
          }))
        return sendJson(response, 200, { ok: true, tools })
      } catch (error) {
        return sendJson(response, 502, { ok: false, error: error?.message || '拉取 cua-driver 工具失败' })
      } finally {
        session.close()
      }
    }

    return sendJson(response, 404, { ok: false, error: 'unknown cua route' })
  }, 'prefix')
}
