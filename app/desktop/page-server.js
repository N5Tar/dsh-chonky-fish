/** 桌面本地宿主。只管理生命周期、注册表、数据准备和原生控制管道。 */
import { createServer } from 'node:http'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { DESKTOP } from '../../core/contracts/spec.js'
import { clampToActiveWindow } from '../../core/modules/proactive/revisit.js'
import { createResources } from '../shared/resources/index.js'
import { createMigrationRepository } from '../shared/storage/migration/repository.js'
import { detectSharedHostMode, desktopDataDirectory } from './host-lock.js'
import { FULL_ACCESS_NOTICE } from './pi-host.js'
import { createDesktopRegistry } from './fish-runtime.js'
import { acquireDesktopLock, createPluginHost } from './plugin-host.js'
import { desktopPlugins } from './modules/index.js'
import { detectDesktopInstallation } from './modules/hello.js'
import { installViewRouter } from './modules/desktop-services.js'

const pluginVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

// 原生气泡只查询当前能否打扰。管道不接收任何工作状态或任务内容。
export function petAvailable({ catalog, modules }, now = Date.now()) {
  try {
    if (catalog.readOnly !== false || !catalog.active.includes('work.notice')) return false
    if (clampToActiveWindow(now) !== now || modules.chat?.isRunning()) return false
    if (modules.voice?.isConversationActive(modules.chat?.sessionId || DESKTOP.sessionId)) return false
    return !modules.abs?.service.inspect().clockView.rest.resting
  } catch { return false }
}

function withDesktopPaths(resources, desktopDir) {
  const paths = { ...resources.paths, proactive: join(desktopDir, DESKTOP.files.proactive) }
  return new Proxy(resources, {
    get(target, key) {
      if (key === 'paths') return paths
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function createTransport(registry, hostMode) {
  const inFlight = new Set()
  async function dispatch(request, response) {
    function reply(status, body) {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    try {
      if (hostMode.shell?.allowRequest && !hostMode.shell.allowRequest(request)) {
        return reply(403, { ok: false, error: 'forbidden' })
      }
      const { pathname } = new URL(request.url || '/', 'http://127.0.0.1')
      if (pathname === DESKTOP.routes.hostStatus && ['GET', 'HEAD'].includes(request.method)) {
        return reply(200, { ok: true, hostMode })
      }
      const handler = registry.routes.match(pathname)
      if (!handler) return reply(404, { ok: false, error: 'not-found' })
      await handler(request, response)
    } catch (error) {
      if (!response.headersSent) reply(error.status || 500, { ok: false, error: error.message || 'failed' })
      else response.destroy()
    }
  }
  const server = createServer((request, response) => {
    const task = dispatch(request, response)
    inFlight.add(task)
    task.finally(() => inFlight.delete(task))
  })
  return {
    server,
    async close() {
      if (server.listening) await new Promise(done => { server.close(done); server.closeAllConnections() })
      await Promise.allSettled(inFlight)
    },
  }
}

export async function startPageServer({ homeRoot, sendTurn, port = 0, dshRunning, logger = console, onPreferenceChange,
  definitions = desktopPlugins, shell } = {}) {
  const hostMode = detectSharedHostMode({ homeRoot, dshRunning })
  if (shell) Object.defineProperty(hostMode, 'shell', { value: shell })
  const { readOnly } = hostMode
  const desktopDir = desktopDataDirectory(hostMode)
  const release = acquireDesktopLock(desktopDir)
  const running = join(desktopDir, DESKTOP.files.running)
  const registry = createDesktopRegistry({ logger, readOnly, notice: shell?.notice || FULL_ACCESS_NOTICE })
  const { promise: ready, resolve: resume } = Promise.withResolvers()
  let plugins, transport, closing
  function close() {
    return closing ??= (async () => {
      resume()
      try {
        plugins?.beginDrain()
        try {
          await Promise.all([transport?.close(), plugins?.active.get('companion.chat')?.close()])
        } finally {
          await plugins?.close()
          await registry.close()
        }
        if (shell?.clearRunningMarker) shell.clearRunningMarker(running)
        else rmSync(running, { force: true })
      } finally { release() }
    })()
  }
  try {
    plugins = createPluginHost({ definitions, directory: desktopDir, readOnly, logger })
    const { active, catalog } = plugins
    catalog.readOnly = readOnly
    Object.defineProperty(hostMode, 'catalog', { value: catalog })
    catalog.interrupted = existsSync(running)
    writeFileSync(running, JSON.stringify({ pid: process.pid }), { mode: 0o600 })
    const resources = createResources({ env: {}, homeRoot: hostMode.homeRoot })
    let installationExisting
    if (plugins.needsData) {
      try {
        const repository = createMigrationRepository({ resources })
        if (readOnly) await repository.readCommittedImport()
        else {
          await repository.recover()
          if (plugins.planned.has('desktop.hello')) {
            installationExisting = await detectDesktopInstallation({ resources })
          }
          await resources.ensureLayout({ logger, include: plugins.layout })
        }
      } catch (error) {
        logger.warn?.('[desktop] 数据准备失败', error)
        plugins.freeze('数据恢复未完成，业务已暂停。请检查数据目录并重启。')
      }
    }
    await plugins.start({
      resources, desktopResources: withDesktopPaths(resources, desktopDir), desktopDir, registry, hostMode,
      logger, onPreferenceChange, installationExisting, ready, pluginVersion, sendTurn,
    })
    resume()
    await plugins.settle()
    installViewRouter({ registry, resources, hostMode, home: active.get('desktop.home'), isActive: id => active.has(id) })
    transport = createTransport(registry, hostMode)
    const { server } = transport
    await new Promise((done, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', done)
    })
    const modules = Object.fromEntries([...active].map(([id, api]) => [id.split('.')[1], api]))
    return {
      port: server.address().port, notice: registry.notice, hostMode, catalog, setEnabled: plugins.setEnabled,
      preferences: modules.preferences?.get?.() || { preventIdleSleep: false },
      modules, runtime: active.get('companion.chat') || registry, close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

export async function runDesktopParent(options = {}) {
  const output = (key, value) => process.stdout.write(`${key}=${typeof value === 'object' ? JSON.stringify(value) : value}\n`)
  const onPreferenceChange = prefs => output('PREF:preventIdleSleep', prefs.preventIdleSleep ? 1 : 0)
  const host = await startPageServer({ ...options, onPreferenceChange })
  const extension = options.shell?.attach?.(host.catalog, output)
  const control = createInterface({ input: process.stdin })
  let stopping = false
  async function shutdown() {
    if (stopping) return
    stopping = true
    extension?.close()
    control.close()
    process.stdin.pause()
    await host.close()
    output('SHUTDOWN', 'OK')
  }
  if (process.env.CHONKYFISH_DESKTOP_PARENT === '1') control.once('close', shutdown)
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  control.on('line', line => {
    if (stopping) return
    try {
      if (options.shell?.maxControlBytes && Buffer.byteLength(line) > options.shell.maxControlBytes) throw new Error('管理命令过长')
      const command = JSON.parse(line)
      if (command.type === 'shutdown') return void shutdown()
      if (extension?.handle(command)) return
      if (command.type === 'pet.availability') {
        const { requestId } = command
        if (Object.keys(command).length === 2 && typeof requestId === 'string' &&
          requestId.length <= DESKTOP.work.maxRequestIdChars && /^[A-Za-z0-9_.:-]+$/.test(requestId)) {
          output('PET_AVAILABILITY', { requestId, available: petAvailable(host) })
        }
        return
      }
      if (command.type !== 'plugins.set') throw new Error('未知管理命令')
      const revision = host.setEnabled(command)
      output('PLUGINS', host.catalog)
      output('PLUGIN_RESULT', { ok: true, revision })
    } catch (error) { output('PLUGIN_RESULT', { ok: false, error: error.message }) }
  })
  output('PLUGINS', host.catalog)
  output('PORT', host.port)
  onPreferenceChange(host.preferences)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runDesktopParent()
}
