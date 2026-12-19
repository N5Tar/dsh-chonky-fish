/** 复用已有的服务适配器。只读分支只注册查询，不装工具和后台任务。 */
import { platform } from '../../shared/platform/index.js'
import { createScheduleRepository } from '../../shared/storage/schedule/repository.js'
import { createScheduleService } from '../../../core/modules/schedule/index.js'
import { installSchedule } from '../../shared/adapters/schedule/index.js'
import { handleScheduleRequest } from '../../shared/adapters/schedule/http.js'
import { installSkills } from '../../shared/adapters/skills/index.js'
import { handleSkillsRequest } from '../../shared/adapters/skills/http.js'
import { createSkillService } from '../../../core/modules/skills/core.js'
import { createSkillFileStorage } from '../../shared/storage/skills-file.js'
import { SKILL_LIMITS } from '../../../core/contracts/spec.js'
import { installPerception } from '../../shared/adapters/perception/index.js'
import { installMigration } from '../../shared/adapters/migration/index.js'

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
      return handleScheduleRequest({ service, method: request.method }).then(result => {
        replyJson(response, result.status, { ...result.body, readOnly: true }, request.method === 'HEAD')
      })
    },
  })
}

/** 只读模式下的技能查看：读文件，不注册工具、拒绝导入写入。 */
function installSkillsReadOnly(runtime, { resources }) {
  const storage = createSkillFileStorage({
    directory: resources.paths.skills,
    readOnly: true,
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
      return handleSkillsRequest({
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


export function schedulePlugin({ runtime, hostMode, ctx, resources, desktopResources, ready, getActiveSessionId }) {
  if (hostMode.readOnly) {
    installScheduleReadOnly(runtime, { resources })
    return
  }
  return installSchedule(ctx, {
    resources: desktopResources,
    getActiveSessionId,
    deliverer: runtime.deliver && getActiveSessionId ? { deliver: runtime.deliver } : null,
    ready,
  })
}

export function skillsPlugin({ runtime, hostMode, ctx, resources, ready }) {
  if (hostMode.readOnly) {
    installSkillsReadOnly(runtime, { resources })
    return
  }
  return installSkills(ctx, { resources, ready })
}

export function perceptionPlugin({ ctx, resources, ready }) {
  return installPerception(ctx, { resources, ready })
}

export function migrationPlugin({ ctx, resources, ready, pluginVersion, perception }) {
  return installMigration(ctx, {
    resources, ready, pluginVersion,
    beforeExclusive: () => resources.waitForMigrationAccesses(),
    beforePublish: async () => {
      const service = perception?.getService?.()
      if (service) await service.suspendForMigration()
    },
    onExclusive: value => resources.setMigrationMaintenance(value),
    onCommitted: async () => { perception?.getService?.()?.adoptImportedPreference?.() },
  })
}
