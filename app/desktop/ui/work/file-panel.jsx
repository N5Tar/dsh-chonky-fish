import React, { useEffect, useState } from 'react'
import { ChevronRight, ExternalLink, Folder, FolderOpen, RotateCw, Search } from 'lucide-react'
import { FileIcon } from './markdown/file-icon.jsx'
import { childHref } from './algorithms/preview-content.js'
import { mountPreviewContent } from './preview-content.jsx'
import { Tool, InspectorTools, nameOf, message } from './inspector-tools.jsx'

const post = body => window.webkit.messageHandlers.workFiles.postMessage(body)
const loadFile = (href, page = 1, action = 'read') => post({ action, href, page })
  .catch(error => ({ error: message(error) }))

function FolderList({ path, open, expanded, filter = '' }) {
  const [dir, setDir] = useState(null)
  const [, repaint] = useState(0)
  useEffect(() => {
    let active = true
    const href = childHref(path, '').replace(/\/$/, '')
    loadFile(href, 1, 'list').then(value => { if (active) setDir(value) })
    return () => { active = false }
  }, [path])
  if (!dir || dir.error) return <div className="tree-note" role="status">{dir?.error || '读取中…'}</div>
  const rows = dir.entries.filter(item => item.name.toLowerCase().includes(filter))
  return <>
    {!rows.length && <div className="tree-note">{filter ? '没有匹配的文件' : '空文件夹'}</div>}
    {rows.map(({ name, directory }) => {
      const child = path + '/' + name
      const unfolded = Boolean(directory && expanded.has(child))
      function click() {
        if (!directory) return open(childHref(path, name), undefined, true)
        if (unfolded) expanded.delete(child)
        else expanded.add(child)
        repaint(n => n + 1)
      }
      return <div key={name} className="file-tree-row">
        <button type="button" title={child} aria-expanded={directory ? unfolded : undefined} onClick={click}>
          {directory ? <><ChevronRight className="tree-arrow" />{unfolded ? <FolderOpen /> : <Folder />}</> :
            <FileIcon path={child} />}
          <span className="truncate">{name}</span>
        </button>
        {unfolded && <div className="tree-children"><FolderList path={child} expanded={expanded} open={open} /></div>}
      </div>
    })}
    {dir.truncated && <div className="tree-note">此目录仅显示部分条目</div>}
  </>
}

export function FileExplorer({ state, open }) {
  const [filter, setFilter] = useState('')
  const [revision, refresh] = useState(0)
  const path = state.cwd
  return <>
    <InspectorTools>
      <Folder />
      <strong className="truncate" title={path}>{nameOf(path)}</strong>
      <Tool label="打开本机文件或文件夹" icon={FolderOpen} onClick={async () => {
        const href = await post({ action: 'chooseFile' }).catch(() => '')
        if (href) open(href)
      }} />
      <Tool label="刷新目录" icon={RotateCw} onClick={() => refresh(n => n + 1)} />
    </InspectorTools>
    <label className="inspector-input tree-filter">
      <Search /><input type="search" placeholder="筛选顶层文件和文件夹" aria-label="筛选顶层文件和文件夹"
        value={filter} onChange={e => setFilter(e.target.value)} />
    </label>
    <div className="file-tree" role="region" aria-label="项目文件列表">
      <FolderList key={revision} path={path} open={open} expanded={state.expanded} filter={filter.trim().toLowerCase()} />
    </div>
  </>
}

export function mountFile(node, tab, open) {
  return mountPreviewContent(node, {
    path: tab.path, line: tab.line, open, reveal: tab.href, read: page => loadFile(tab.href, page),
  })
}

export function FileTools({ active, state, viewer }) {
  const relative = state.cwd && active.path.startsWith(state.cwd + '/') ? active.path.slice(state.cwd.length + 1) : active.path
  return <div className="inspector-tools file-tools">
    <FileIcon path={active.path} />
    <strong className="truncate" title={relative}>{nameOf(active.path)}</strong>
    <Tool label="刷新文件" icon={RotateCw} onClick={() => viewer?.refresh()} />
    <Tool label="在访达中显示" icon={ExternalLink} data-external-href={active.href} />
  </div>
}
