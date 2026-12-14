export function element(tag, text = '', className = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

export function patch(text) {
  const pre = element('pre', '', 'patch')
  pre.tabIndex = 0
  // 合并相邻同色行，长文件不为每一行创建节点。
  let kind, lines = []
  const append = () => {
    if (lines.length) pre.append(element('span', lines.join('\n'), kind))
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
