/**
 * 桌面版首次设置（ROUTES.hello）：
 * 对齐 app/dsh/host/index.js 的 `chonkyfish: hello onboarding`、
 * app/shared/adapters/hello/http.js、core/modules/hello 与 app/shared/storage/hello。
 * 只读模式（hostMode.readOnly）下只允许 GET 读取状态，拒绝任何写入。
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { initialHelloState } from '../../../core/modules/hello/schema.js'
import { createHelloService } from '../../../core/modules/hello/service.js'
import { validateTimeScale } from '../../../core/modules/abs/clock.js'
import { validRestTime } from '../../../core/modules/abs/rest.js'
import { createHelloHttpHandler } from '../../shared/adapters/hello/http.js'
import { platform } from '../../shared/platform/index.js'
import { initializeHelloInstallation } from '../../shared/storage/hello/installation.js'
import { createHelloRepository } from '../../shared/storage/hello/repository.js'
import { createMigrationRepository } from '../../shared/storage/migration/repository.js'
import { createCollectionPreferences } from '../../shared/storage/perception/preferences.js'

const unavailable = code => Object.assign(new Error(code), { code, outcome: 'not_applied' })

/** 仅在可写宿主恢复迁移后、ensureLayout 和业务插件创建默认文件前调用。 */
export function detectDesktopInstallation({ resources }) {
  return initializeHelloInstallation({ resources, syncDirectory: platform.syncDirectory })
}

export async function install(runtime, context) {
  const { resources, hostMode, ready = Promise.resolve(), absService, social, perception, isActive = () => true, logger } = context
  const { routes, limits } = resources
  const readOnly = Boolean(hostMode?.readOnly || runtime.readOnly)
  const warn = (...args) => { try { logger?.warn?.(...args) } catch { /* best effort */ } }

  let closed = false
  let helloService = null
  let helloFailure = null
  const controlEpoch = randomUUID()

  const hasPersona = () => isActive('companion.state') && isActive('companion.persona')
  const hasAbs = () => isActive('companion.abs') && isActive('desktop.config')
  function requireBasePlugins() {
    if (!hasPersona()) throw unavailable('HELLO_PERSONA_UNAVAILABLE')
    if (!hasAbs() || !absService) throw unavailable('ABS_UNAVAILABLE')
  }

  function readPanel() {
    if (!hasPersona()) return { generation: 0, state: {} }
    return context.panel.read()
  }

  function writePanelIdentity(identity) {
    requireBasePlugins()
    return context.panel.patchIdentity(identity)
  }

  async function inspectPerception() {
    const unsupported = { supported: false, requested: false, controlRevision: null, state: 'unsupported', reason: 'PERCEPTION_UNAVAILABLE' }
    if (!isActive('companion.perception')) return unsupported
    if (!readOnly) await perception?.ready
    const service = !readOnly && perception?.getService?.()
    if (!service) {
      const requested = await createCollectionPreferences(resources.paths.perceptionPreferences, {
        syncDirectory: platform.syncDirectory,
        withMigrationRead: resources.withMigrationRead,
        withMigrationWrite: resources.withMigrationWrite,
      }).read()
      return { ...unsupported, requested }
    }
    const status = service.getStatus()
    const control = service.getControlState()
    return {
      controlRevision: `${controlEpoch}:${control.revision}`,
      supported: status.capabilities?.supported === true,
      requested: status.collectionPreference?.requested === true,
      state: status.state === 'stale' ? 'running' : status.state,
      observationState: status.state,
      reason: status.capabilities?.reason || status.error?.code || null,
    }
  }

  const readAbs = () => resources.withMigrationRead(() => {
    const active = hasAbs()
    const config = active ? resources.getConfig().abs : resources.spec.DEFAULT_CONFIG.abs
    return { revision: active ? resources.configRevision() : null, timeScale: config.timeScale, restHours: config.restHours, mode: config.mode }
  })

  async function inspectSocial() {
    if (!isActive('companion.social')) return { configured: false, dingtalk: { connected: false, ownerBound: false } }
    return resources.withMigrationRead(async () => {
      let configured = false
      try {
        const saved = JSON.parse(await readFile(resources.paths.socialConfig, 'utf8'))
        configured = (saved.connections?.length || 0) > 0
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      const capabilities = social?.capabilityState?.() || { dingtalk: { connected: false, ownerBound: false } }
      return { ...capabilities, configured }
    })
  }

  const baseHandler = createHelloHttpHandler({
    getService: () => (closed ? null : helloService),
    getFailure: () => helloFailure,
    maxBodyBytes: limits.helloBodyBytes,
  })

  const disposeRoute = runtime.routes.register({
    kind: 'exact',
    path: routes.hello,
    handler: async (request, response) => {
      if (readOnly && request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(409, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        response.end(JSON.stringify({
          ok: false,
          error: {
            code: 'HELLO_HOSTED_BY_DSH',
            message: hostMode?.reason || 'DSH 正在运行并托管首次设置',
            retryable: false,
          },
        }))
        return
      }
      if (request.method === 'HEAD') {
        // 复用 GET 逻辑但只发响应头
        const headRes = {
          writeHead(status, headers) { response.writeHead(status, headers) },
          end() { response.end() },
        }
        await baseHandler({ ...request, method: 'GET' }, headRes)
        return
      }
      await baseHandler(request, response)
    },
  })

  const initialized = (async () => {
    await ready
    if (closed) return
    if (readOnly) {
      // 只读模式绝不写 hello/state.json；若文件不存在则在内存合成视图。
      const diskStore = createHelloRepository({
        path: resources.paths.hello,
        withMigrationRead: resources.withMigrationRead,
        withMigrationWrite: async () => { throw unavailable('HELLO_HOSTED_BY_DSH') },
        syncDirectory: platform.syncDirectory,
      })
      const readOnlyStore = {
        async read() {
          const existing = await diskStore.read()
          if (existing) return existing
          const panel = await readPanel()
          const abs = await readAbs()
          return initialHelloState({ existing: true, panel: panel.state || {}, abs })
        },
        async write() {
          throw unavailable('HELLO_HOSTED_BY_DSH')
        },
      }
      helloService = createHelloService({
        store: readOnlyStore,
        isMigrationBusy: resources.isMigrationBusy,
        installationExisting: true,
        panel: { read: readPanel, patchIdentity: () => { throw unavailable('HELLO_HOSTED_BY_DSH') } },
        abs: { readSettings: readAbs, updateSettings: () => { throw unavailable('HELLO_HOSTED_BY_DSH') } },
        perception: { inspect: inspectPerception, setRequested: () => { throw unavailable('HELLO_HOSTED_BY_DSH') } },
        social: { inspect: inspectSocial },
      })
      return
    }

    const installationExisting = context.installationExisting ?? await detectDesktopInstallation({ resources })
    if (closed) return
    const store = createHelloRepository({
      path: resources.paths.hello,
      withMigrationRead: resources.withMigrationRead,
      withMigrationWrite: resources.withMigrationWrite,
      syncDirectory: platform.syncDirectory,
    })
    const service = createHelloService({
      store,
      isMigrationBusy: resources.isMigrationBusy,
      installationExisting,
      readCommittedImport: () => resources.withMigrationRead(() => createMigrationRepository({ resources }).readCommittedImport()),
      panel: {
        read: readPanel,
        patchIdentity: writePanelIdentity,
      },
      abs: {
        readSettings: readAbs,
        updateSettings: async ({ expectedRevision, timeScale, restHours }) => {
          requireBasePlugins()
          try {
            validateTimeScale(timeScale)
            if (typeof restHours?.enabled !== 'boolean' || !validRestTime(restHours.start) || !validRestTime(restHours.end) || restHours.start === restHours.end) {
              throw new Error('ABS_INVALID_REST_HOURS')
            }
          } catch {
            throw unavailable('HELLO_INVALID_ABS')
          }
          await resources.updateConfig({ abs: { timeScale, restHours } }, { expectedRevision })
          await resources.withMigrationWrite(() => absService.syncClock())
          return readAbs()
        },
      },
      perception: {
        inspect: inspectPerception,
        setRequested: async (requested, { expectedControlRevision, expectedRequested } = {}) => {
          if (resources.isMigrationBusy()) throw unavailable('MIGRATION_BUSY')
          if (!isActive('companion.perception')) throw unavailable('PERCEPTION_UNAVAILABLE')
          const before = await inspectPerception()
          await resources.withMigrationWrite(() => {
            const service = perception?.getService?.()
            if (!service && (requested || before.requested)) throw unavailable('PERCEPTION_UNAVAILABLE')
            if (!service) {
              if (expectedControlRevision !== null || expectedRequested !== before.requested) throw unavailable('STALE_TARGET')
              return
            }
            const control = service.getControlState()
            if (expectedControlRevision !== `${controlEpoch}:${control.revision}`) throw unavailable('STALE_TARGET')
            return service.setRequested(requested, { expectedRevision: control.revision, expectedRequested })
          })
          return inspectPerception()
        },
      },
      social: { inspect: inspectSocial },
    })
    // 一次提交必须依次更新身份和作息。在写入第一步前先核对两者，以免留下半次提交。
    helloService = {
      ...service,
      async applyBase(input) { requireBasePlugins(); return service.applyBase(input) },
      async resume(input) { requireBasePlugins(); return service.resume(input) },
    }
  })().catch(error => {
    helloFailure = 'HELLO_STARTUP_FAILED'
    warn('[desktop/hello] startup failed', error)
  })

  await initialized

  return {
    ready: initialized,
    getFailure: () => helloFailure,
    getService: () => (closed ? null : helloService),
    async close() {
      closed = true
      try { disposeRoute() } catch { /* already gone */ }
      try { await initialized } catch { /* already logged */ }
      await helloService?.close?.()
      helloService = null
    },
  }
}
