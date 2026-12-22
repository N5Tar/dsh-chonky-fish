import React, { Component, createContext, memo, useContext, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BookmarkPlus, GitFork, Pencil, RotateCw, Reply as ReplyIcon, Info, Lightbulb, MessageSquareWarning, OctagonAlert, Star, TriangleAlert } from 'lucide-react'
import { copyableDraftText, decodeDraft, fileName } from '../../../work/algorithms/composer.js'
import { citationParts } from '../../../work/algorithms/citations.js'
import { t, useLocale } from '../../i18n.js'
import { responseLabel, responseTime } from '../algorithms/response.js'
import { fileHref } from '../composer-files.js'
import { copyText } from './actions.js'
import { flushSync } from 'react-dom'
import { createMarkdownRenderer, preserveBreaks } from './algorithms/render.js'
import { destination, imageSource, referenceHref } from './algorithms/destination.js'
import { splitMarkdownBlocks } from './algorithms/t3/markdownStreamBlocks.ts'
import { handleMarkdownFragmentClick } from './algorithms/t3/markdownFragments.ts'
import { hastPlainTextDeep } from './algorithms/t3/markdownHast.logic.ts'
import { extractFenceLanguage, extractFenceTitle, extractPreCodeMeta, isClosedCodeFence } from './algorithms/t3/codeFence.ts'
import { maskMarkdownFrontmatter } from './algorithms/t3/prose.ts'
import { CodeBlock } from './code-block.jsx'
import { Diagram, Preview } from './diagram.jsx'
import { MarkdownTable } from './table.jsx'
import { FileIcon } from './file-icon.jsx'
import { splitVisualBlocks } from './algorithms/visual-blocks.js'
import { VisualFrame } from './visual-frame.jsx'

const Directory = createContext('')
const Block = createContext(null)

function Link({ href, children, id, 'data-footnote-ref': ref, 'data-footnote-backref': back }) {
  useLocale()
  const cwd = useContext(Directory)
  if (href?.startsWith('#')) {
    return <a href={href} id={id} data-footnote-ref={ref} data-footnote-backref={back}
      onClick={event => handleMarkdownFragmentClick(event, href)}>{children}</a>
  }
  const target = destination(href, cwd)
  if (!target) return <>{children}</>
  const ports = window.webkit?.messageHandlers
  if (!(target.path ? ports?.workFiles : ports?.workBrowser)) {
    const plugin = t(target.path ? 'message.pluginFiles' : 'message.pluginBrowser')
    return <span data-link-tooltip={t('message.pluginDisabled', { target: target.path || target.href, plugin })}>{children}</span>
  }
  return <a href={target.href} data-link-tooltip={target.path || target.href} data-line={target.line}
    className={target.path ? 'chat-markdown-file-link' : undefined}>{target.path && <FileIcon path={target.path} />}{children}</a>
}

function InlineCode({ children, node }) {
  const cwd = useContext(Directory)
  const text = typeof children === 'string' ? children : ''
  const href = node.properties.dataInlineCode !== undefined && referenceHref(text)
  const file = href && destination(href, cwd)
  return file
    ? <Link href={href}>{file.path ? text.split('/').at(-1) || text : text}</Link>
    : <code>{children}</code>
}

function Image({ src, alt, node }) {
  useLocale()
  const cwd = useContext(Directory)
  const [failed, setFailed] = useState(null)
  const [retry, retryViewed] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const original = node?.properties.dataLightSrc || src
  const name = alt || node?.properties.dataMarkdownTitle || t('message.imageFallback')
  const inline = /^data:image\/(?:png|gif|webp|jpeg);base64,[a-z\d+/]+=*$/i.test(original)
  const target = inline ? null : destination(original, cwd)
  const sidebar = target?.path && window.webkit?.messageHandlers?.workFiles
  const image = inline ? original : sidebar ? imageSource(target.href, retry === target.href) : null
  function unavailable() {
    // A reply can reuse a screenshot the CLI opened in the macOS temp directory.
    if (sidebar && retry !== target.href && !target.path.startsWith(cwd + '/')) retryViewed(target.href)
    else setFailed(image)
  }
  if (!image || failed === image) {
    return target ? <Link href={target.href}>{name}</Link> : <span>{name}</span>
  }
  return <>
    <button type="button" className="markdown-image" data-preview-href={sidebar ? target.href : undefined}
      aria-label={t(sidebar ? 'message.openInSidebar' : 'message.zoomImage', { name })} onClick={sidebar ? undefined : () => setExpanded(true)}>
      <img src={image} alt={name} onError={unavailable} />
    </button>
    {expanded && <Preview src={image} alt={name} close={() => setExpanded(false)} />}
  </>
}

function Pre({ node, children }) {
  const { text, streaming, nested, user } = useContext(Block)
  const child = node.children[0]
  if (child?.tagName !== 'code' || node.children.length !== 1) return <pre>{children}</pre>
  const code = hastPlainTextDeep(child)
  const language = extractFenceLanguage(child.properties.className?.join(' '))
  const title = extractFenceTitle(extractPreCodeMeta(node))
  const incomplete = streaming && !isClosedCodeFence(node, text, code)
  let preview
  if (language === 'mermaid') preview = <Diagram code={code} />
  else if (!user && !nested && /^(?:md|markdown)$/i.test(language)) {
    preview = <div className="chat-markdown"><Markdown text={maskMarkdownFrontmatter(code)} nested /></div>
  }
  return <CodeBlock code={code} language={language} title={title} streaming={incomplete} preview={preview} />
}

const alerts = {
  note: ['message.alert.note', Info], tip: ['message.alert.tip', Lightbulb], important: ['message.alert.important', MessageSquareWarning],
  warning: ['message.alert.warning', TriangleAlert], caution: ['message.alert.caution', OctagonAlert], insight: ['message.alert.insight', Star],
}
function Quote({ children, node, dir }) {
  useLocale()
  const kind = node.properties.dataAlert
  if (!Object.hasOwn(alerts, kind)) return <blockquote dir={dir}>{children}</blockquote>
  const [labelKey, Icon] = alerts[kind]
  return <blockquote dir={dir} data-alert={kind}>
    <div className="alert-title"><Icon aria-hidden="true" />{t(labelKey)}</div>{children}
  </blockquote>
}

const render = createMarkdownRenderer({
  a: Link, pre: Pre, code: InlineCode, table: MarkdownTable, img: Image, blockquote: Quote,
  source: () => null,
  input: ({ checked }) => <input type="checkbox" checked={!!checked} readOnly disabled />,
})

const Source = memo(function Source({ text, user, streaming, breaks, nested }) {
  return <Block.Provider value={{ text, streaming, nested, user }}>
    {render(text, user, breaks, !streaming)}
  </Block.Provider>
})

function Markdown({ text, user = false, streaming = false, nested = false, lineBreaks = false }) {
  // Retain streamed blocks when the turn ends so selections and wrap settings survive.
  const streamed = useRef(false)
  if (streaming) streamed.current = true
  const blocks = streamed.current && !user ? splitMarkdownBlocks(text) ?? [text] : [text]
  const breaks = lineBreaks || preserveBreaks(text, user)
  return blocks.map((source, i) => <Source key={i} text={source} breaks={breaks} user={user}
    nested={nested} streaming={streaming && i === blocks.length - 1} />)
}

function CitationCard({ citation, reveal }) {
  useLocale()
  const flat = value => value.replace(/\s+/g, ' ')
  const { prefix, suffix, text, comment } = citation
  return <div className="sent-citation">
    <button type="button" className="response-card" dir="auto" onClick={() => reveal?.(citation)}
      aria-label={t('message.jumpToCitation', { label: responseLabel(citation) })}>
      <span>{prefix && '…' + flat(prefix)}
        {prefix || suffix ? <mark>{flat(text)}</mark> : flat(text)}
        {suffix && flat(suffix) + '…'}</span>
    </button>
    {comment && <div dir="auto">{comment}</div>}
  </div>
}

const Reply = memo(function Reply({ text, streaming, user, lineBreaks, published, reveal }) {
  useLocale()
  // Parse a document before Words can strip its head or turn indented CSS into code.
  const enabled = !user && !lineBreaks && window.webkit?.messageHandlers?.workVisual
  const parts = enabled && splitVisualBlocks(text, streaming)
  if (enabled && published) return <VisualFrame html={text} title={parts?.find(p => p.type === 'visual')?.title} />
  if (user) {
    const draft = decodeDraft(text)
    const reply = draft.replyTo
    if (draft.files.length || reply || draft.citations || draft.issue || draft.invalidIssue) return <>
      {draft.issue && <div className="sent-issue">#{draft.issue.id} {draft.issue.title}</div>}
      {draft.invalidIssue && <div className="sent-issue">{t('message.invalidIssueRef')}</div>}
      {reply && <button type="button" className="response-card" dir="auto"
        aria-label={t('message.jumpToReply', { label: responseLabel(reply) })} onClick={() => reveal?.(reply)}>
        {!!reply.agents.length && <strong className="truncate">{reply.agents.join(t('composer.listSeparator'))}</strong>}
        <span>{reply.text}</span>
      </button>}
      {!!draft.files.length && <div className="sent-files">{draft.files.map(file => file.kind === 'image'
        ? <Image key={file.path} src={fileHref(file.path)} alt={fileName(file)} />
        : <Link key={file.path} href={fileHref(file.path)}>{file.kind === 'skill' ? '$' : ''}{fileName(file)}</Link>)}</div>}
      {citationParts(draft).map((part, index) => typeof part === 'string'
        ? part.trim() && <Markdown key={index} text={part} user streaming={streaming} lineBreaks={lineBreaks} />
        : <CitationCard key={index} citation={part} reveal={reveal} />)}
    </>
  }
  if (!parts) return <Markdown text={text} user={user} streaming={streaming} lineBreaks={lineBreaks} />
  return parts.map((part, i) => part.type === 'visual'
    ? <VisualFrame key={i} {...part} />
    : <Markdown key={i} text={part.text} streaming={streaming && i === parts.length - 1} />)
})

function CopyReply({ text, titleKey = 'message.copyReply', className = 'copy-reply' }) {
  useLocale()
  const [status, setStatus] = useState('')
  const timer = useRef()
  useEffect(() => () => clearTimeout(timer.current), [])
  async function copy() {
    setStatus(await copyText(text) ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus(''), 1200)
  }
  const label = status === 'copied' ? t('message.copied') : status === 'failed' ? t('message.copyFailed') : t(titleKey)
  return <button className={'tool-icon ' + className} type="button" aria-label={label} data-link-tooltip={label} onClick={copy}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={status === 'copied' ? 'M4 12l5 5L20 6' : status ? 'M5 5l14 14M5 19L19 5' : 'M9 9h12v12H9zM15 6V3H3v12h3'}/>
    </svg>
  </button>
}

function UserActions({ message, actions, copyTextValue }) {
  useLocale()
  return <div className="user-actions">
    {copyTextValue && <CopyReply text={copyTextValue} titleKey="message.copyMessage" className="copy-message" />}
    {actions?.correct &&
      <button className="tool-icon" type="button" aria-label={t('message.correct')} data-link-tooltip={t('message.correctTooltip')}
        disabled={message.forking} aria-busy={message.forking} onClick={() => actions.correct(message.id)}>
        <Pencil aria-hidden="true" />
      </button>}
  </div>
}

function MemoryCitations({ citations }) {
  useLocale()
  const [expanded, setExpanded] = useState(false)
  const entries = Array.isArray(citations?.entries) ? citations.entries : []
  if (!entries.length) return null
  function open(entry) {
    window.dispatchEvent(new CustomEvent('fish-memory-citation', { detail: entry }))
  }
  return <span className="memory-citations">
    <button type="button" className="memory-citations-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>
      {t('message.memoryCitations', { count: entries.length })}
    </button>
    {expanded && <span className="memory-citations-list">
      {entries.map((entry, index) => <button type="button" className="memory-citation-entry" key={entry.path + entry.startLine + index}
        onClick={() => open(entry)}>
        <strong>{entry.path}:{entry.startLine}{entry.endLine && entry.endLine !== entry.startLine ? `-${entry.endLine}` : ''}</strong>
        {entry.note && <small>{entry.note}</small>}
      </button>)}
    </span>}
  </span>
}

function ResponseActions({ message, actions, bodyRef }) {
  useLocale()
  const time = responseTime(message.completedAt)
  const publishLabel = message.issue && t('message.publishToIssue', { id: message.issue.id, title: message.issue.title })
  return <div className="response-actions">
    {actions && message.retry &&
      <button className="tool-icon retry-reply" type="button" disabled={message.retry !== 'ready'}
        onClick={() => actions.retry(message.turnId)} data-link-tooltip={t('message.retryTooltip')}>
        <RotateCw aria-hidden="true" />{t('message.retry')}
      </button>}
    <CopyReply text={message.text} />
    {actions && message.forkable &&
      <button className="tool-icon" type="button" aria-label={t('message.fork')} data-link-tooltip={t('message.fork')}
        disabled={message.forking} aria-busy={message.forking} onClick={() => actions.fork(message.id)}>
        <GitFork aria-hidden="true" />
      </button>}
    {actions && message.status !== 'continuation' &&
      <button className="tool-icon" type="button" aria-label={t('message.reply')} data-link-tooltip={t('message.reply')}
        onClick={() => actions.reply(message, bodyRef.current)}>
        <ReplyIcon aria-hidden="true" />
      </button>}
    {message.issue && actions?.publish &&
      <button className="tool-icon publish-answer" type="button" aria-label={publishLabel} data-link-tooltip={publishLabel}
        onClick={() => actions.publish(message.issue.id, message.id, message.text)}>
        <BookmarkPlus aria-hidden="true" />
      </button>}
    <MemoryCitations citations={message.memoryCitations} />
    {time && <time dateTime={message.completedAt} data-link-tooltip={time.title} aria-label={time.title} data-time={time.text} />}
  </div>
}

class MessageBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <div className="markdown-fallback">{this.props.text}</div> : this.props.children
  }
}

export function FileMarkdown({ text, cwd }) {
  return <MessageBoundary text={text}><Directory.Provider value={cwd}>
    <Markdown text={maskMarkdownFrontmatter(text)} />
  </Directory.Provider></MessageBoundary>
}

// Timeline rows and shared answers use the same DOM, directory resolution
// and renderer. Only the timeline supplies response actions and selection IDs.
export function MessageBody({ message, cwd, streaming = false, lineBreaks = false, actions, readOnly = false }) {
  const body = useRef(null)
  const { role, text } = message
  const user = role === 'user'
  const assistant = role === 'assistant' && !readOnly
  const showActions = assistant && !streaming && !lineBreaks && !message.hideMeta && text.trim()
  const userCopy = user && !readOnly && !lineBreaks ? copyableDraftText(text) : ''
  const showUserActions = user && !readOnly && !lineBreaks && Boolean(userCopy || (actions?.correct && text.trim()))
  return <>
    <div ref={body} className={user ? 'body chat-markdown user-message-markdown' : 'body chat-markdown'}
      data-streaming={streaming ? '' : undefined}
      data-assistant-citation-source={assistant && actions ? message.id : undefined}
      data-publish-issue={assistant && actions ? message.issue?.id : undefined}>
      <MessageBoundary text={text}>
        <Directory.Provider value={cwd}>
          <Reply text={text} user={user} streaming={streaming} lineBreaks={lineBreaks}
            published={role === 'visual'} reveal={actions?.reveal} />
        </Directory.Provider>
      </MessageBoundary>
    </div>
    {showActions && <ResponseActions message={message} actions={actions} bodyRef={body} />}
    {showUserActions && <UserActions message={message} actions={actions} copyTextValue={userCopy} />}
  </>
}

// The native timeline measures scroll anchors immediately after reconciling each reply.
export function mountMessage(row, { lineBreaks = false, actions } = {}) {
  const root = createRoot(row)
  return {
    update(message, streaming, cwd) {
      flushSync(() => root.render(<MessageBody message={message} cwd={cwd} streaming={streaming}
        lineBreaks={lineBreaks} actions={actions} />))
    },
    dispose: () => root.unmount(),
  }
}
