/**
 * 桌面端私有偏好模块（DESKTOP.routes.preferences）。
 * 落在桌面自有目录（preferences.json），独立于与 DSH 共享的 config.json，
 * 因此在 DSH 只读观察模式下仍可调整桌面本机运行偏好（如防系统空闲休眠）。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DESKTOP, LIMITS } from '../../../core/contracts/spec.js'

function replyJson(response, status, body, head = false, extraHeaders = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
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
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400, code: 'INVALID_JSON' }))
      }
    })
    request.on('error', reject)
  })
}

export function readDesktopPreferences(file) {
  const defaults = { ...DESKTOP.preferences }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (typeof raw.preventIdleSleep === 'boolean') defaults.preventIdleSleep = raw.preventIdleSleep
    }
  } catch { /* missing or broken: use defaults */ }
  return defaults
}

function writeDesktopPreferences(file, next) {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(next) + '\n')
  renameSync(temporary, file)
  return next
}

export function install(runtime, context = {}) {
  const desktopDir = context.desktopDir
  if (!desktopDir) return { get: () => ({ ...DESKTOP.preferences }), close() {} }

  const preferencesFile = join(desktopDir, DESKTOP.files.preferences)
  const maxBodyBytes = context.resources?.limits?.jsonBodyBytes || LIMITS.jsonBodyBytes
  const onPreferenceChange = context.onPreferenceChange
  let current = readDesktopPreferences(preferencesFile)

  const dispose = runtime.routes.register({
    kind: 'exact',
    path: DESKTOP.routes.preferences,
    handler: async (request, response) => {
      if (request.method === 'GET' || request.method === 'HEAD') {
        current = readDesktopPreferences(preferencesFile)
        replyJson(response, 200, { ok: true, preferences: current }, request.method === 'HEAD')
        return
      }
      if (request.method !== 'PUT' && request.method !== 'POST') {
        replyJson(response, 405, { ok: false, error: 'method-not-allowed' }, false, { allow: 'GET, HEAD, PUT, POST' })
        return
      }
      let payload
      try {
        payload = await readJsonBody(request, maxBodyBytes)
      } catch (error) {
        if (error?.status === 413) {
          replyJson(response, 413, { ok: false, error: 'body-too-large' })
          return
        }
        replyJson(response, 400, { ok: false, error: 'invalid-json' })
        return
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.preventIdleSleep !== 'boolean') {
        replyJson(response, 400, { ok: false, error: 'invalid-preferences' })
        return
      }
      current = writeDesktopPreferences(preferencesFile, {
        ...readDesktopPreferences(preferencesFile),
        preventIdleSleep: payload.preventIdleSleep,
      })
      try { onPreferenceChange?.(current) } catch { /* best effort */ }
      replyJson(response, 200, { ok: true, preferences: current })
    },
  })

  return {
    get: () => ({ ...current }),
    close: dispose,
  }
}
