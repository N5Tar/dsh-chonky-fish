import { platform } from '../../shared/platform/index.js'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createDiaryModule } from '../../shared/storage/diary.js'
import { handleDiaryRequest } from '../../shared/adapters/diary/http.js'
import { handleEventsRequest } from '../../../core/modules/event-engine/delivery/query.js'
import { countEvents, countEventsInWindow, listEvents, listEventsInWindow, maxEventSeqInWindow, openEventDatabase, summarizeEvents } from '../../shared/storage/event-engine/sqlite.js'
import { createPeerBindings, createSocialService } from '../../shared/storage/social/index.js'
import { createSocialHttpHandler } from '../../shared/adapters/social/http.js'
import { createAbsStore } from '../../shared/storage/abs/store.js'
import { createAbsService } from '../../../core/modules/abs/service.js'
import { createAbsActivityRepository } from '../../shared/storage/abs/sqlite.js'
import { createAbsActivitiesHttpHandler, createAbsHttpHandler } from '../../shared/adapters/abs/http.js'
import { loopbackRejection } from '../fish-runtime.js'
import { mcpRoutes } from './mcp-routes.js'
import { mountMcpPanel, petMcpRequest } from '../ui/mcp-panel.js'
import { createConnectionHandler } from '../../shared/connections/http.js'
import { connectionPageParts } from '../pages/connections-page.js'
import { createDesktopAbsHost } from '../abs-host.js'
import { absPageHtml } from '../abs-page.js'
import { createReadOnlyAbsHandlers, createReadOnlySocialHandler } from '../readonly-views.js'
import { renderDesktopDocument } from '../ui/shell.js'
import { homePageHtml } from '../home-page.js'
import { embeddedPageHtml } from '../embedded-page.js'

import { ABS_ACTION_VIEWS, ASSETS, DEFAULT_PANEL_PROMPT, DESKTOP, PERSONAL_PROFILE_OVERVIEW_FILE, PRESET, ROUTES, STORAGE_KEYS, WORKSPACE_DIR } from '../../../core/contracts/spec.js'
import { VIEWS } from '../nav.js'
import { install as installSocialTools } from './social-tools.js'
import { install as installEvents } from './events.js'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
let cachedAssets = null
function readAssets() {
  if (!cachedAssets) {
    cachedAssets = JSON.parse(readFileSync(join(root, ASSETS.file), 'utf8'))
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

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

export function homePlugin({ notice, hostMode }) {
  return { render: () => homePageHtml({ notice, avatarSrc: readAssets().avatar, petSrc: readAssets().poses.idle, hostMode }) }
}

// 兼容旧嵌入页地址。只有已发布的视图能命中，主页自身可独立停用。
export function installViewRouter({ registry, resources, hostMode, isActive, home }) {
  const notice = registry.notice
  const hasView = view => hostMode.catalog.plugins.some(p => p.views.includes(view) && isActive(p.id))
  const embedded = VIEWS.some(hasView)
  if (!home && !embedded) return
  function route(path, handler) {
    registry.track(registry.routes.register({ path, handler(request, response) {
      if (!['GET', 'HEAD'].includes(request.method)) return sendJson(response, 405, { ok: false })
      return handler(request, response)
    } }))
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
  if (embedded) route(DESKTOP.routes.runtime, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    response.end(readFileSync(join(root, 'app/dsh/ui/runtime.js')))
  })
  route(DESKTOP.routes.page, (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const view = url.searchParams.get('view')
    if (view ? !VIEWS.includes(view) || !hasView(view) : !home) {
      return sendJson(response, 404, { ok: false, error: 'unknown view' })
    }
    let html
    if (!view) html = home.render()
    else if (view === 'abs') html = absPageHtml({ notice, hostMode, routes: ROUTES, actionViews: ABS_ACTION_VIEWS })
    else html = embeddedPageHtml({ view, stateBridge, notice, hostMode, resources: clientResources(),
      templateHtml: readFileSync(join(root, 'app/dsh/ui/original.html'), 'utf8') })
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(html)
  })
}

export function connectionPlugin({ resources, hostMode, route, notice, kind, signal, onChange }) {
  const back = hostMode.catalog.plugins.some(p => p.id === 'desktop.home' && p.status === 'active') ? DESKTOP.routes.page : DESKTOP.routes.plugins
  const connections = createConnectionHandler({
    [kind === 'models' ? 'modelsFile' : 'mcpFile']: resources.paths[kind],
    readOnly: hostMode.readOnly, signal,
    desktopMcp: kind === 'mcp' ? {
      workActive: () => hostMode.catalog.active.includes('work.mcp'),
      changed: onChange,
      native: async () => (await import('../work/mcp.js')).nativeServices(),
    } : undefined,
    renderPage(pageKind) {
      if (pageKind === 'mcp') {
        return renderDesktopDocument({ activeId: pageKind, title: '外部 MCP', notice, hostMode,
          headExtra: '<style>' + readFileSync(join(here, '../ui/mcp-panel.css'), 'utf8') + '</style>',
          bodyHtml: '<main id="mcpPage"></main>',
          tailHtml: `<script>(${mountMcpPanel})(document.getElementById('mcpPage'), (${petMcpRequest})(${JSON.stringify(mcpRoutes)}))()</script>`,
        })
      }
      const { title, headStyle, mainHtml, tailHtml } = connectionPageParts({ kind: pageKind, back })
      const headExtra = `${headStyle}\n<style>main { width: min(1040px, 100%); margin: 0 auto; padding: 24px 28px 60px; } @media (max-width: 640px) { main { padding: 18px 16px 48px; } }</style>`
      return renderDesktopDocument({ activeId: pageKind, title, notice, hostMode, headExtra, bodyHtml: mainHtml, tailHtml })
    },
  })
  route(ROUTES[kind], (request, response) => {
    if (kind === 'mcp' && (loopbackRejection(request) || request.headers?.origin === 'null' ||
      (request.headers?.origin && new URL(request.headers.origin).host !== request.headers.host))) {
      return sendJson(response, 403, { ok: false, error: '拒绝跨站访问' })
    }
    if (hostMode.readOnly && !['GET', 'HEAD'].includes(request.method)) {
      return sendJson(response, 409, { ok: false, error: 'HOSTED_BY_DSH', reason: hostMode.reason })
    }
    return connections(request, response)
  }, 'prefix')
}

export function diaryPlugin({ resources, hostMode, runtime, route }) {
  const diary = createDiaryModule({ resources })
  if (!hostMode.readOnly) runtime.tools.register(diary.tool, { when: () => resources.getConfig().diary?.enabled !== false })
  route(ROUTES.diary, async (request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) return sendJson(response, 405, { ok: false })
    const result = await handleDiaryRequest({ service: diary.service, url: request.url })
    sendJson(response, result.status, result.body)
  })
  return diary
}

export function eventsPlugin({ resources, hostMode, runtime, route, track, logger, isActive }) {
  if (!hostMode.readOnly && resources.getConfig().eventEngine?.enabled) {
    return installEvents(runtime, { resources, hostMode, logger, isActive })
  }
  let db = null
  if (existsSync(resources.paths.events)) {
    db = openEventDatabase(resources.paths.events, { readOnly: true })
    track(() => db.close())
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
  route(ROUTES.events, (request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) return sendJson(response, 405, { ok: false })
    const result = handleEventsRequest({ engine: events, headers: request.headers, url: request.url })
    sendJson(response, result.status, result.body)
  })
}

export async function socialPlugin({ resources, hostMode, runtime, route, track }) {
  if (hostMode.readOnly) {
    route(ROUTES.social, createReadOnlySocialHandler({ paths: resources.paths }))
    return
  }
  const peers = await createPeerBindings({ file: resources.paths.socialPeerBindings, syncDirectory: platform.syncDirectory })
  track(() => peers.close?.())
  const social = await createSocialService({
    paths: resources.paths, limits: resources.spec.SOCIAL.limits, peers, syncDirectory: platform.syncDirectory,
  })
  track(() => social.close())
  const tools = await installSocialTools(runtime, { resources, hostMode, social, peers })
  track(() => tools?.close?.())
  route(ROUTES.social, createSocialHttpHandler({
    service: social, bridge: tools?.bridge, pump: tools?.pump, maxBodyBytes: resources.limits.jsonBodyBytes,
  }))
  return { social, bridge: tools?.bridge, pump: tools?.pump }
}

export async function absPlugin({ resources, hostMode, runtime, route, track, ready }) {
  const maxBodyBytes = resources.limits.jsonBodyBytes
  if (hostMode.readOnly) {
    const handlers = createReadOnlyAbsHandlers({ resources, DatabaseSync, maxBodyBytes })
    route(ROUTES.abs, handlers.absHandler)
    route(ROUTES.absActivities, handlers.absActivitiesHandler)
    return
  }
  const store = await createAbsStore({ directory: resources.paths.abs, syncDirectory: platform.syncDirectory })
  let service
  track(() => service ? undefined : store.close())
  const activityStore = createAbsActivityRepository({ dbPath: resources.paths.absActivityDatabase, DatabaseSync })
  track(() => service ? undefined : activityStore.close())
  const host = createDesktopAbsHost({ chat: runtime, resources })
  runtime.on('owner/message', () => host.recordOwnerMessage())
  service = await createAbsService({ store, activityStore, host, getConfig: () => resources.getConfig().abs })
  let closed = false
  track(async () => {
    closed = true
    await service.flush()
    await service.close()
  })
  route(ROUTES.abs, createAbsHttpHandler({ service, resources, maxBodyBytes }))
  route(ROUTES.absActivities, createAbsActivitiesHttpHandler({ service, maxBodyBytes }))
  return { service, ready: ready.then(() => { if (!closed) service.start() }) }
}
