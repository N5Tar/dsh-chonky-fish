// Adapted from T3 Code's MarkdownCodeBlock and incrementalHighlighting (MIT).
import React, { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Check, CodeXml, Copy, Eye, WrapText, X } from 'lucide-react'
import pierreDark from '@pierre/highlights/themes/pierre-dark'
import pierreLight from '@pierre/highlights/themes/pierre-light'
import { FileIcon } from './file-icon.jsx'
import { readableSyntaxTheme } from './algorithms/code-theme.js'
import { copyText } from './actions.js'

const light = readableSyntaxTheme(pierreLight)
const syntaxTheme = () => document.documentElement.dataset.fish === 'dark' ? pierreDark : light
function subscribeTheme(notify) {
  document.addEventListener('fish-appearance-change', notify)
  return () => document.removeEventListener('fish-appearance-change', notify)
}
let engine, loading

// The WebAssembly module is bundled locally. A disabled JIT must not prevent the
// rest of the workbench from loading or affect copying the original source.
function loadHighlights() {
  loading ??= import('@pierre/highlights').then(module => { engine = module }).catch(() => {})
  return loading
}

// Never allocate per-block LiveTokenizer instances: each creates a new
// WebAssembly.Instance + Memory, which exceeds macOS 14 WebKit's 4-fast-memory
// budget and crashes in JavaScriptCore's slow_path_wasm_simd_go_straight_to_bbq_osr.
// Always reuse the single shared highlights instance and preserve unchanged
// line references so memo(Line) keeps completed lines mounted during streaming.
const maxHighlightChars = __WORK_PREVIEW_LIMITS__.highlightChars

function sameLine(a, b) {
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i], right = b[i]
    if (left.content !== right.content || left.color !== right.color ||
        left.bgColor !== right.bgColor || left.fontStyle !== right.fontStyle) return false
  }
  return true
}

function mergeTokenLines(previous, next) {
  if (!previous?.length) return next
  return next.map((tokens, index) => sameLine(previous[index], tokens) ? previous[index] : tokens)
}

// Keep completed lines mounted during streaming. Only trusted token styles are
// applied, and each token's contents remain text even in an HTML fence.
export const Line = memo(function Line({ tokens }) {
  return <span className="line">{tokens.map(({ content, color, bgColor, fontStyle }, i) => (
    <span key={i} style={{
      color, backgroundColor: bgColor,
      fontStyle: fontStyle & 1 ? 'italic' : undefined,
      fontWeight: fontStyle & 2 ? 700 : undefined,
      textDecoration: fontStyle & 8 ? 'line-through' : fontStyle & 4 ? 'underline' : undefined,
    }}>{content}</span>
  ))}</span>
})

const Source = memo(function Source({ code, language }) {
  const theme = useSyncExternalStore(subscribeTheme, syntaxTheme, () => light)
  const [lines, setLines] = useState(null)
  const lang = language === 'gitignore' ? 'ini' : language.toLowerCase()
  useLayoutEffect(() => {
    if (/^(?:text|txt|plain|plaintext)$/.test(lang) || code.length > maxHighlightChars) return setLines(null)
    let stale = false
    function highlight() {
      if (stale || !engine) return
      try {
        if (!engine.isSupportedLanguage(lang)) return setLines(null)
        const next = engine.codeToTokens(code, { lang, theme }).tokens
        setLines(previous => mergeTokenLines(previous, next))
      } catch {
        setLines(null)
      }
    }
    if (engine) highlight()
    else loadHighlights().then(highlight)
    return () => { stale = true }
  }, [code, lang, theme])
  return <div className="chat-markdown-shiki">
    <pre tabIndex={0}><code>{lines ? lines.map((tokens, i) =>
      <React.Fragment key={i}>{i > 0 && '\n'}<Line tokens={tokens} /></React.Fragment>
    ) : code}</code></pre>
  </div>
})

const icons = { wrap: WrapText, copy: Copy, copied: Check, failed: X, source: CodeXml, preview: Eye }

function Action({ label, icon, pressed, onClick }) {
  const Icon = icons[icon]
  return <button type="button" title={label} aria-label={label} aria-pressed={pressed} onClick={onClick}>
    <Icon aria-hidden="true" />
  </button>
}

export function CodeBlock({ code, language = 'text', title, streaming, preview }) {
  const diagram = language === 'mermaid'
  const [wrap, setWrap] = useState(true)
  const [previewOverride, setPreview] = useState(null)
  const [copy, setCopy] = useState('copy')
  const timer = useRef()
  useEffect(() => () => clearTimeout(timer.current), [])
  async function handleCopy() {
    const copied = await copyText(code.endsWith('\n') ? code.slice(0, -1) : code)
    setCopy(copied ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopy('copy'), 1200)
  }
  const canPreview = !!preview && !streaming
  const rendered = canPreview && (previewOverride ?? diagram)
  return <div className="chat-markdown-codeblock" dir="ltr" data-language={language}
    data-wrap={wrap && !rendered} data-diagram={rendered && diagram}>
    <div className="chat-markdown-codeblock-header">
      <span className="code-title" aria-label={title || language} title={title ? title + ' · ' + language : language}>
        <FileIcon path={title} language={language} />
        {title && <span className="truncate">{title}</span>}
      </span>
      <span role="toolbar" aria-label="代码块操作">
        {!rendered && <Action label={wrap ? '关闭自动换行' : '自动换行'} icon="wrap"
          pressed={wrap} onClick={() => setWrap(!wrap)} />}
        {canPreview && <Action label={rendered ? '显示源码' : diagram ? '显示图表' : '预览 Markdown'}
          icon={rendered ? 'source' : 'preview'} pressed={rendered} onClick={() => setPreview(!rendered)} />}
        <Action label={copy === 'copied' ? '已复制' : copy === 'failed' ? '复制失败' : '复制代码'}
          icon={copy} onClick={handleCopy} />
      </span>
    </div>
    {rendered ? <div className="code-preview">{preview}</div> :
      <Source code={code} language={language} />}
  </div>
}
