/**
 * 桌面版配置接口（ROUTES.config）：
 * 对齐 app/dsh/host/index.js 的 `chonkyfish: config route` 语义。
 * 只读模式（hostMode.readOnly）下仅允许 GET/HEAD，写入返回 409。
 */

function replyJson(response, status, body, head = false) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(head ? undefined : JSON.stringify(body))
}

function readJsonBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (chunks.length === 0) {
        resolve(null)
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    request.on('error', () => resolve(null))
  })
}

export function install(runtime, context) {
  const { resources, hostMode } = context
  const { routes, limits } = resources
  const readOnly = Boolean(hostMode?.readOnly || runtime.readOnly)

  const dispose = runtime.routes.register({
    kind: 'exact',
    path: routes.config,
    handler: (request, response) => {
      if (resources.isMigrationBusy?.()) {
        replyJson(response, 409, { ok: false, error: { code: 'MIGRATION_BUSY' } })
        return
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        replyJson(response, 200, {
          ok: true,
          ...(readOnly ? { readOnly: true } : {}),
          home: resources.home,
          paths: resources.paths,
          routes,
          config: resources.getConfig(),
          configRevision: resources.configRevision(),
        }, request.method === 'HEAD')
        return
      }
      if (request.method !== 'PUT' && request.method !== 'POST') {
        replyJson(response, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      if (readOnly) {
        replyJson(response, 409, {
          ok: false,
          error: 'CONFIG_HOSTED_BY_DSH',
          reason: hostMode?.reason || 'DSH 正在运行并托管配置',
        })
        return
      }
      return readJsonBody(request, limits.jsonBodyBytes).then(patch => {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          replyJson(response, 400, { ok: false, error: 'invalid-config' })
          return null
        }
        const expectedRevision = request.headers['x-config-revision']
        if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedRevision))) {
          replyJson(response, 400, { ok: false, error: { code: 'CONFIG_REVISION_INVALID' } })
          return null
        }
        return resources.updateConfig(patch, { expectedRevision }).then(config => {
          replyJson(response, 200, { ok: true, config, configRevision: resources.configRevision() })
        })
      }).catch(error => {
        if (error?.status === 413) {
          replyJson(response, 413, { ok: false, error: 'body-too-large' })
        } else if (error?.code === 'MIGRATION_BUSY') {
          replyJson(response, 409, { ok: false, error: { code: 'MIGRATION_BUSY' } })
        } else if (error?.code === 'STALE_TARGET') {
          replyJson(response, 409, { ok: false, error: { code: 'STALE_TARGET', outcome: 'not_applied' } })
        } else if (error?.code === 'VOICE_CONFIG_UNSUPPORTED') {
          replyJson(response, 409, { ok: false, error: { code: 'VOICE_CONFIG_UNSUPPORTED', outcome: 'not_applied' } })
        } else {
          replyJson(response, 500, { ok: false, error: String((error && error.message) || error) })
        }
      })
    },
  })

  return { close: dispose }
}
