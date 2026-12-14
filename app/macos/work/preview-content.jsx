// Read-only counterpart to T3 Code's FilePreviewPanel. Only the native reader
// resolves filesystem paths. Links stay in the current workbench.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, ChevronLeft, ChevronRight, CodeXml, Copy, Eye, Folder, Minus, Plus, WrapText, X } from 'lucide-react'
import pierreLight from '@pierre/highlights/themes/pierre-light'
import { childHref, delimitedRows, sourcePages } from './algorithms/preview-content.js'
import { copyText } from './markdown/actions.js'
import { readableSyntaxTheme } from './markdown/algorithms/code-theme.js'
import { visualZoom } from './markdown/algorithms/visual-layout.js'
import { Line } from './markdown/code-block.jsx'
import { Diagram } from './markdown/diagram.jsx'
import { FileIcon } from './markdown/file-icon.jsx'
import { FileMarkdown } from './markdown/message.jsx'
import { VisualFrame } from './markdown/visual-frame.jsx'
import { trackViewport } from './native-viewport.js'

const limits = __WORK_PREVIEW_LIMITS__
const theme = readableSyntaxTheme(pierreLight)

function Button({ label, icon: Icon, children, ...props }) {
  return <button type="button" className="tool-icon" title={label} aria-label={label} {...props}>
    {Icon ? <Icon aria-hidden="true" /> : children}
  </button>
}

function CopyButton({ text }) {
  const [ok, setOk] = useState(null)
  const timer = useRef()
  useEffect(() => () => clearTimeout(timer.current), [])
  async function copy() {
    setOk(await copyText(text))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOk(null), 1200)
  }
  return <Button label={ok === null ? '复制文件内容' : ok ? '已复制' : '复制失败'}
    icon={ok === null ? Copy : ok ? Check : X} onClick={copy} />
}

function Pager({ page, pages, onPage }) {
  if (!(pages > 1)) return null
  return <>
    <Button label="上一页" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)} />
    <span className="preview-page">{page} / {pages}</span>
    <Button label="下一页" icon={ChevronRight} disabled={page >= pages} onClick={() => onPage(page + 1)} />
  </>
}

function Empty({ message, reveal }) {
  return <div className="preview-empty" role="status">
    <span>{message}</span>
    {reveal && <button type="button" className="cf-btn is-ghost is-sm" data-external-href={reveal}>在访达中显示</button>}
  </div>
}

function Directory({ path, data, open }) {
  if (!data.entries.length) return <Empty message="此文件夹为空" />
  return <div className="preview-directory">
    {data.entries.map(entry => <button type="button" key={entry.name} title={entry.name}
      onClick={() => open(childHref(path, entry.name))}>
      {entry.directory ? <Folder aria-hidden="true" /> : <FileIcon path={entry.name} />}
      <span className="truncate">{entry.name}</span>
      {entry.directory && <ChevronRight aria-hidden="true" />}
    </button>)}
    {data.truncated && <div role="status">仅显示部分文件</div>}
  </div>
}

function Source({ source, page, language, wrap, jump }) {
  const pre = useRef()
  const { selected } = source.locate(jump.line)
  const { lines, first } = useMemo(() => source.read(page), [source, page])
  const [tokens, setTokens] = useState(null)
  useEffect(() => {
    // Very large files are paged as plain text. A page boundary can split
    // multiline tokens, so don't pretend to know the previous parser state.
    if (source.pages !== 1) return
    const code = lines.join('\n')
    if (code.length > limits.highlightChars) return
    let cancelled = false
    import('@pierre/highlights').then(engine => {
      if (cancelled || !engine.isSupportedLanguage(language) || language === 'ansi') return
      setTokens(engine.codeToTokens(code, { lang: language, theme }).tokens)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [lines, source, language])
  useLayoutEffect(() => {
    const node = pre.current
    const row = node.querySelector('.is-selected')
    if (row) row.scrollIntoView({ block: 'center', inline: 'nearest' })
    else node.scrollTop = 0
  }, [jump, page, tokens])

  return <pre className="preview-source" data-wrap={wrap} ref={pre} tabIndex={0} aria-label="文件源码">
    <code>{lines.map((text, index) => <span data-line={first + index} key={first + index}
      className={first + index === selected ? 'is-selected' : undefined}>
      {tokens?.[index] ? <Line tokens={tokens[index]} /> : text}
    </span>)}</code>
  </pre>
}

function DataTable({ data }) {
  const [head, ...rows] = data.rows
  return <div className="preview-grid">
    {data.truncated && <div role="status">已显示前 {data.rows.length} 行，可切换到源码查看完整内容。</div>}
    <table>
      <thead><tr>{head.map((cell, i) => <th key={i} scope="col">{cell}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) =>
        <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

function QuickLook({ reveal }) {
  const area = useRef()
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const host = window.webkit.messageHandlers.workInspector
    return trackViewport(area.current,
      bounds => host.postMessage({ action: 'quickLook', href: reveal, ...bounds }),
      () => host.postMessage({ action: 'hideQuickLook' }).catch(() => {}), setError)
  }, [reveal])
  return <div ref={area} className="web-viewport" aria-label="快速查看">
    {error && <Empty message={error} reveal={reveal} />}
  </div>
}

function TextFile({ path, text, jump, open, reveal }) {
  const name = path.split('/').at(-1)
  const ext = name.split('.').at(-1).toLowerCase()
  const normalized = useMemo(() => text.replace(/\r\n?/g, '\n'), [text])
  const source = useMemo(() => sourcePages(normalized, limits.sourceRows), [normalized])
  const type = useMemo(() => {
    if (/^(docx|pptx|xlsx)$/.test(ext)) return 'office'
    if (/^html?$/.test(ext) && window.webkit?.messageHandlers?.workVisual) return 'html'
    if (normalized.length > limits.highlightChars) return null
    // Use WebKit's scriptless SVG image document. Never insert arbitrary
    // vector markup into the privileged workbench document.
    if (ext === 'svg') return { kind: 'image', data: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text) }
    if (/^(md|mdx|markdown|mdown|mkd)$/.test(ext)) return 'md'
    if (/^(mmd|mermaid)$/.test(ext)) return 'mermaid'
    if (/^[ct]sv$/.test(ext)) return delimitedRows(normalized, ext === 'tsv' ? '\t' : ',', limits)
    return null
  }, [ext, normalized, text])
  const [rendered, setRendered] = useState(!!type && !jump.line)
  const [wrap, setWrap] = useState(ext === 'txt' || type === 'md')
  const [page, setPage] = useState(() => source.locate(jump.line).page)
  useLayoutEffect(() => {
    if (jump.line) {
      setPage(source.locate(jump.line).page)
      setRendered(false)
    }
  }, [jump, source])

  function follow(event) {
    const link = event.target.closest('a[href],button[data-preview-href]')
    if (!link || event.defaultPrevented || link.getAttribute('href')?.startsWith('#')) return
    event.preventDefault()
    event.stopPropagation()
    open(link.dataset.previewHref || link.href, Number(link.dataset.line) || undefined)
  }

  const tools = <>
    {type && <Button label={rendered ? '显示源码' : '显示预览'} icon={rendered ? CodeXml : Eye}
      onClick={() => setRendered(!rendered)} />}
    <CopyButton text={text} />
  </>
  if (rendered && type.kind === 'image') return <Media path={path} data={type} tools={tools} />
  return <>
    <div className="preview-tools" role="toolbar" aria-label="文件查看">
      <span className="truncate">{source.count.toLocaleString()} 行</span>
      {!rendered && <Pager page={page} pages={source.pages} onPage={setPage} />}
      {!rendered && <Button label={wrap ? '关闭自动换行' : '自动换行'} icon={WrapText}
        aria-pressed={wrap} onClick={() => setWrap(!wrap)} />}
      {tools}
    </div>
    {!rendered ? <Source source={source} page={page} language={ext} wrap={wrap} jump={jump} /> :
      type === 'office' ? <QuickLook reveal={reveal} /> :
      type === 'html' ? <div className="preview-document"><VisualFrame html={text} title={name} /></div> :
      type === 'md' ? <div className="preview-document chat-markdown" onClick={follow}>
        <FileMarkdown text={normalized} cwd={path.slice(0, path.lastIndexOf('/'))} />
      </div> :
      type === 'mermaid' ? <div className="preview-document"><Diagram code={text} /></div> :
      <DataTable data={type} />}
  </>
}

function Media({ path, data, load, reveal, tools }) {
  const [scale, setScale] = useState(1)
  const [failed, setFailed] = useState(false)
  const name = path.split('/').at(-1)
  const zoom = visualZoom(scale)
  if (failed) return <>
    {tools && <div className="preview-tools">{tools}</div>}
    <Empty message="无法预览此媒体文件" reveal={reveal} />
  </>
  const props = { src: data.data, onError: () => setFailed(true) }
  if (data.kind === 'video' || data.kind === 'audio') return <div className="preview-media">
    {data.kind === 'video' ? <video {...props} controls playsInline /> : <audio {...props} controls />}
  </div>
  return <>
    <div className="preview-tools" role="toolbar" aria-label="预览缩放">
      <Pager page={data.page} pages={data.pages} onPage={load} />
      <span className="truncate" />
      <Button label="缩小" icon={Minus} disabled={scale === zoom.smaller} onClick={() => setScale(zoom.smaller)} />
      <Button label="重置缩放" onClick={() => setScale(1)}>{zoom.percent}</Button>
      <Button label="放大" icon={Plus} disabled={scale === zoom.larger} onClick={() => setScale(zoom.larger)} />
      {tools}
    </div>
    <div className="preview-media" key={data.page}>
      <img {...props} alt={name} style={{ width: zoom.percent }} />
    </div>
  </>
}

export function mountPreviewContent(node, { path, line, read, open, reveal }) {
  const root = createRoot(node)
  let revision = 0, disposed = false, result, jump = { line }
  function render() {
    const data = result
    const props = { path, open, reveal, data }
    let body
    if (!data) body = <Empty message="正在读取文件…" />
    else if (data.error) body = <Empty message={data.error} />
    else if (data.kind === 'directory') body = <Directory {...props} />
    else if (data.kind === 'quicklook') body = <QuickLook key={revision} reveal={reveal} />
    else if (data.kind === 'text') body = <TextFile {...props} key={revision} text={data.text} jump={jump} />
    else if (['image', 'pdf', 'audio', 'video'].includes(data.kind)) body = <Media {...props} load={load} />
    else body = <Empty message="此格式暂不支持预览" reveal={reveal} />
    root.render(<div className="preview-content">{body}</div>)
  }
  async function load(page = 1) {
    const current = ++revision
    let data
    try { data = await read(page) } catch {}
    if (disposed || current !== revision) return
    result = data || { error: '无法读取文件，请检查文件路径。' }
    render()
  }
  render()
  load()
  return {
    dispose() { disposed = true; root.unmount() },
    refresh() { if (!disposed) return load(result?.page) },
    goToLine(line) {
      if (!disposed && line) {
        jump = { line }
        render()
      }
    },
  }
}
