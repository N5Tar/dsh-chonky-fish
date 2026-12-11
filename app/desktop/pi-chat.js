/**
 * 交给现有页面的 chat 对象。方法与 DSH 的 createFishChat 对页面暴露的一致。
 * 模型调用只走 Pi；页面本身不改。
 */
import { createPiHost, FULL_ACCESS_NOTICE } from './pi-host.js'

function timeNow() {
  try {
    return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  } catch {
    return ''
  }
}

function missingPi(error) {
  const message = String(error && error.message || '')
  return error?.code === 'ENOENT' || /ENOENT|not found/i.test(message)
}

export function createPiChat({
  sendTurn,
  host,
  notice,
  personaContext,
  sessionDir,
  command,
  spawnImpl,
} = {}) {
  const driver = sendTurn
    ? { send: sendTurn, notice: notice || FULL_ACCESS_NOTICE }
    : (host || createPiHost({ personaContext, sessionDir, command, spawnImpl }))
  let messages = []
  let running = false
  let status = { phase: 'connecting', error: null }
  const listeners = new Set()
  function emit() {
    for (const listener of listeners) {
      try { listener() } catch { /* a page listener must not stop the driver */ }
    }
  }
  return {
    notice: driver.notice || FULL_ACCESS_NOTICE,
    ensure() {
      status = { phase: 'ready', error: null }
      emit()
      return Promise.resolve()
    },
    send(text) {
      running = true
      messages = [...messages, { role: 'user', text, time: timeNow() }]
      emit()
      return Promise.resolve()
        .then(() => driver.send(text))
        .then(result => {
          running = false
          messages = [...messages, { role: 'fish', text: result.text, time: timeNow() }]
          status = { phase: 'ready', error: null }
          emit()
        })
        .catch(error => {
          running = false
          const message = missingPi(error) ? 'Pi 没找到' : (error && error.message) || 'Pi 没找到'
          status = { phase: 'error', error: { message } }
          messages = [...messages, { role: 'fish', text: message, time: timeNow() }]
          emit()
        })
    },
    getMessages() {
      return messages.map(message => ({ ...message }))
    },
    isRunning() {
      return running
    },
    getStatus() {
      return { phase: status.phase, error: status.error }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset() {
      messages = []
      running = false
      status = { phase: 'ready', error: null }
      emit()
      return Promise.resolve()
    },
    getSessionId() {
      return 'desktop'
    },
    reportActiveSession() {},
  }
}
