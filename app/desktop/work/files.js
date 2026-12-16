/** The only route from a live CLI request to a selected project. No shell or file URLs. */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { validateProject } from './project.js'
import { changePreview } from './algorithms/change.js'

const limits = DESKTOP.work
const helper = fileURLToPath(new URL('../../macos/.build/ChonkyFishPet.app/Contents/MacOS/' + DESKTOP.files.workFiles, import.meta.url))
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const forbidden = /^(?:\.|node_modules$|vendor$|credentials?([._-]|$)|secrets?([._-]|$)|auth\.json$|id_(rsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|keystore|mobileprovision|env|command|app)$)/i

function allowed(path) {
  return typeof path === 'string' && path.length <= limits.maxPathChars && path.isWellFormed() &&
    !/[\x00-\x1f\x7f-\x9f\\:\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(path) &&
    path.split('/').every(part => part && !forbidden.test(part))
}

function validText(text) {
  return typeof text === 'string' && text.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text) &&
    Buffer.byteLength(text) <= limits.maxFileBytes
}

export function projectTools({ project, policy, approve, onEvent, executable = helper }) {
  function access(operation, path, input) {
    validateProject(project, policy)
    const args = [operation, project.path, project.device, project.inode, path, String(limits.maxFileBytes), String(limits.maxEntries)]
    const result = spawnSync(executable, args, {
      env: {}, cwd: '/', input, maxBuffer: limits.maxFrameBytes, timeout: limits.fileHelperTimeoutMs,
    })
    if (result.status === 2) throw Object.assign(new Error(), { code: 'ENOENT' })
    if (result.error?.code === 'ETIMEDOUT') throw new Error('文件助手响应超时。')
    if (result.status !== 0) throw new Error()
    return decoder.decode(result.stdout)
  }

  return async (name, { path, oldText, newText }, signal) => {
    signal.throwIfAborted()
    if (!allowed(path) && !(path === '.' && name === 'list')) throw new Error()
    if (name === 'list') {
      const entries = JSON.parse(access('list', path)).filter(entry => allowed(entry.replace(/\/$/, '')))
      return JSON.stringify(entries)
    }
    if (name !== 'read' && name !== 'edit') throw new Error()
    let before, creating = false
    try { before = access('read', path) }
    catch (error) {
      if (error.code !== 'ENOENT' || name !== 'edit' || oldText !== '') throw error
      creating = true
      before = ''
    }
    if (!validText(before)) throw new Error()
    if (name === 'read') return before
    if (!validText(oldText) || !validText(newText) || !creating && !oldText) throw new Error()
    const index = before.indexOf(oldText)
    if (index < 0 || index !== before.lastIndexOf(oldText)) throw new Error()
    const after = before.slice(0, index) + newText + before.slice(index + oldText.length)
    if (after === before || !validText(after)) throw new Error()
    const detail = changePreview(path, before, after, creating)
    if (detail.length > limits.maxApprovalChars) throw new Error()
    const option = await approve({
      title: creating ? '新建文件' : '修改文件', detail,
      options: [{ id: 'deny', label: '拒绝' }, { id: 'allow', label: '允许本次' }],
    })
    signal.throwIfAborted()
    if (option !== 'allow') throw new Error()
    // Native helper repeats identity and content checks after the user's decision.
    access(creating ? 'create' : 'replace', path, Buffer.byteLength(before) + '\n' + before + after)
    onEvent({ type: 'diff', text: detail, applied: true })
    return 'Applied the reviewed change.'
  }
}
