import { destination } from './markdown/algorithms/destination.js'

export function element(tag, text = '', className = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

export function workFileLink(path, cwd) {
  if (!window.webkit?.messageHandlers?.workFiles) return document.createTextNode(path)
  const target = cwd && destination(path.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F'), cwd)
  if (!target?.path || path === '/dev/null') return document.createTextNode(path)
  const link = element('a', path, 'step-file')
  link.href = target.href
  link.title = '' // Suppress the enclosing step's native title on the link.
  link.dataset.linkTooltip = target.path
  if (target.line) link.dataset.line = target.line
  return link
}

export function patch(text, cwd) {
  const pre = element('pre', '', 'patch')
  pre.tabIndex = 0
  // 合并相邻同色行，长文件不为每一行创建节点。
  let kind, lines = []
  const append = () => {
    if (lines.length) {
      const span = element('span', '', kind)
      if (kind !== 'header' || !cwd) span.textContent = lines.join('\n')
      else lines.forEach((line, i) => {
        if (i) span.append('\n')
        const match = /^((?:--- |\+\+\+ )(?:[ab]\/)?)([^\t]+)(.*)$/.exec(line)
        if (match) span.append(match[1], workFileLink(match[2], cwd), match[3])
        else span.append(line)
      })
      pre.append(span)
    }
    lines = []
  }
  for (const line of text.split('\n')) {
    const next = /^(diff --git |index |--- |\+\+\+ |@@)/.test(line) ? 'header'
      : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context'
    if (kind !== next) append()
    kind = next
    lines.push(line)
  }
  append()
  return pre
}
