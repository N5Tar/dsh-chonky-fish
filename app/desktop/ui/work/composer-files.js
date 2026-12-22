import { fileName, drivePath } from '../../work/algorithms/composer.js'
import { pastedTextFile } from './algorithms/composer-paste.js'
import { shortcutLabel } from './algorithms/shortcut.js'
import { element } from './elements.js'

export function fileHref(path) {
  if (drivePath(path)) return 'file:///' + path.slice(0, 2) + '/' +
    path.slice(3).split(/[\\/]/).map(encodeURIComponent).join('/')
  return 'file://' + path.split('/').map(encodeURIComponent).join('/')
}

export function attachmentStrip(strip, files, remove) {
  strip.hidden = !files.length
  strip.replaceChildren(...files.map(file => {
    const name = fileName(file)
    const item = element('div', '', 'attached ' + file.kind)
    const link = element('button', '', 'attachment-link')
    link.title = file.path
    link.setAttribute('aria-label', '查看 ' + name)
    const href = fileHref(file.path)
    link.disabled = !window.webkit?.messageHandlers?.workFiles
    link.onclick = () => window.openWorkPreview?.(href)
    const label = element('span', (file.kind === 'skill' ? '$' : '') + name, 'truncate')
    if (file.kind === 'image' && !link.disabled) {
      const image = element('img')
      image.alt = name
      image.onerror = () => { item.classList.remove('image'); image.replaceWith(label) }
      const thumbnail = window.webkit.messageHandlers.workFiles.thumbnail
      if (thumbnail) thumbnail(href).then(url => { image.src = url }, image.onerror)
      else image.src = href.replace(/^file:/, __IMAGE_SCHEME__ + ':')
      link.append(image)
    } else {
      item.classList.remove('image')
      const type = file.kind === 'folder' ? '目录' : file.kind === 'skill' ? '技能'
        : (name.includes('.') && name.split('.').at(-1).toUpperCase()) || '文件'
      link.append(element('small', type, 'truncate'), label)
    }
    const close = element('button', '×', 'tool-icon')
    close.title = '移除 ' + name
    close.setAttribute('aria-label', close.title)
    close.onclick = () => remove(file)
    item.append(link, close)
    return item
  }))
}

function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取 ' + file.name))
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    reader.readAsDataURL(file)
  })
}

export function createIntake(port, { box, pick, notice, refresh, add, current, draftEditor }) {
  let job
  pick.hidden = !port
  if (!port) return {}
  async function intake(files, folded) {
    if (pick.disabled || job) return
    const token = job = {}
    refresh()
    notice('正在添加附件…')
    try {
      let selected = []
      if (!files) selected = await port.postMessage({ action: 'pick' })
      else {
        const { maxFiles, maxImportBytes } = __WORK_COMPOSER__
        if (files.length + current().length > maxFiles) throw new Error('每条消息最多添加 ' + maxFiles + ' 个附件。')
        for (const file of files) {
          if (job !== token) return
          if (file.size > maxImportBytes) throw new Error(file.name + ' 太大，请使用回形针选择本机文件。')
          const data = await base64(file)
          if (job !== token) return
          selected.push(await port.postMessage({ action: 'import', name: file.name, data }))
        }
      }
      if (job !== token) return
      notice('')
      if (selected.length && add(selected) && folded) notice('长文本已附为 ' + folded + '。按 ' + shortcutLabel('⌘⇧V') + ' 可粘贴为正文。')
    } catch (error) {
      if (job === token) notice(error.message || '无法读取附件。', true)
    } finally {
      if (job === token) { job = null; refresh() }
    }
  }
  pick.onclick = () => intake()
  const editor = box.querySelector('textarea')
  let inline = false
  editor.addEventListener('keydown', event => {
    inline = event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey &&
      (event.code === 'KeyV' || event.key.toLowerCase() === 'v')
  })
  editor.addEventListener('keyup', () => { inline = false })
  editor.addEventListener('blur', () => { inline = false })
  box.addEventListener('paste', event => {
    const data = event.clipboardData
    if (!data || inline) return
    if (pick.disabled) {
      if (data.files?.length) event.preventDefault()
      return
    }
    if (data.files?.length) {
      event.preventDefault()
      intake([...data.files])
      return
    }
    const text = data.getData('text/plain')
    const { start, end } = draftEditor().selection()
    const available = editor.maxLength - editor.value.length + end - start
    const name = pastedTextFile(text, current().map(fileName), available, __WORK_COMPOSER__)
    if (!name) return
    event.preventDefault()
    intake([new File([text], name, { type: 'text/plain' })], name)
  }, true)
  for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) box.addEventListener(name, event => {
    const data = event.dataTransfer
    if (!data?.types.includes('Files')) return
    event.preventDefault()
    if (name === 'dragleave' && box.contains(event.relatedTarget)) return
    box.classList.toggle('dragging', name === 'dragover' || name === 'dragenter')
    if (name === 'drop') {
      if ([...data.items].some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
        return notice('请使用回形针选择文件夹。', true)
      }
      intake([...data.files])
    }
  })
  return { reset() { job = null; box.classList.remove('dragging') }, get busy() { return !!job } }
}
