import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUpRight, ChartColumn, ListTree, MessageSquare, TextQuote, Trash2 } from 'lucide-react'
import { MessageBody } from './markdown/message.jsx'
import { responseTime } from './algorithms/response.js'
import { extractIssueHeadings } from './algorithms/issue-digest.js'
import { workspacePath } from './workspace-path.js'

const MAX_OUTLINE_HEADINGS = 8

// Shared answers can come from several projects. Never resolve a missing
// source against the thread that happens to be open behind the issue.
export function issueSources({ state, drafts }) {
  const projects = new Map(state.projects.map(p => [p.id, p]))
  return new Map(state.threads.map(thread => {
    const project = projects.get(thread.projectId)
    const title = thread.isDraft ? drafts.find(d => d.id === thread.id)?.title || '新会话' : thread.title
    const unavailable = project?.unavailable || thread.worktreeUnavailable || thread.worktreeCleaned
    return [thread.id, { thread, title, project: project?.name, cwd: unavailable ? undefined : workspacePath(project, thread) }]
  }))
}

export function IssueContent({ note, issueId, read, cwd }) {
  const [visuals, setVisuals] = useState(null)
  const [error, fail] = useState('')
  const enabled = !!window.webkit?.messageHandlers?.workVisual
  useEffect(() => {
    if (!note.hasVisuals || !enabled) return
    let alive = true
    read({ action: 'visuals', issueId, noteId: note.id }).then(data => {
      if (alive) setVisuals(data.visuals)
    }, e => { if (alive) fail(e.message) })
    return () => { alive = false }
  }, [issueId, note.id, note.hasVisuals, read, enabled])
  // A selection is already rendered text. Never interpret a selected fragment
  // of code as a document, or retrieve the surrounding answer.
  if (note.kind === 'selection') return <div className="issue-excerpt" dir="auto">{note.text}</div>
  const attached = note.visuals || visuals
  const charts = items => enabled && items?.map((text, i) => <div className="message" key={i}>
    <MessageBody message={{ role: 'visual', text }} cwd={cwd} readOnly/>
  </div>)
  return <div className="issue-answer">
    {(note.hasVisuals || note.visuals) && !enabled && <small>启用「对话可视化」后可查看图表。</small>}
    {note.hasVisuals && enabled && !visuals && <small>{error || '正在读取图表…'}</small>}
    {charts(attached?.before)}
    <div className="message"><MessageBody message={{ role: 'assistant', text: note.text }} cwd={cwd} readOnly/></div>
    {charts(attached?.after)}
  </div>
}

export function IssueNote({ note, source, issueId, read, jump, remove, showOutline = false }) {
  const time = responseTime(note.createdAt)
  const article = useRef()
  const Icon = note.kind === 'selection' ? TextQuote : MessageSquare
  const headings = useMemo(
    () => (showOutline && note.kind === 'answer' ? extractIssueHeadings(note.text, MAX_OUTLINE_HEADINGS) : []),
    [showOutline, note.kind, note.text],
  )
  const hasToc = showOutline && note.kind === 'answer' && (headings.length >= 2 || (note.hasVisuals && headings.length >= 1))
  function scrollToSection(item) {
    const root = article.current
    if (!root) return
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    if (item === 'visual') {
      root.querySelector('.visual-card, .visual-loading')?.scrollIntoView({ block: 'start', behavior })
      return
    }
    const nodes = [...root.querySelectorAll('.chat-markdown :is(h1, h2, h3, h4)')]
    const target = nodes.find(el => el.textContent.replace(/\s+/g, ' ').trim() === item.title) || nodes[item.index]
    target?.scrollIntoView({ block: 'start', behavior })
  }
  return <article className="issue-note" ref={article}>
    <header className="issue-source">
      <Icon className="issue-kind" aria-label={note.kind === 'selection' ? '选段' : '完整回答'}/>
      {source && jump
        ? <button className="issue-origin" title={'打开会话 · ' + source.title} onClick={() => jump(source.thread)}>
          <span className="truncate">{source.title}</span><ArrowUpRight aria-hidden="true"/>
        </button>
        : <span className="issue-origin"><span className="truncate">{source?.title || '来源会话已删除'}</span></span>}
      {source?.project && <span className="issue-project truncate">{source.project}</span>}
      {time && <time title={time.title} dateTime={note.createdAt}>{time.text}</time>}
      {remove && <button type="button" className="tool-icon issue-remove" onClick={remove} title="移除共享内容"
        aria-label="移除共享内容"><Trash2 aria-hidden="true"/></button>}
    </header>
    {hasToc && <nav className="issue-outline" aria-label="章节速览">
      <span className="issue-outline-label"><ListTree aria-hidden="true"/>速览</span>
      {note.hasVisuals && <button type="button" className="issue-outline-chip is-visual" onClick={() => scrollToSection('visual')}>
        <ChartColumn aria-hidden="true"/>看板
      </button>}
      {headings.map(item => <button type="button" key={item.index} className="issue-outline-chip"
        title={item.title} onClick={() => scrollToSection(item)}>
        <span className="truncate">{item.title}</span>
      </button>)}
    </nav>}
    <IssueContent note={note} issueId={issueId} read={read} cwd={source?.cwd}/>
  </article>
}

export function mountIssueReference(content, issue, sources, read) {
  const root = createRoot(content)
  root.render(issue.notes.map(note => <IssueNote key={note.id} note={note}
    source={sources.get(note.threadId)} issueId={issue.id} read={read}/>))
  return () => root.unmount()
}
