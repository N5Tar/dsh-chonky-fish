/**
 * 桌面版功能模块装配。每个模块都装到 fish-runtime 上：
 *   - 能复用 DSH 适配器里宿主无关部分的，用 runtime.shim() 当 ctx 原样装；
 *   - 依赖 DSH Agent / 会话事件的，用 app/desktop/modules/<name>.js 的桌面实现。
 *
 * 与 DSH 共用数据目录且 DSH 正在运行（readOnly）时，后台循环和会写数据的工具都不装，
 * 只保留只读查看路由，避免双写。
 */
import { platform } from '../../shared/platform/index.js'
import { createScheduleRepository } from '../../shared/storage/schedule/repository.js'
import { createScheduleService } from '../../../core/modules/schedule/index.js'
import { installSchedule } from '../../dsh/adapters/schedule/index.js'
import { handleScheduleRequest } from '../../dsh/adapters/schedule/http.js'
import { installSkills } from '../../dsh/adapters/skills/index.js'
import { handleSkillsRequest } from '../../dsh/adapters/skills/http.js'
import { createSkillService } from '../../../core/modules/skills/core.js'
import { createSkillFileStorage } from '../../shared/storage/skills-file.js'
import { SKILL_LIMITS } from '../../../core/contracts/spec.js'
import { installPerception } from '../../dsh/adapters/perception/index.js'
import { installMigration } from '../../dsh/adapters/migration/index.js'
import { createDiaryModule } from '../../../core/modules/diary/index.js'

function replyJson(response, status, body, head = false) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(head ? undefined : JSON.stringify(body))
}

/** 只读模式下的日程查看：读文件，不起扫描器、不注册工具。 */
function installScheduleReadOnly(runtime, { resources }) {
  const repository = createScheduleRepository({
    path: resources.paths.schedule,
    syncDirectory: platform.syncDirectory,
    withMigrationRead: resources.withMigrationRead,
    withMigrationWrite: resources.withMigrationWrite,
  })
  const service = createScheduleService({ repository, warn: () => {} })
  return runtime.routes.register({
    kind: 'exact',
    path: resources.routes.schedule,
    handler: (request, response) => {
      void handleScheduleRequest({ service, method: request.method }).then(result => {
        replyJson(response, result.status, { ...result.body, readOnly: true }, request.method === 'HEAD')
      })
    },
  })
}

/** 只读模式下的技能查看：读文件，不注册工具、拒绝导入写入。 */
function installSkillsReadOnly(runtime, { resources }) {
  const storage = createSkillFileStorage({
    directory: resources.paths.skills,
    maxFileBytes: SKILL_LIMITS.maxFileBytes,
    isMigrationBusy: resources.isMigrationBusy || (() => false),
    withMigrationWrite: resources.withMigrationWrite || (operation => operation()),
    withMigrationRead: resources.withMigrationRead || (operation => operation()),
  })
  const service = createSkillService({ storage })
  return runtime.routes.register({
    kind: 'exact',
    path: resources.routes.skills,
    handler: (request, response) => {
      if (request.method === 'POST') {
        replyJson(response, 409, { ok: false, error: { code: 'SKILLS_HOSTED_BY_DSH', message: 'DSH 正在运行，桌面端当前为只读观察。' } })
        return
      }
      void handleSkillsRequest({
        service,
        url: request.url,
        method: request.method,
        headers: request.headers,
        enabled: resources.getConfig().skills?.enabled !== false,
      }).then(result => {
        replyJson(response, result.status, { ...result.body, readOnly: true }, request.method === 'HEAD')
      })
    },
  })
}

/**
 * 可选模块：文件存在就装，不存在就跳过。每个模块导出
 *   install(runtime, context) => ({ close?, ...api }) | void
 */
const OPTIONAL_MODULES = [
  'builtin-tools',
  'mcp-tools',
  'proactive',
  'memory',
  'events',
  'config',
  'preferences',
  'hello',
  'voice',
  'tasks',
  'social-tools',
  'pages',
]

/**
 * @param {import('../fish-runtime.js').createFishRuntime extends (...a: any) => infer R ? R : never} runtime
 * @param {{ resources: any, desktopResources: any, hostMode: any, desktopDir: string, ready?: Promise<unknown>, social?: any, events?: any, absHost?: any, logger?: any }} context
 */
export async function installDesktopModules(runtime, context) {
  const { resources, desktopResources, hostMode, ready = Promise.resolve() } = context
  const ctx = runtime.shim()
  const installed = {}
  const warn = (...args) => { try { context.logger?.warn?.(...args) } catch { /* best effort */ } }
  let resolveModulesReady
  const modulesReady = new Promise(resolve => { resolveModulesReady = resolve })
  const bootReady = Promise.resolve(ready).then(() => modulesReady)

  // 日记：读由 page-server 的只读路由负责；这里只给鱼鱼写日记的工具。
  if (!hostMode.readOnly) {
    try {
      const diary = createDiaryModule({ resources })
      runtime.track(runtime.tools.register(diary.tool, { when: () => resources.getConfig().diary?.enabled !== false }))
      installed.diary = diary
    } catch (error) { warn('[desktop] 日记工具装配失败', error) }
  }

  // 日程：工具 + 到点投递 + 查看路由。投递走桌面会话（runtime.deliver）。
  try {
    if (hostMode.readOnly) {
      runtime.track(installScheduleReadOnly(runtime, { resources }))
    } else {
      const schedule = installSchedule(ctx, {
        resources: desktopResources,
        deliverer: { deliver: (sessionId, text, options) => runtime.deliver(sessionId, text, options) },
        ready: bootReady,
      })
      runtime.track(() => schedule.close())
      installed.schedule = schedule
    }
  } catch (error) { warn('[desktop] 日程装配失败', error) }

  // 技能：工具 + /chonkyfish/skills。
  if (hostMode.readOnly) {
    try {
      runtime.track(installSkillsReadOnly(runtime, { resources }))
    } catch (error) { warn('[desktop] 只读技能路由装配失败', error) }
  } else {
    try {
      const skills = installSkills(ctx, { resources, ready: bootReady })
      runtime.track(() => skills?.close?.())
      installed.skills = skills
    } catch (error) { warn('[desktop] 技能装配失败', error) }

    // 感知：本机采集 + /chonkyfish/perception + perception_get_owner_state。
    try {
      const perception = installPerception(ctx, { resources, ready: bootReady })
      runtime.track(() => perception?.close?.())
      installed.perception = perception
    } catch (error) { warn('[desktop] 感知装配失败', error) }

    // 导入导出：/chonkyfish/migration/*。
    try {
      const migration = installMigration(ctx, {
        resources,
        ready: bootReady,
        pluginVersion: context.pluginVersion || '0.0.0',
        beforePublish: async () => {
          const service = installed.perception?.getService?.()
          if (service) await service.suspendForMigration()
        },
        onExclusive: value => { resources.setMigrationMaintenance?.(value) },
        onCommitted: async () => { installed.perception?.getService?.()?.adoptImportedPreference?.() },
      })
      runtime.track(() => migration.close())
      installed.migration = migration
    } catch (error) { warn('[desktop] 导入导出装配失败', error) }
  }

  try {
    for (const name of OPTIONAL_MODULES) {
      let mod
      try {
        mod = await import(`./${name}.js`)
      } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message || '').includes(`${name}.js`)) continue
        warn(`[desktop] 模块 ${name} 加载失败`, error)
        continue
      }
      if (typeof mod.install !== 'function') continue
      try {
        const api = await mod.install(runtime, { ...context, ctx, installed })
        if (api && typeof api.close === 'function') runtime.track(() => api.close())
        installed[name] = api || {}
      } catch (error) {
        warn(`[desktop] 模块 ${name} 装配失败`, error)
      }
    }
  } finally {
    resolveModulesReady()
  }
  return installed
}
