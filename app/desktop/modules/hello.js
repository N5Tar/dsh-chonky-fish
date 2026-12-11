/**
 * 桌面版首次设置（ROUTES.hello）：
 * 对齐 app/dsh/host/index.js 的 `chonkyfish: hello onboarding`、
 * app/dsh/adapters/hello/http.js、core/modules/hello 与 app/shared/storage/hello。
 * 只读模式（hostMode.readOnly）下只允许 GET 读取状态，拒绝任何写入。
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { initialHelloState } from '../../../core/modules/hello/schema.js'
import { createHelloService } from '../../../core/modules/hello/service.js'
import { validateTimeScale } from '../../../core/modules/abs/clock.js'
import { validRestTime } from '../../../core/modules/abs/rest.js'
import { createHelloHttpHandler } from '../../dsh/adapters/hello/http.js'
import { platform } from '../../shared/platform/index.js'
import { initializeHelloInstallation } from '../../shared/storage/hello/installation.js'
import { createHelloRepository } from '../../shared/storage/hello/repository.js'
import { createMigrationRepository } from '../../shared/storage/migration/repository.js'
import { createCollectionPreferences } from '../../shared/storage/perception/preferences.js'

const unavailable = code => Object.assign(new Error(code), { code, outcome: 'not_applied' })

async function hasUserData(path) {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (!info.isDirectory()) return true
  for (const name of await readdir(path)) {
    if (await hasUserData(join(path, name))) return true
  }
  return false
}

/**
 * 桌面 page-server 在安装模块前已运行 ensureLayout() 并打开了 events.db / abs / skills / schedule，
 * 因此在 hello/state.json 尚不存在时，只把真实用户业务数据视为已有安装，避免误判全新安装。
 */
async function detectDesktopInstallation({ resources }) {
  if (existsSync(resources.paths.hello)) {
    return initializeHelloInstallation({ resources, syncDirectory: platform.syncDirectory })
  }
  const userKeys = ['state', 'diary', 'personalProfile', 'workspace', 'perceptionPreferences', 'socialConfig', 'socialBindings', 'socialPeerBindings']
  for (const key of userKeys) {
    if (await hasUserData(resources.paths[key])) return true
  }
  const store = createHelloRepository({ path: resources.paths.hello, syncDirectory: platform.syncDirectory })
  await store.write(initialHelloState({ abs: resources.spec.DEFAULT_CONFIG.abs }), null)
  return false
}

export async function install(runtime, context) {
  const { resources, hostMode, ready = Promise.resolve(), absService = null, social = null, installed = {}, logger } = context
  const { routes, limits } = resources
  const readOnly = Boolean(hostMode?.readOnly || runtime.readOnly)
  const warn = (...args) => { try { logger?.warn?.(...args) } catch { /* best effort */ } }

  let closed = false
  let helloService = null
  let helloFailure = null
  let writeChain = Promise.resolve()
  const controlEpoch = randomUUID()

  async function readPanelFile() {
    try {
      const saved = JSON.parse(await readFile(resources.paths.state, 'utf8'))
      if (!saved.state || typeof saved.state !== 'object' || Array.isArray(saved.state)) throw new Error('INVALID_PANEL_STATE')
      return { ...saved, generation: Number.isSafeInteger(saved.generation) ? saved.generation : 0 }
    } catch (error) {
      if (error.code === 'ENOENT') return { generation: 0, state: {} }
      throw error
    }
  }

  async function readPanel() {
    await ready
    await writeChain
    return resources.withMigrationRead(readPanelFile)
  }

  function writePanelIdentity({ expectedGeneration, name, prompt }) {
    if (readOnly) return Promise.reject(unavailable('HELLO_HOSTED_BY_DSH'))
    let pending
    try {
      pending = resources.withMigrationWrite(() => writeChain.then(async () => {
        await ready
        const latest = await readPanelFile()
        if ((expectedGeneration ?? 0) !== latest.generation) throw unavailable('STALE_TARGET')
        if (prompt !== undefined && latest.state.prompt?.trim() && latest.state.prompt !== prompt) {
          throw unavailable('HELLO_PERSONA_EXISTS')
        }
        const payload = {
          ...latest,
          generation: latest.generation + 1,
          state: {
            ...latest.state,
            name,
            ...(prompt === undefined ? {} : { prompt }),
          },
        }
        await mkdir(dirname(resources.paths.state), { recursive: true })
        await mkdir(resources.paths.personalProfile, { recursive: true })
        const temporary = `${resources.paths.state}.${process.pid}.${randomUUID()}.tmp`
        let handle
        let renamed = false
        try {
          handle = await open(temporary, 'wx', 0o600)
          await handle.writeFile(JSON.stringify(payload), 'utf8')
          await handle.sync()
          await handle.close()
          handle = null
          await rename(temporary, resources.paths.state)
          renamed = true
          await platform.syncDirectory(dirname(resources.paths.state))
          return payload
        } catch (error) {
          if (!renamed) error.outcome = 'not_applied'
          throw error
        } finally {
          await handle?.close().catch(() => {})
          await unlink(temporary).catch(() => {})
        }
      }))
    } catch (error) {
      pending = Promise.reject(error)
    }
    writeChain = pending.catch(error => { warn('[desktop/hello] 状态文件写入失败', error) })
    return pending
  }

  async function inspectPerception() {
    if (readOnly) {
      const requested = await createCollectionPreferences(resources.paths.perceptionPreferences, {
        syncDirectory: platform.syncDirectory,
        withMigrationRead: resources.withMigrationRead,
        withMigrationWrite: resources.withMigrationWrite,
      }).read()
      return { supported: false, requested, controlRevision: null, state: 'unsupported', reason: 'PERCEPTION_UNAVAILABLE' }
    }
    const perceptionMod = installed.perception
    await perceptionMod?.ready
    const service = perceptionMod?.getService?.()
    if (!service) {
      const requested = await createCollectionPreferences(resources.paths.perceptionPreferences, {
        syncDirectory: platform.syncDirectory,
        withMigrationRead: resources.withMigrationRead,
        withMigrationWrite: resources.withMigrationWrite,
      }).read()
      return { supported: false, requested, controlRevision: null, state: 'unsupported', reason: 'PERCEPTION_UNAVAILABLE' }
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
    const config = resources.getConfig().abs
    return { revision: resources.configRevision(), timeScale: config.timeScale, restHours: config.restHours, mode: config.mode }
  })

  async function inspectSocial() {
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

    const installationExisting = await detectDesktopInstallation({ resources })
    if (closed) return
    const store = createHelloRepository({
      path: resources.paths.hello,
      withMigrationRead: resources.withMigrationRead,
      withMigrationWrite: resources.withMigrationWrite,
      syncDirectory: platform.syncDirectory,
    })
    helloService = createHelloService({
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
          if (!absService) throw unavailable('ABS_UNAVAILABLE')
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
          const before = await inspectPerception()
          await resources.withMigrationWrite(() => {
            const service = installed.perception?.getService?.()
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
  })().catch(error => {
    helloFailure = 'HELLO_STARTUP_FAILED'
    warn('[desktop/hello] startup failed', error)
  })

  await initialized

  return {
    ready: initialized,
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
