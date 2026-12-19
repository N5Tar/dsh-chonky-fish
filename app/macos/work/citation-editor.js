// T3's composer uses an inline ProseMirror atom. Keep ordinary drafts in the
// native textarea and use the same UTF-16 cursor positions in both editors.
import { Schema } from 'prosemirror-model'
import { EditorState, TextSelection } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { history, undo, redo } from 'prosemirror-history'
import { citationMark, citationParts } from '../../desktop/work/algorithms/citations.js'
import { responseLabel } from './algorithms/response.js'
import { citationComments } from './citation-comments.js'

const get = id => document.getElementById(id)
const schema = new Schema({ nodes: {
  doc: { content: 'inline*', whitespace: 'pre' },
  text: { group: 'inline' },
  citation: {
    group: 'inline', inline: true, atom: true, selectable: false, attrs: { citation: {} },
    leafText: node => node.attrs.citation.text,
    toDOM: node => ['span', node.attrs.citation.text],
  },
} })

function documentFrom(draft) {
  return schema.node('doc', null, citationParts(draft).filter(Boolean).map(part =>
    typeof part === 'string' ? schema.text(part) : schema.node('citation', { citation: part })))
}

function read(doc) {
  let text = ''
  const citations = []
  doc.forEach((node, offset) => {
    if (node.isText) text += node.text
    else {
      citations.push({ offset, citation: node.attrs.citation })
      text += citationMark
    }
  })
  return { text, citations }
}

export function citationEditor(editor, { update, submit, reveal, menu, speech, fit, save, refresh }) {
  let view, value, publishing = false
  const comments = citationComments({ speech, submit, focus, refresh })
  function chip(node, _view, getPos) {
    const dom = get('citationChip').content.firstElementChild.cloneNode(true)
    const source = dom.querySelector('.citation-source')
    const c = node.attrs.citation
    source.prepend(get('citeSelection').querySelector('svg').cloneNode(true))
    source.querySelector('span').textContent = responseLabel({ text: (c.comment || c.text).replace(/\s+/g, ' ') })
    source.dataset.linkTooltip = c.text
    source.setAttribute('aria-label', '查看引用原文 · ' + responseLabel(c))
    source.onclick = () => reveal(c)
    dom.querySelector('.citation-edit').onclick = () => edit(getPos())
    return { dom, stopEvent: () => true, ignoreMutation: () => true }
  }
  function edit(pos, anchor, inserted) {
    const active = view
    let node = active.state.doc.nodeAt(pos)
    const citation = node.attrs.citation
    function saveComment(comment) {
      if (active !== view || active.state.doc.nodeAt(pos) !== node) return false
      if (comment === (node.attrs.citation.comment || '')) return true
      const next = { ...citation, comment: comment || undefined }
      // The popup textarea has its own undo stack. Don't add a PM step for every keystroke.
      const tr = active.state.tr.setNodeMarkup(pos, null, { citation: next }).setMeta('addToHistory', false)
      if (!apply(tr)) return false
      node = active.state.doc.nodeAt(pos)
      return true
    }
    comments.open({
      citation, anchor, get chip() { return active.nodeDOM(pos) },
      save: saveComment,
      cancel() {
        if (!inserted) return saveComment(citation.comment || '')
        if (active !== view || active.state.doc.nodeAt(pos) !== node) return
        apply(active.state.tr.delete(inserted.start, inserted.end))
        if (!value.citations?.length) {
          reset()
          editor.setSelectionRange(inserted.start, inserted.start)
        }
      },
    })
  }
  function apply(tr) {
    const next = view.state.apply(tr)
    const draft = tr.docChanged ? read(next.doc) : value
    if (tr.docChanged) {
      publishing = true
      try {
        if (!update(draft)) return false
      } finally { publishing = false }
    }
    value = draft
    view.updateState(next)
    if (tr.docChanged && view.hasFocus() && !view.composing) menu.update()
    return true
  }
  function create(draft, cursor) {
    const doc = documentFrom(draft)
    value = draft
    view = new EditorView(node => editor.after(node), {
      state: EditorState.create({ doc, selection: TextSelection.create(doc, cursor), plugins: [history()] }),
      attributes: { id: 'citedDraft', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '工作指令', 'aria-controls': 'composerMenu' },
      editable: () => !editor.readOnly,
      nodeViews: { citation: chip },
      dispatchTransaction: apply,
      handlePaste(pm, event) {
        if (event.defaultPrevented) return true
        const text = event.clipboardData?.getData('text/plain')
        if (text) pm.dispatch(pm.state.tr.insertText(text.replace(/\r\n?/g, '\n').replaceAll('\x1e', '')).scrollIntoView())
        return true
      },
      handleDrop: () => true,
      clipboardTextSerializer(slice) {
        return slice.content.textBetween(0, slice.content.size, '\n', node => {
          const { text, comment } = node.attrs.citation
          return comment ? text + '\n批注：' + comment : text
        })
      },
      handleKeyDown(pm, event) {
        if (pm.composing || event.isComposing || event.keyCode === 229) return false
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
          return (event.shiftKey ? redo : undo)(pm.state, pm.dispatch)
        }
        // Reuse the native composer's completion, save and send shortcuts.
        const key = new KeyboardEvent('keydown', { key: event.key, code: event.code, cancelable: true,
          metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, repeat: event.repeat })
        if (!editor.dispatchEvent(key)) return true
        if (event.key !== 'Enter' || event.ctrlKey) return false
        pm.dispatch(pm.state.tr.insertText('\n').scrollIntoView())
        return true
      },
    })
    view.dom.addEventListener('blur', event => {
      menu.close()
      if (!event.relatedTarget) save()
    })
    view.dom.addEventListener('compositionstart', menu.close)
    view.dom.addEventListener('compositionend', () => requestAnimationFrame(() => view?.hasFocus() && menu.update()))
    view.dom.addEventListener('click', () => { if (view?.hasFocus()) menu.update() })
    editor.classList.add('citation-backing')
    editor.setAttribute('aria-hidden', 'true')
    editor.tabIndex = -1
  }
  // In WebKit even setSelectionRange on the unfocused textarea can redirect
  // the next edit to it. While rich, only ProseMirror owns the selection.
  function selection() {
    return view ? { start: view.state.selection.from, end: view.state.selection.to }
      : { start: editor.selectionStart, end: editor.selectionEnd }
  }
  function focus(cursor) {
    if (!view) {
      editor.focus({ preventScroll: true })
      if (cursor != null) editor.setSelectionRange(cursor, cursor)
      return
    }
    if (cursor != null) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cursor)))
    view.focus()
  }
  editor.addEventListener('focus', () => { if (view) focus() })
  function replace(text, start, end) {
    if (!view) {
      editor.setRangeText(text, start, end, 'end')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
      focus(start + text.length)
      return true
    }
    const tr = view.state.tr.insertText(text, start, end)
    tr.setSelection(TextSelection.create(tr.doc, start + text.length))
    if (!apply(tr.scrollIntoView())) return false
    focus()
    return true
  }
  function reset() {
    comments.reset()
    if (!view) return
    const focus = view.hasFocus()
    view.destroy()
    view = value = null
    editor.classList.remove('citation-backing')
    editor.removeAttribute('aria-hidden')
    editor.removeAttribute('tabindex')
    fit()
    if (focus) editor.focus({ preventScroll: true })
  }
  function sync(draft, switched) {
    if (publishing) return
    if (switched || !draft.text) reset()
    if (!view && !draft.citations) return
    if (view && value.text === draft.text && JSON.stringify(value.citations || []) === JSON.stringify(draft.citations || [])) {
      if (view.editable === editor.readOnly) view.setProps({})
      return
    }
    const cursor = Math.min(selection().start, draft.text.length)
    reset()
    if (draft.citations) create(draft, switched ? draft.text.length : cursor)
  }
  function insert(citation, anchor) {
    menu.close()
    const cursor = view ? view.state.selection.head : editor.selectionEnd
    const text = editor.value
    if (!view) create({ text }, cursor)
    const before = cursor && !/\s/.test(text[cursor - 1]) ? ' ' : ''
    const after = text[cursor] === ' ' ? '' : ' '
    const pos = cursor + before.length
    const tr = view.state.tr
    if (before) tr.insertText(before, cursor)
    tr.insert(pos, schema.node('citation', { citation }))
    if (after) tr.insertText(after, pos + 1)
    tr.setSelection(TextSelection.create(tr.doc, pos + 2))
    if (!apply(tr)) {
      if (!value.citations?.length) reset()
      return false
    }
    edit(pos, anchor, { start: cursor, end: pos + 1 + after.length })
    return true
  }
  return { sync, insert, selection, focus, replace, flush: comments.flush,
    get invalid() { return comments.invalid },
  }
}
