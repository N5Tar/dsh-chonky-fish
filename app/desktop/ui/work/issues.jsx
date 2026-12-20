import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import {
  ArrowLeft, ArrowLeftRight, ArrowUpRight, Check, ChevronDown, ChevronRight, CircleDashed,
  Link2, MessageSquare, PanelLeft, Pencil, Plus, Trash2, Unlink, X,
} from 'lucide-react'
import { get, statusLabel } from './timeline.js'
import { IssueContent, IssueNote, issueSources } from './issue-content.jsx'
import { IssueStrip } from './issue-strip.jsx'

function IssueList({ items, page, open, create }) {
  const [folded, fold] = useState(false)
  return <>
    <div className="issue-group">
      <button className="inbox-heading" aria-expanded={!folded} onClick={() => fold(!folded)}>
        议题<span>{items.length}</span><ChevronDown />
      </button>
      <button className="tool-icon" aria-label="新建议题" title="新建议题" onClick={() => { fold(false); create() }}><Plus/></button>
    </div>
    {!folded && <div className="issue-list">{items.map(item =>
      <button className="issue-row" key={item.id} title={item.title} data-issue-id={item.id}
        aria-current={page?.id === item.id ? 'page' : undefined} onClick={() => open(item.id)}>
        <span className="issue-number">#{item.id}</span>
        <span className="truncate">{item.title}</span><small>{item.threadIds.length}</small>
      </button>)}</div>}
  </>
}

function IssuePanel({ view, issue, open, ask, run }) {
  const [menu, setMenu] = useState('')
  const toggle = useRef()
  const threadId = view.thread.id
  const label = issue && '#' + issue.id + ' ' + issue.title
  useEffect(() => {
    if (!menu) return
    const dismiss = event => { if (!get('issuePanel').contains(event.target)) setMenu('') }
    const key = event => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setMenu('')
      toggle.current?.focus()
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss, true)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss, true)
    }
  }, [menu])
  function choose(value) {
    setMenu('')
    if (value.id !== issue?.id) run({ action: 'link', issueId: value.id }, threadId)
  }
  function configure(action) {
    setMenu('')
    ask({ action, issue, threadId })
  }
  return <>
    <div className="issue-pill">
      {issue && <button onClick={() => open(issue.id)} title={label}>
        <span className="issue-number">#{issue.id}</span><span className="truncate">{issue.title}</span>
      </button>}
      <button ref={toggle} aria-label={issue ? '管理关联议题' : '关联议题'} aria-expanded={!!menu}
        aria-haspopup="dialog" onClick={() => setMenu(menu ? '' : issue ? 'current' : 'list')}>
        {issue ? <ChevronDown/> : <><Link2/>关联议题</>}
      </button>
    </div>
    {menu && <section className="issue-popover" role="dialog" aria-label="关联议题">
      {menu === 'current' ? <>
        <button className="issue-summary" onClick={() => open(issue.id)}>
          <strong className="truncate">{label}</strong><ArrowUpRight/>
          <small>{issue.count} 条共享内容 · {issue.threadIds.length} 个关联会话</small>
        </button>
        <hr/><button onClick={() => setMenu('list')}><ArrowLeftRight/>更换关联议题<ChevronRight/></button>
      </> : <>
        {issue ? <button onClick={() => setMenu('current')}><ArrowLeft/>更换关联议题</button> : <small>关联议题</small>}
        <div className="issue-list">{view.state.issues.map(item =>
          <button key={item.id} data-link-issue={item.id} title={item.title} onClick={() => choose(item)}>
            <span className="issue-number">#{item.id}</span><span className="truncate">{item.title}</span>
            {item.id === issue?.id && <Check/>}
          </button>)}</div>
      </>}
      <button onClick={() => configure('create')}><Plus/>新建并关联</button>
      {menu === 'current' && <><hr/><button onClick={() => configure('unlink')}><Unlink/>解除关联</button></>}
    </section>}
  </>
}

function IssueSessions({ ids, sources, origin, jump }) {
  const list = useRef()
  const originIndex = ids.indexOf(origin)
  useLayoutEffect(() => {
    const current = list.current.querySelector('[data-source=true]')
    if (!current) return
    const reveal = () => current.scrollIntoView({ block: 'nearest' })
    const resize = new ResizeObserver(reveal)
    resize.observe(list.current)
    reveal()
    return () => resize.disconnect()
  }, [origin, originIndex])
  return <aside className="dt-card issue-sessions" aria-label="关联会话">
    <section>
      <h4><span>关联会话</span><span className="issue-session-count">{ids.length}</span></h4>
      <div ref={list} className="issue-session-list">
        {!ids.length && <small>在会话左上角点「关联议题」，选择这个议题。</small>}
        {ids.map(id => {
          const source = sources.get(id)
          const t = source?.thread
          if (!t) return null
          const isSource = id === origin
          const running = t.status === 'running'
          const status = t.settledAt ? '已收尾' : statusLabel[t.status]
          const subtitle = [source.project, status].filter(Boolean).join(' · ')
          return <button className="issue-link" key={id} data-source={isSource} data-running={running || undefined}
            onClick={() => jump(t)} title={source.title + (subtitle ? ' · ' + subtitle : '')}>
            <span className="issue-link-icon" aria-hidden="true">
              {running ? <CircleDashed/> : <MessageSquare/>}
            </span>
            <span className="dt-server">
              <span className="issue-link-title"><span className="truncate">{source.title}</span>{isSource && <em>来源</em>}</span>
              <span className="truncate">{subtitle}</span>
            </span><ChevronRight aria-hidden="true"/>
          </button>
        })}
      </div>
    </section>
  </aside>
}

function IssuePage({ issue, sources, read, close, ask, jump, drawer }) {
  const [{ notes, selected }, setPage] = useState({})
  const [error, fail] = useState('')
  const [retry, refresh] = useState(0)
  const content = useRef()
  const reader = useRef()
  const note = notes?.find(item => item.id === selected)
  const totalNotes = notes ? notes.length : issue.count
  useLayoutEffect(() => { reader.current.scrollTop = 0 }, [selected])
  useLayoutEffect(() => {
    // Splitting the page rewraps everything above the clicked link. Hold its
    // position through chart resizes until the reader scrolls elsewhere.
    const page = reader.current
    let anchor, top, scroll, adjusting = false
    function remember(event) {
      anchor = event.target.closest('a[href]:not([href^="#"]), button[data-preview-href]')
      if (!anchor) return
      top = anchor.getBoundingClientRect().top
      scroll = page.scrollTop
    }
    function release() {
      if (!adjusting && page.scrollTop !== scroll) anchor = null
    }
    const resize = new ResizeObserver(() => {
      if (!anchor?.isConnected || !page.clientWidth) return
      adjusting = true
      page.scrollTop += anchor.getBoundingClientRect().top - top
      scroll = page.scrollTop
      adjusting = false
    })
    resize.observe(content.current)
    page.addEventListener('click', remember, true)
    page.addEventListener('wheel', release, { passive: true })
    page.addEventListener('touchmove', release, { passive: true })
    page.addEventListener('keydown', release, true)
    return () => {
      resize.disconnect()
      page.removeEventListener('click', remember, true)
      page.removeEventListener('wheel', release)
      page.removeEventListener('touchmove', release)
      page.removeEventListener('keydown', release, true)
    }
  }, [])
  useEffect(() => {
    let alive = true
    fail('')
    read({ action: 'read', issueId: issue.id }).then(({ notes }) => {
      if (!alive) return
      setPage(previous => {
        // Keep the same item on refresh. After removal prefer its next neighbor.
        const index = previous.notes?.findIndex(item => item.id === previous.selected) ?? 0
        const current = notes.find(item => item.id === previous.selected) ?? notes[Math.max(0, index)] ?? notes.at(-1)
        return { notes, selected: current?.id }
      })
    }, e => { if (alive) { setPage({}); fail(e.message) } })
    return () => { alive = false }
  }, [issue.id, issue.count, read, retry])
  return <>
    <header className="issue-page-bar">
      <button className="tool-icon issue-nav" aria-label="项目与会话" onClick={() => drawer(true)}><PanelLeft/></button>
      <span className="issue-badge"><span className="issue-number">议题 #{issue.id}</span></span>
      <div className="issue-heading"><h1 className="truncate" title={issue.title}>{issue.title}</h1>
        <button className="tool-icon" title="重命名议题" aria-label="重命名议题" onClick={() => ask({ action: 'rename', issue })}><Pencil/></button>
        <button className="tool-icon" title="删除议题" aria-label="删除议题" onClick={() => ask({ action: 'delete', issue })}><Trash2/></button>
      </div>
      <span className="issue-meta-pill" aria-hidden="true">{totalNotes} 条汇总 · {issue.threadIds.length} 个会话</span>
      <button className="tool-icon issue-close" title="返回工作台" aria-label="返回工作台" onClick={close}><X/></button>
    </header>
    <div className="issue-stage">
      {note && <IssueStrip notes={notes} sources={sources} selected={selected}
        select={id => setPage({ notes, selected: id })}/>}
      <div className="issue-reader" ref={reader} id="issueReader" role={note && 'tabpanel'}
        aria-labelledby={note && 'issueTab-' + selected} tabIndex={note ? 0 : undefined}>
        <div className={'issue-sheet' + (!note ? ' is-empty' : '')}>
          <div className="issue-page-content" ref={content}>
            {error ? <div className="issue-empty-state" role="alert">{error} <button className="cf-btn is-ghost is-sm" onClick={() => refresh(v => v + 1)}>重试</button></div>
              : !notes ? <div className="issue-empty-state"><small>正在读取…</small></div>
              : !note ? <div className="issue-empty-state"><strong>暂无共享内容</strong><small>关联会话后，可从回答中发布选段或整条回答到这里集中查看。</small></div>
              : <IssueNote key={note.id} note={note} source={sources.get(note.threadId)} showOutline
                issueId={issue.id} read={read} jump={jump} remove={() => ask({ action: 'remove', issue, note })}/>}
          </div>
        </div>
      </div>
      <IssueSessions ids={issue.threadIds} sources={sources} origin={note?.threadId} jump={jump}/>
    </div>
  </>
}

const verbs = { create: '创建', rename: '保存', delete: '删除', remove: '移除', unlink: '解除关联', publish: '发布' }

function IssueDialog({ prompt, submit, cancel, pending, error, read, cwd }) {
  const { action, issue, note, threadId, text, messageId, selection } = prompt
  const ref = useRef()
  const name = useRef()
  const isName = action === 'create' || action === 'rename'
  const [preview, setPreview] = useState(null)
  const [previewError, fail] = useState('')
  const needsPreview = action === 'publish' && !selection
  useEffect(() => {
    if (!needsPreview) return
    let alive = true
    read({ action: 'preview', issueId: issue.id, messageId }, threadId).then(data => {
      if (alive) setPreview(data)
    }, e => { if (alive) fail(e.message) })
    return () => { alive = false }
  }, [needsPreview, issue, messageId, threadId, read])
  const target = issue && '#' + issue.id + ' ' + issue.title
  const heading = {
    create: threadId ? '新建并关联' : '新建议题', rename: '重命名议题', publish: '发布到 ' + target,
    unlink: '解除与 ' + target + ' 的关联？', remove: '从议题移除这条内容？', delete: '删除 ' + target + '？',
  }[action]
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    name.current?.select()
    return () => dialog.close()
  }, [])
  function confirm(event) {
    event.preventDefault()
    if (needsPreview && !preview) return
    const input = { action }
    if (action !== 'create') input.issueId = issue.id
    if (isName) {
      input.title = name.current.value.trim()
      if (!input.title) return name.current.focus()
    }
    if (action === 'remove') input.noteId = note.id
    if (action === 'publish') Object.assign(input, { messageId, ...(selection && { selection }) })
    submit(input, threadId)
  }
  return <dialog ref={ref} className="issue-dialog" aria-label={heading}
    onClose={e => { if (e.target === ref.current && !pending) cancel() }}
    onCancel={e => { if (e.target === ref.current) { e.preventDefault(); if (!pending) cancel() } }}>
    <form onSubmit={confirm}>
      <h2>{heading}</h2>
      {isName && <input ref={name} aria-label="议题名称" placeholder="议题名称" required maxLength={__WORK_TITLE_CHARS__}
        defaultValue={action === 'rename' ? issue.title : ''} disabled={pending}/>}
      {action === 'unlink' && <p>已发布的内容仍保留在原议题中。</p>}
      {action === 'delete' && <p>将删除共享内容并解除所有关联，原会话保持不变。</p>}
      {(action === 'publish' || action === 'remove') && <div className="issue-preview">
        {needsPreview && !preview ? previewError || '正在读取回答…' :
          <IssueContent cwd={cwd} issueId={issue.id} read={read} note={note || { text, kind: selection ? 'selection' : 'answer', ...preview }}/>}
      </div>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="cf-btn is-ghost is-sm" onClick={cancel} disabled={pending}>取消</button>
        <button type="submit" className="cf-btn is-primary is-sm" disabled={pending || (needsPreview && !preview)}>{pending ? '处理中…' : verbs[action]}</button>
      </footer>
    </form>
  </dialog>
}

// Keep the conversation mounted while viewing an issue. Its timeline owns
// scroll anchors, drafts and any active turn; this page only navigates to it.
export function createIssues(workspace, { render, beforePage, jump, drawer }) {
  const list = get('issueList'), panel = get('issuePanel'), page = get('issuePage')
  let root, pageId, sourceId, ownerId, prompt, pending, error, notice, timer, signature
  function redraw() {
    signature = null
    sync(workspace.view())
  }
  function cancel() {
    clearTimeout(timer)
    prompt = pending = error = notice = null
  }
  function open(id) {
    cancel()
    if (id) beforePage()
    pageId = id
    get('issueReader')?.scrollTo(0, 0)
    render()
  }
  function ask(request) {
    if (pending) return
    cancel()
    prompt = request
    redraw()
  }
  function notify(text) {
    notice = text
    clearTimeout(timer)
    timer = setTimeout(() => { notice = null; redraw() }, 3200)
  }
  async function run(input, threadId) {
    if (pending) return
    const op = pending = input
    error = null
    redraw()
    try {
      const data = await workspace.issues(input, threadId)
      if (op !== pending) return
      prompt = null
      if (input.action === 'create' && !threadId) return open(data.id)
      if (input.action === 'publish') notify('已发布到 #' + input.issueId)
    } catch (e) {
      if (op !== pending) return
      if (prompt) error = e.message
      else notify(e.message)
    } finally {
      if (op === pending) { pending = null; redraw() }
    }
  }
  function sync(view) {
    const { thread, state, ready } = view
    const items = ready && state.issues
    if (!root && !items) return
    const issue = items && items.find(item => item.threadIds.includes(thread?.id))
    const active = items && items.find(item => item.id === pageId)
    if (!items || sourceId !== thread?.id || ownerId !== issue?.id || (pageId && !active)) cancel()
    if (!active || sourceId !== thread?.id) pageId = null
    sourceId = thread?.id
    ownerId = issue?.id
    // Streaming messages and tool output don't affect the issue index.
    const needsSources = !!(pageId || prompt?.note || prompt?.threadId)
    const next = items && JSON.stringify([sourceId, pageId, items,
      needsSources && view.drafts, needsSources && state.projects, needsSources && state.threads.map(t => [
        t.id, t.projectId, t.title, t.isDraft, t.status, t.settledAt, t.worktreePath, t.worktreeUnavailable, t.worktreeCleaned,
      ])])
    if (items && signature === next) return
    signature = next
    page.hidden = !pageId
    panel.hidden = !items || !thread || !!pageId
    list.hidden = !items
    page.parentElement.classList.toggle('issue-mode', !!pageId)
    page.parentElement.querySelector('.thread-area').inert = !!pageId
    if (!items) {
      root.unmount()
      root = null
      return
    }
    const sources = needsSources && issueSources(view)
    root ??= createRoot(list)
    root.render(<>
      <IssueList items={items} page={pageId ? active : null} open={open} create={() => ask({ action: 'create' })}/>
      {pageId && createPortal(<IssuePage key={pageId} issue={active} sources={sources} read={workspace.issues}
        close={() => open(null)} ask={ask} jump={jump} drawer={drawer}/>, page)}
      {!panel.hidden && createPortal(<>
        <IssuePanel key={sourceId + ':' + ownerId} view={view} issue={issue} open={open} ask={ask} run={run}/>
        {notice && <div role="status" className="issue-notice">{notice}</div>}
      </>, panel)}
      {prompt && createPortal(<IssueDialog prompt={prompt} submit={run} pending={!!pending} error={error} read={workspace.issues}
        cwd={sources && sources.get(prompt.note?.threadId ?? prompt.threadId)?.cwd} cancel={() => { cancel(); redraw() }}/>, document.body)}
    </>)
  }
  return {
    sync,
    get pageId() { return pageId },
    close() { if (pageId) { cancel(); pageId = null } },
    publish(issueId, messageId, text, selection) {
      const issue = workspace.view().state.issues?.find(item => item.id === issueId && item.threadIds.includes(sourceId))
      if (!pageId && issue) ask({ action: 'publish', threadId: sourceId, issue, messageId, text, selection })
    },
  }
}
