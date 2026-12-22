import { decodeDraft, encodeDraft } from '../../work/algorithms/composer.js'
import { currentLocale, t } from '../i18n.js'
import { responseReference, responseLabel, moveCitations, replaceDraftText } from './algorithms/response.js'
import { createDictation } from './dictation.js'
import { attachmentStrip, createIntake } from './composer-files.js'
import { createComposerMenu } from './composer-menu.js'
import { issueReference } from './composer-issue.js'
import { citationEditor } from './citation-editor.js'

const get = id => document.getElementById(id)

export function createComposer(workspace, { refresh, fit, submit: sendDraft, newSession, reveal }) {
  const editor = get('draft'), strip = get('attachedFiles'), send = get('send')
  const pick = get('attach'), button = get('dictate'), status = get('composerNotice')
  const { workAttachments: attachments, workDictation: voice } = window.webkit?.messageHandlers || {}
  const limit = editor.maxLength
  const banner = get('replyBanner')
  let owner = '', files = [], replyTo, citations, issue, key = ''
  function notice(text, error = false) {
    status.hidden = !text
    status.classList.toggle('problem', error)
    status.textContent = text
  }
  function change(text, next, reply = replyTo, refs = citations, reference = issue) {
    const draft = encodeDraft(text, next, reply, refs, reference)
    if (draft.length > limit) {
      // The open comment editor owns its validation message, including dismissal.
      if (get('citationComment').hidden) notice(t('composer.draftTooLong'), true)
      return false
    }
    if (editor.value !== text) {
      const cursor = editor.selectionStart
      editor.value = text
      if (!editor.classList.contains('citation-backing')) editor.setSelectionRange(cursor, cursor)
      fit()
    }
    workspace.editDraft(draft)
    return true
  }
  function setReply(reference) {
    const view = workspace.view()
    if (!view.ready || view.sending || view.thread?.approvals?.length && reference) {
      return notice(t('composer.replyBlocked'), true)
    }
    notice('')
    if (change(editor.value, files, reference)) rich.focus()
  }
  get('cancelReply').onclick = () => setReply(null)
  get('replySource').onclick = () => replyTo && reveal(replyTo)
  function citeIssue(item, start, end) {
    const current = workspace.view().state.issues?.find(row => row.id === item.id)
    if (!current) return notice(t('composer.issueUnavailable'), true)
    const text = editor.value.slice(0, start) + editor.value.slice(end)
    const refs = moveCitations(citations, start, end, 0)
    if (change(text, files, replyTo, refs, { id: current.id, title: current.title })) rich.focus(start)
  }
  const reference = issueReference(workspace, editor, () => {
    if (change(editor.value, files, replyTo, citations, null)) rich.focus()
  })
  function add(incoming, start, end) {
    const merged = new Map(files.map(file => [file.path, file]))
    for (const file of incoming) merged.set(file.path, file)
    if (merged.size > __WORK_COMPOSER__.maxFiles) return notice(t('composer.maxFiles', { max: __WORK_COMPOSER__.maxFiles }), true)
    const replacement = start == null ? '' : incoming[0].mention + ' '
    const text = start == null ? editor.value : editor.value.slice(0, start) + replacement + editor.value.slice(end)
    const refs = start == null ? citations : moveCitations(citations, start, end, replacement.length)
    if (!change(text, [...merged.values()], replyTo, refs)) return
    rich.focus(start == null ? undefined : start + replacement.length)
    return true
  }
  function remove(file) {
    notice('')
    // Keep longer mentions and unrelated text (e.g. an email) untouched.
    let refs = citations, removed = 0
    const text = file.mention ? editor.value.replaceAll(file.mention, (match, index, source) => {
      if ((index && !/\s/.test(source[index - 1])) || /[\p{L}\p{N}._/-]/u.test(source[index + match.length] || '')) return match
      refs = moveCitations(refs, index - removed, index - removed + match.length, 0)
      removed += match.length
      return ''
    }) : editor.value
    change(text, files.filter(item => item.path !== file.path), replyTo, refs)
    rich.focus()
  }
  const draftEditor = () => rich
  const intake = createIntake(attachments, { box: get('draftBox'), pick, refresh, add, notice, current: () => files, draftEditor })
  const speech = createDictation(voice, { editor, button, refresh, notice, submit, workspace, draftEditor })
  const menu = createComposerMenu({ editor, menu: get('composerMenu'), attachments, voice, workspace, add, citeIssue, notice, newSession, draftEditor })
  const rich = citationEditor(editor, {
    update({ text, citations }) {
      notice('')
      return change(text, files.filter(file => !file.mention || text.includes(file.mention)), replyTo, citations)
    },
    submit, reveal, menu, speech, fit, refresh, save: () => workspace.save(),
  })

  function blocked() {
    return rich.invalid || intake.busy || reference.blocked || (files.length > 0 && !attachments)
  }
  // Button, Enter, comment shortcuts and completed dictation all use this gate.
  function submit(alternate) {
    if (blocked()) return
    if (speech.phase) return speech.stop(true, alternate)
    if (!rich.flush()) return
    menu.close()
    sendDraft(alternate)
  }
  async function flush() {
    const valid = rich.flush()
    const saved = await workspace.flush()
    return valid && saved && !rich.invalid
  }

  function render(view) {
    const next = JSON.stringify([view.project?.id, view.thread?.id, view.editing?.id])
    const switched = next !== owner || view.disconnected
    if (switched) {
      owner = next
      menu.close()
      intake.reset?.()
      notice('')
      if (speech.phase) speech.cancel()
    }
    const decoded = decodeDraft(view.draft)
    const fingerprint = JSON.stringify([currentLocale(), decoded.files, decoded.replyTo, decoded.citations, decoded.issue])
    if (key !== fingerprint) {
      key = fingerprint
      files = decoded.files
      replyTo = decoded.replyTo
      citations = decoded.citations
      issue = decoded.issue
      editor.maxLength = limit - encodeDraft('', files, replyTo, citations, issue).length
      banner.hidden = !replyTo
      banner.querySelector('strong').textContent = replyTo?.agents.length
        ? t('composer.replyingToAgents', { agents: replyTo.agents.join(t('composer.listSeparator')) })
        : t('composer.replyingTo')
      get('replySource').textContent = replyTo ? responseLabel(replyTo) : ''
      get('replySource').dataset.linkTooltip = replyTo?.text || ''
      attachmentStrip(strip, files, remove)
    }
    reference.render(decoded, view, switched)
    rich.sync(decoded, switched)
    if ((attachments || view.state.issues) && !view.editing && !view.running) {
      editor.placeholder = t('composer.placeholder.rich', {
        issues: view.state.issues ? t('composer.placeholder.issuesHint') : '',
        attachments: attachments ? t('composer.placeholder.attachmentsHint') : '',
      })
    }
    const unavailable = !view.thread || !view.ready || view.sending || intake.busy
    pick.disabled = Boolean(unavailable || speech.phase)
    button.disabled = Boolean(unavailable || (speech.phase && speech.phase !== 'recording'))
    if (files.length && !attachments) notice(t('composer.attachmentsDisabled'), true)
    if (blocked()) send.disabled = true
    else if (speech.phase === 'recording') {
      send.hidden = false
      send.disabled = view.busy
      send.title = t('composer.dictateSend')
    } else if (speech.phase) send.disabled = true
  }
  return {
    render, submit, flush, focus: rich.focus, selection: rich.selection,
    get invalid() { return rich.invalid },
    cite(citation, anchor) {
      const { thread, ready, sending } = workspace.view()
      if (!thread || !ready || sending || thread.approvals?.length || speech.phase || intake.busy ||
          !thread.messages.some(row => row.id === citation.messageId && row.role === 'assistant')) {
        notice(t('composer.citeBlocked'), true)
        return false
      }
      return rich.insert({ ...citation, threadId: thread.id }, anchor)
    },
    reply(message, root) {
      const thread = workspace.view().thread
      if (thread?.messages.some(item => item.id === message.id)) setReply(responseReference(root, message, thread.messages))
    },
    text: draft => decodeDraft(draft).text,
    input(event) {
      if (!speech.phase && !intake.busy) notice('')
      const text = editor.value.replaceAll('\x1e', '')
      const refs = citations && replaceDraftText(decodeDraft(workspace.view().draft), text)
      change(text, files.filter(file => !file.mention || text.includes(file.mention)), replyTo, refs)
      if (!event.isComposing) menu.update()
    },
  }
}
