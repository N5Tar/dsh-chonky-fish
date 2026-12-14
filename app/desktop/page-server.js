/**
 * 桌面页面宿主。页面仍是 app/dsh/ui 里的那一份。
 * 零花钱、人格、感知、日记、社交走原来的模块；悄悄话的一轮对话走 Pi。
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { createResources } from '../shared/resources/index.js'
import { platform } from '../shared/platform/index.js'
import { createDiaryModule } from '../../core/modules/diary/index.js'
import { handleDiaryRequest } from '../../core/modules/diary/http.js'
import { handleEventsRequest } from '../../core/modules/event-engine/delivery/query.js'
import { countEvents, countEventsInWindow, listEvents, listEventsInWindow, maxEventSeqInWindow, openEventDatabase, summarizeEvents } from '../shared/storage/event-engine/sqlite.js'
import { createPeerBindings } from '../../core/modules/social/peer-bindings.js'
import { createSocialService } from '../../core/modules/social/service.js'
import { createSocialHttpHandler } from '../dsh/adapters/social/http.js'
import { createAbsStore } from '../../core/modules/abs/store.js'
import { createAbsService } from '../../core/modules/abs/service.js'
import { createAbsActivityRepository } from '../shared/storage/abs/sqlite.js'
import { createAbsActivitiesHttpHandler, createAbsHttpHandler } from '../dsh/adapters/abs/http.js'
import { normalizeProfileDirectory } from '../../core/modules/persona/profile-directory.js'
import { ABS_ACTION_VIEWS, ASSETS, DEFAULT_PANEL_PROMPT, DESKTOP, PERSONAL_PROFILE_OVERVIEW_FILE, PRESET, ROUTES, STORAGE_KEYS, WORKSPACE_DIR } from '../../core/contracts/spec.js'
import { createConnectionHandler } from '../shared/connections/http.js'
import { getActiveProvider } from '../shared/models/store.js'
import { createDesktopAbsHost } from './abs-host.js'
import { absPageHtml } from './abs-page.js'
import { detectSharedHostMode } from './host-lock.js'
import { createReadOnlyAbsHandlers, createReadOnlySocialHandler } from './readonly-views.js'
import { createPiHost, FULL_ACCESS_NOTICE, personaPrompt } from './pi-host.js'
import { createFishRuntime } from './fish-runtime.js'
import { registerChatRoutes } from './chat-http.js'
import { installDesktopModules } from './modules/index.js'
import { buildVoiceBundle } from './voice-bundle.js'
import { VIEWS } from './nav.js'
import { renderDesktopDocument } from './ui/shell.js'
import { homePageHtml } from './home-page.js'
import { embeddedPageHtml } from './embedded-page.js'

const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '0.0.0' }
  catch { return '0.0.0' }
})()

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
let cachedAssets = null
function readAssets() {
  if (!cachedAssets) {
    cachedAssets = JSON.parse(readFileSync(join(root, ASSETS.file || 'assets/assets.json'), 'utf8'))
  }
  return cachedAssets
}

function clientResources() {
  const assets = readAssets()
  return {
    preset: PRESET,
    workspaceName: WORKSPACE_DIR,
    routes: ROUTES,
    storageKeys: STORAGE_KEYS,
    absActions: ABS_ACTION_VIEWS,
    defaultPanelPrompt: DEFAULT_PANEL_PROMPT,
    profileOverviewFile: PERSONAL_PROFILE_OVERVIEW_FILE,
    assets: { avatar: assets.avatar, poses: assets.poses },
  }
}


function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

export async function startPageServer({ homeRoot, sendTurn, port = 0, dshRunning, logger, onPreferenceChange } = {}) {
  const desktopLogger = logger || { warn: (...args) => { try { process.stderr.write(args.map(item => (item instanceof Error ? item.stack || item.message : typeof item === 'string' ? item : JSON.stringify(item))).join(' ') + '\n') } catch { /* best effort */ } } }
  const hostMode = detectSharedHostMode({ homeRoot, dshRunning })
  const resources = createResources({ env: {}, homeRoot: hostMode.homeRoot })
  if (!hostMode.readOnly) {
    await resources.ensureLayout()
  }
  const diary = createDiaryModule({ resources })
  let db = null
  if (hostMode.readOnly) {
    if (existsSync(resources.paths.events)) {
      try { db = openEventDatabase(resources.paths.events, { readOnly: true }) } catch { db = null }
    }
  } else {
    mkdirSync(dirname(resources.paths.events), { recursive: true })
    db = openEventDatabase(resources.paths.events)
  }
  const events = db ? {
    listEvents: query => listEvents(db, query),
    stats: () => ({ events: countEvents(db) }),
    summarizeEvents: window => summarizeEvents(db, window),
    listEventsInWindow: query => listEventsInWindow(db, query),
    countEventsInWindow: query => countEventsInWindow(db, query),
    maxEventSeqInWindow: window => maxEventSeqInWindow(db, window),
  } : {
    listEvents: () => [],
    stats: () => ({ events: 0 }),
    summarizeEvents: () => ({ total: 0, byType: {} }),
    listEventsInWindow: () => [],
    countEventsInWindow: () => 0,
    maxEventSeqInWindow: () => 0,
  }
  let peers = null
  let social = null
  let socialHandler
  let socialFailed = false
  if (hostMode.readOnly) {
    socialHandler = createReadOnlySocialHandler({ paths: resources.paths })
  } else {
    try {
      peers = await createPeerBindings({ file: resources.paths.socialPeerBindings, syncDirectory: platform.syncDirectory })
      social = await createSocialService({
        paths: resources.paths,
        limits: resources.spec.SOCIAL.limits,
        peers,
        syncDirectory: platform.syncDirectory,
      })
    } catch {
      socialFailed = true
    }
  }
  const published = resources.clientState()
  const stateBridge = {
    endpoint: ROUTES.state,
    eventsEndpoint: ROUTES.events,
    sessionEndpoint: ROUTES.session,
    proactiveEndpoint: ROUTES.proactive,
    routes: ROUTES,
    preset: published.preset,
    paths: published.paths,
    home: published.home,
    hostMode,
  }
  let memoryEnabled = true
  try { memoryEnabled = resources.getConfig().memory.enabled !== false } catch { memoryEnabled = true }
  // 桌面自己的数据（会话日志、活跃会话）不落在 DSH home。
  const desktopDir = hostMode.sharedWithDsh
    ? join(homedir(), ...DESKTOP.sharedDataDir)
    : join(hostMode.homeRoot, DESKTOP.dataDir)
  const sessionDir = join(desktopDir, 'pi-sessions')
  const personaContext = {
    statePath: resources.paths.state,
    profileDirectory: resources.paths.personalProfile,
    memoryRoot: resources.paths.memory,
    memoryEnabled,
  }
  const desktopPaths = { ...resources.paths, proactive: join(desktopDir, DESKTOP.files.proactive) }
  const desktopResources = new Proxy(resources, {
    get(target, key) {
      if (key === 'paths') return desktopPaths
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const piFallback = sendTurn ? null : createPiHost({ sessionDir, personaContext })
  const chat = createFishRuntime({
    sessionFile: join(desktopDir, DESKTOP.files.session),
    getProvider: () => getActiveProvider(resources.paths.models),
    systemPrompt: () => personaPrompt(personaContext),
    sendTurn,
    fallbackSend: piFallback ? async text => {
      try {
        return await piFallback.send(text)
      } catch (error) {
        const msg = String(error?.message || '')
        if (error?.code === 'ENOENT' || /ENOENT|not found/i.test(msg)) {
          throw new Error('尚未配置模型且本机未安装 Pi：请先在「模型厂商」配置 API Key 与模型。')
        }
        throw error
      }
    } : undefined,
    notice: FULL_ACCESS_NOTICE,
    readOnly: hostMode.readOnly,
    logger: desktopLogger,
  })
  registerChatRoutes(chat)

  let absService = null
  let absHost = null
  let absHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_UNAVAILABLE' })
  let absActivitiesHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_UNAVAILABLE' })
  try {
    const sqlite = await import('node:sqlite')
    if (hostMode.readOnly) {
      const readOnlyAbs = createReadOnlyAbsHandlers({
        resources,
        DatabaseSync: sqlite.DatabaseSync,
        maxBodyBytes: resources.limits.jsonBodyBytes,
      })
      absHandler = readOnlyAbs.absHandler
      absActivitiesHandler = readOnlyAbs.absActivitiesHandler
    } else {
      const absStore = await createAbsStore({ directory: resources.paths.abs, syncDirectory: platform.syncDirectory })
      const absActivityStore = createAbsActivityRepository({ dbPath: resources.paths.absActivityDatabase, DatabaseSync: sqlite.DatabaseSync })
      absHost = createDesktopAbsHost({ chat, resources })
      chat.on('owner/message', () => absHost?.recordOwnerMessage())
      absService = await createAbsService({
        store: absStore,
        activityStore: absActivityStore,
        host: absHost,
        getConfig: () => resources.getConfig().abs,
      })
      absHandler = createAbsHttpHandler({ service: absService, resources, maxBodyBytes: resources.limits.jsonBodyBytes })
      absActivitiesHandler = createAbsActivitiesHttpHandler({ service: absService, maxBodyBytes: resources.limits.jsonBodyBytes })
      absService.start()
    }
  } catch (error) {
    const reason = String(error?.message ?? error)
    absHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_STARTUP_FAILED', reason })
    absActivitiesHandler = (_request, response) => sendJson(response, 503, { ok: false, error: 'ABS_STARTUP_FAILED', reason })
  }

  const connections = createConnectionHandler({
    modelsFile: resources.paths.models,
    mcpFile: resources.paths.mcp,
    back: DESKTOP.routes.page,
    wrapPage({ kind, title, headStyle, mainHtml, tailHtml }) {
      const headExtra = `${headStyle}\n<style>main { width: min(1040px, 100%); margin: 0 auto; padding: 24px 28px 60px; } @media (max-width: 640px) { main { padding: 18px 16px 48px; } }</style>`
      return renderDesktopDocument({ activeId: kind, title, notice: chat.notice, hostMode, headExtra, bodyHtml: mainHtml, tailHtml })
    },
  })
  const modules = await installDesktopModules(chat, {
    resources,
    desktopResources,
    hostMode,
    desktopDir,
    personaContext,
    social,
    peers,
    events,
    eventDb: db,
    absHost,
    absService,
    pluginVersion: PLUGIN_VERSION,
    logger: desktopLogger,
    onPreferenceChange,
  })
  if (!hostMode.readOnly) {
    socialHandler = socialFailed || !social
      ? (_request, response) => sendJson(response, 503, { ok: false, error: 'social-unavailable' })
      : createSocialHttpHandler({
          service: social,
          bridge: modules['social-tools']?.bridge,
          pump: modules['social-tools']?.pump,
          maxBodyBytes: resources.limits.jsonBodyBytes,
        })
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    try {
      const moduleRoute = chat.routes.match(url.pathname)
      if (moduleRoute) {
        await moduleRoute(request, response)
        return
      }
      if (url.pathname === DESKTOP.routes.hostStatus && (request.method === 'GET' || request.method === 'HEAD')) {
        sendJson(response, 200, { ok: true, hostMode })
        return
      }
      if (url.pathname.startsWith(ROUTES.models) || url.pathname.startsWith(ROUTES.mcp)) {
        await connections(request, response)
        return
      }
      if (url.pathname === ROUTES.abs) {
        await absHandler(request, response)
        return
      }
      if (url.pathname === ROUTES.absActivities) {
        await absActivitiesHandler(request, response)
        return
      }
      if (url.pathname === DESKTOP.routes.runtime && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
        response.end(readFileSync(join(root, 'app/dsh/ui/runtime.js')))
        return
      }
      if (url.pathname === (DESKTOP.routes.voiceBundle || '/desktop/voice-bundle.js') && (request.method === 'GET' || request.method === 'HEAD')) {
        const bundle = buildVoiceBundle()
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
        response.end(request.method === 'HEAD' ? undefined : bundle)
        return
      }
      if (url.pathname === DESKTOP.routes.page && request.method === 'GET') {
        const view = url.searchParams.get('view')
        if (!view) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          response.end(homePageHtml({ notice: chat.notice, avatarSrc: readAssets().avatar, hostMode }))
          return
        }
        if (!VIEWS.includes(view)) {
          sendJson(response, 404, { ok: false, error: 'unknown view' })
          return
        }
        if (view === 'abs') {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          response.end(absPageHtml({ notice: chat.notice, hostMode, routes: ROUTES, actionViews: ABS_ACTION_VIEWS }))
          return
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end(embeddedPageHtml({ view, stateBridge, notice: chat.notice, hostMode, resources: clientResources(), templateHtml: readFileSync(join(root, 'app/dsh/ui/original.html'), 'utf8') }))
        return
      }
      if (url.pathname === ROUTES.diary && (request.method === 'GET' || request.method === 'HEAD')) {
        const result = await handleDiaryRequest({ service: diary.service, url: request.url })
        sendJson(response, result.status, result.body)
        return
      }
      if (url.pathname === ROUTES.events && (request.method === 'GET' || request.method === 'HEAD')) {
        const result = handleEventsRequest({ engine: events, url: request.url })
        sendJson(response, result.status, result.body)
        return
      }
      if (url.pathname === ROUTES.social) {
        await socialHandler(request, response)
        return
      }
      if (url.pathname === ROUTES.state && (request.method === 'GET' || request.method === 'HEAD')) {
        let body = {}
        try { body = JSON.parse(readFileSync(resources.paths.state, 'utf8')) } catch { body = {} }
        sendJson(response, 200, body)
        return
      }
      if (url.pathname === ROUTES.state && (request.method === 'PUT' || request.method === 'POST')) {
        if (hostMode.readOnly) {
          sendJson(response, 409, { ok: false, error: 'STATE_HOSTED_BY_DSH', reason: hostMode.reason })
          return
        }
        const payload = JSON.parse((await readBody(request, resources.limits.stateBodyBytes)).toString('utf8'))
        if (!payload || typeof payload.state !== 'object' || payload.state === null || Array.isArray(payload.state)) {
          response.writeHead(400)
          response.end('missing state object')
          return
        }
        payload.state.profileDirectory = normalizeProfileDirectory(payload.state.profileDirectory, resources.paths.personalProfile)
        mkdirSync(dirname(resources.paths.state), { recursive: true })
        writeFileSync(resources.paths.state, JSON.stringify(payload))
        response.writeHead(204)
        response.end()
        return
      }
      response.writeHead(404)
      response.end()
    } catch (error) {
      if (response.headersSent) return
      sendJson(response, error.status || 500, { ok: false, error: error.message || 'failed' })
    }
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, '127.0.0.1', resolveListen)
  })
  return {
    port: server.address().port,
    notice: chat.notice,
    hostMode,
    preferences: modules.preferences?.get?.() || { ...DESKTOP.preferences },
    modules,
    runtime: chat,
    async close() {
      await new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections?.() })
      try { await chat.close() } catch { /* already closed */ }
      try { await absService?.close() } catch { /* already closed */ }
      try { db?.close() } catch { /* already closed */ }
      try { await social?.close() } catch { /* already closed */ }
      try { await peers?.close() } catch { /* already closed */ }
    },
  }
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const server = await startPageServer({
    onPreferenceChange(prefs) {
      process.stdout.write(`PREF:preventIdleSleep=${prefs.preventIdleSleep ? 1 : 0}\n`)
    },
  })
  process.stdout.write(`PORT=${server.port}\n`)
  process.stdout.write(`PREF:preventIdleSleep=${server.preferences.preventIdleSleep ? 1 : 0}\n`)
}
