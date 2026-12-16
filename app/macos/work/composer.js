import { decodeDraft, encodeDraft } from '../../desktop/work/algorithms/composer.js'
import { responseReference, responseLabel } from './algorithms/response.js'
import { createDictation } from './dictation.js'
import { attachmentStrip, createIntake } from './composer-files.js'
import { createComposerMenu } from './composer-menu.js'

const get = id => document.getElementById(id)

export function createComposer(workspace, { refresh, fit, submit, newSession, reveal }) {
  const editor = get('draft'), strip = get('attachedFiles'), send = get('send')
  const pick = get('attach'), button = get('dictate'), status = get('composerNotice')
  const { workAttachments: attachments, workDictation: voice } = window.webkit?.messageHandlers || {}
  const limit = editor.maxLength
  const banner = get('replyBanner')
  let owner = '', files = [], replyTo, key = ''
  function notice(text, error = false) {
    status.hidden = !text
    status.classList.toggle('problem', error)
    status.textContent = text
  }
  function change(text, next, reply = replyTo) {
    const draft = encodeDraft(text, next, reply)
    if (draft.length > limit) { notice('草稿过长，请精简文字或减少附件。', true); return false }
    if (editor.value !== text) {
      const cursor = editor.selectionStart
      editor.value = text
      editor.setSelectionRange(cursor, cursor)
      fit()
    }
    workspace.editDraft(draft)
    return true
  }
  function setReply(reference) {
    const view = workspace.view()
    if (!view.ready || view.sending || view.thread?.approvals?.length && reference) {
      return notice('请等到连接恢复或当前确认结束后再回复。', true)
    }
    notice('')
    if (change(editor.value, files, reference)) editor.focus({ preventScroll: true })
  }
  get('cancelReply').onclick = () => setReply(null)
  get('replySource').onclick = () => replyTo && reveal(replyTo)
  function add(incoming, start, end) {
    const merged = new Map(files.map(file => [file.path, file]))
    for (const file of incoming) merged.set(file.path, file)
    if (merged.size > __WORK_COMPOSER__.maxFiles) return notice('每条消息最多添加 ' + __WORK_COMPOSER__.maxFiles + ' 个附件。', true)
    const replacement = start == null ? '' : incoming[0].mention + ' '
    const text = start == null ? editor.value : editor.value.slice(0, start) + replacement + editor.value.slice(end)
    if (!change(text, [...merged.values()])) return
    if (start != null) editor.setSelectionRange(start + replacement.length, start + replacement.length)
    editor.focus({ preventScroll: true })
    return true
  }
  function remove(file) {
    notice('')
    // Keep longer mentions and unrelated text (e.g. an email) untouched.
    const text = file.mention ? editor.value.replaceAll(file.mention, (match, index, source) =>
      (index && !/\s/.test(source[index - 1])) || /[\p{L}\p{N}._/-]/u.test(source[index + match.length] || '') ? match : ''
    ) : editor.value
    change(text, files.filter(item => item.path !== file.path))
    editor.focus({ preventScroll: true })
  }
  const intake = createIntake(attachments, { box: get('draftBox'), pick, refresh, add, notice, current: () => files })
  const speech = createDictation(voice, { editor, button, refresh, notice, submit, workspace })
  const menu = createComposerMenu({ editor, menu: get('composerMenu'), attachments, voice, workspace, add, notice, newSession })

  function render(view) {
    const next = JSON.stringify([view.project?.id, view.thread?.id, view.editing?.id])
    if (next !== owner || view.disconnected) {
      owner = next
      menu.close()
      intake.reset?.()
      notice('')
      if (speech.phase) speech.cancel()
    }
    const decoded = decodeDraft(view.draft)
    const fingerprint = JSON.stringify([decoded.files, decoded.replyTo])
    if (key !== fingerprint) {
      key = fingerprint
      files = decoded.files
      replyTo = decoded.replyTo
      editor.maxLength = limit - encodeDraft('', files, replyTo).length
      banner.hidden = !replyTo
      banner.querySelector('strong').textContent = replyTo?.agents.length ? '正在回复 ' + replyTo.agents.join('、') : '正在回复'
      get('replySource').textContent = replyTo ? responseLabel(replyTo) : ''
      get('replySource').dataset.linkTooltip = replyTo?.text || ''
      attachmentStrip(strip, files, remove)
    }
    if (attachments && !view.editing && !view.running) editor.placeholder = '想问什么都可以。@ 引用文件，$ 使用技能，/ 输入命令'
    const blocked = !view.thread || !view.ready || view.sending || intake.busy
    pick.disabled = Boolean(blocked || speech.phase)
    button.disabled = Boolean(blocked || (speech.phase && speech.phase !== 'recording'))
    if (files.length && !attachments) notice('附件插件已关闭。请移除附件或重新启用插件。', true)
    if (speech.phase === 'recording') {
      send.hidden = false
      send.disabled = view.busy
      send.title = '转写后发送（Enter）'
    } else if (intake.busy || speech.phase || (files.length && !attachments)) send.disabled = true
  }
  return {
    render,
    reply(message, root) {
      const thread = workspace.view().thread
      if (thread?.messages.some(item => item.id === message.id)) setReply(responseReference(root, message, thread.messages))
    },
    text: draft => decodeDraft(draft).text,
    input(event) {
      if (!speech.phase && !intake.busy) notice('')
      const text = editor.value.replaceAll('\x1e', '')
      change(text, files.filter(file => !file.mention || text.includes(file.mention)))
      if (!event.isComposing) menu.update()
    },
    submit(alternate) {
      if (speech.phase) return speech.stop(true, alternate)
      if (!intake.busy && (!files.length || attachments)) {
        menu.close()
        submit(alternate)
      }
    },
  }
}
