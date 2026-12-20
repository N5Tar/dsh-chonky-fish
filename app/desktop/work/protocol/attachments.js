import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { decodeDraft, issuePrompt, promptText, fileName } from '../algorithms/composer.js'
import { ProtocolError } from './rpc.js'

// ACP has no localImage type. Keep the path when the provider lacks image
// support, the file changed, or inlining would exhaust the JSON frame.
function inlineImage(path, budget) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || !stat.size || stat.size > budget) return
    const bytes = Buffer.alloc(stat.size)
    if (readSync(fd, bytes) !== bytes.length) return
    const signature = bytes.subarray(0, 12).toString('hex')
    const mimeType = signature.startsWith('89504e470d0a1a0a') ? 'image/png'
      : signature.startsWith('ffd8ff') ? 'image/jpeg'
      : signature.startsWith('52494646') && signature.endsWith('57454250') ? 'image/webp'
      : signature.startsWith('47494638') ? 'image/gif' : null
    if (mimeType) return { type: 'image', mimeType, data: bytes.toString('base64') }
  } catch { /* The CLI can report inaccessible local paths. */ }
  finally { if (fd !== undefined) closeSync(fd) }
}

export function promptBlocks(draft, provider, { attachments = true, images = false, readReply, issueTool, checkIssue, issueSnapshot } = {}) {
  const { files, issue, invalidIssue } = decodeDraft(draft)
  if (invalidIssue) throw new ProtocolError('议题引用已失效，请重新选择。')
  if (files.length && (!attachments || files.length > DESKTOP.work.composer.maxFiles)) {
    throw new ProtocolError('请检查工作台附件插件和附件数量。')
  }
  const text = promptText(draft, readReply)
  const blocks = []
  if (text) blocks.push({ type: 'text', text })
  if (issue) {
    if (!issueTool && !issueSnapshot) throw new ProtocolError('议题查询工具不可用，本次引用未发送。')
    try { checkIssue(issue.id) } catch { throw new ProtocolError('议题已失效或插件已停用，本次引用未发送。') }
    blocks.push({ type: 'text', text: issueSnapshot ? issueSnapshot(issue.id) : issuePrompt(issue.id) })
  }
  let budget = DESKTOP.work.composer.maxInlineImageBytes
  for (const file of files) {
    const { path, kind } = file
    if (provider === 'codex' && kind === 'skill') blocks.push({ type: 'skill', name: fileName(file), path })
    if (kind !== 'image') continue
    if (provider === 'codex') blocks.push({ type: 'localImage', path })
    else if (images && budget > 0) {
      const image = inlineImage(path, budget)
      if (!image) continue
      budget -= Buffer.byteLength(image.data, 'base64')
      blocks.push(image)
    }
  }
  return blocks
}
