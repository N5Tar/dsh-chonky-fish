import React, { memo, useLayoutEffect, useRef } from 'react'
import { ChartColumn, ChevronLeft, ChevronRight, MessageSquare, TextQuote } from 'lucide-react'
import { launcherIndex, wheelDistance } from './algorithms/inspector-tabs.js'
import { summarizeIssueNote } from './algorithms/issue-digest.js'

const Thumbnail = memo(function Thumbnail({ note, title, index }) {
  const excerpt = note.kind === 'selection'
  const digest = summarizeIssueNote(note, __WORK_COMPOSER__.replyPreviewChars)
  const Icon = excerpt ? TextQuote : MessageSquare
  const num = String(index + 1).padStart(2, '0')
  return <span className="issue-thumbnail" aria-hidden="true">
    <span className="issue-card-meta">
      <span className="issue-card-num">{num}</span>
      <Icon className="issue-card-icon"/>
      <span className="truncate">{title}</span>
      {note.hasVisuals && <span className="issue-card-tag"><ChartColumn/>看板</span>}
      {excerpt && <span className="issue-card-tag is-quote">选段</span>}
    </span>
    {digest.isExcerpt
      ? <span className="issue-card-quote" dir="auto">{digest.summary}</span>
      : <span className="issue-card-body">
        <strong className="issue-card-headline" dir="auto">{digest.headline}</strong>
        {digest.summary && <span className="issue-card-summary" dir="auto">{digest.summary}</span>}
      </span>}
  </span>
})

export function IssueStrip({ notes, sources, selected, select }) {
  const list = useRef()
  const activeIndex = Math.max(0, notes.findIndex(note => note.id === selected))
  useLayoutEffect(() => {
    const row = list.current
    const syncEdges = () => {
      const left = row.scrollLeft > 2
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 2
      const edge = left && right ? 'both' : left ? 'left' : right ? 'right' : 'none'
      if (row.dataset.overflow !== edge) row.dataset.overflow = edge
    }
    const reveal = () => {
      row.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      syncEdges()
    }
    const resize = new ResizeObserver(reveal)
    resize.observe(row)
    reveal()
    function wheel(event) {
      const distance = wheelDistance(event, row.clientWidth)
      if (!distance || row.scrollWidth <= row.clientWidth) return
      event.preventDefault()
      row.scrollLeft += distance
      syncEdges()
    }
    row.addEventListener('wheel', wheel, { passive: false })
    row.addEventListener('scroll', syncEdges, { passive: true })
    return () => {
      resize.disconnect()
      row.removeEventListener('wheel', wheel)
      row.removeEventListener('scroll', syncEdges)
    }
  }, [selected, notes])
  function activate(tab, id) {
    // WebKit does not focus a clicked button. Keep arrow navigation available.
    tab.focus({ preventScroll: true })
    select(id)
  }
  function step(delta) {
    const next = notes[activeIndex + delta]
    if (next) select(next.id)
  }
  function navigate(event) {
    const { key } = event
    if (event.metaKey || event.ctrlKey || event.altKey || !['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(key)) return
    event.preventDefault()
    const index = key === 'Home' ? 0 : key === 'End' ? notes.length - 1
      : launcherIndex(activeIndex, notes.length, key)
    activate(list.current.children[index], notes[index].id)
  }
  return <div className="issue-strip">
    <div className="issue-strip-inner">
      <div className="issue-strip-head">
        <span className="issue-strip-kicker">内容速览</span>
        <span className="issue-strip-count">{activeIndex + 1} / {notes.length}</span>
        {notes.length > 1 && <div className="issue-strip-arrows">
          <button type="button" className="tool-icon" title="上一条（←）" aria-label="上一条共享内容"
            disabled={activeIndex <= 0} onClick={() => step(-1)}><ChevronLeft/></button>
          <button type="button" className="tool-icon" title="下一条（→）" aria-label="下一条共享内容"
            disabled={activeIndex >= notes.length - 1} onClick={() => step(1)}><ChevronRight/></button>
        </div>}
      </div>
      <div ref={list} className="issue-tabs" role="tablist" aria-label="共享内容" onKeyDown={navigate}>
        {notes.map((note, index) => {
          const title = sources.get(note.threadId)?.title || '来源会话已删除'
          const label = (note.kind === 'selection' ? '选段 ' : '回答 ') + (index + 1)
          const description = label + ' · ' + title + (note.hasVisuals ? ' · 含看板' : '')
          return <button key={note.id} id={'issueTab-' + note.id} role="tab" aria-controls="issueReader"
            title={description} aria-label={description} aria-selected={selected === note.id}
            tabIndex={selected === note.id ? 0 : -1} onClick={event => activate(event.currentTarget, note.id)}>
            <Thumbnail note={note} title={title} index={index}/>
          </button>
        })}
      </div>
    </div>
  </div>
}
