// Adapted from T3 Code's MermaidDiagram.tsx (MIT, see ../T3-LICENSE.txt).
import React, { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

const colors = {
  bg: 'surface-solid', fg: 'ink', muted: 'ink-secondary', line: 'ink-secondary',
  surface: 'bg-canvas', 'surface-alt': 'accent-soft', border: 'ink-tertiary',
  accent: 'accent', critical: 'danger',
}

// Pele inserts a KaTeX label as <foreignObject><div><math>…</math></div>.
// No other HTML, annotation, HTML-producing macros or external images are needed.
const mathTags = new Set('math menclose mfrac mi mlabeledtr mn mo mover mpadded mphantom mroot mrow mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover'.split(' '))
const mathAttrs = new Set('accent accentunder columnalign columnlines columnspacing depth displaystyle fence largeop linebreak linethickness lspace mathbackground mathcolor mathsize mathvariant maxsize minsize notation rowlines rowspacing rspace scriptlevel separator stretchy voffset'.split(' '))

function mathLabels(katex) {
  const labels = new Map()
  return (tex, size) => {
    const key = size + ':' + tex
    if (labels.has(key)) return labels.get(key)
    const probe = document.createElement('div')
    probe.className = 'diagram-math-probe'
    probe.style.fontSize = size + 'px'
    document.body.append(probe)
    let label = null
    try {
      katex.render(tex, probe, {
        output: 'mathml', displayMode: true, trust: false, throwOnError: true,
        strict: 'ignore', maxSize: 20, maxExpand: 1000,
      })
      const math = probe.querySelector('math')
      math.querySelector('annotation')?.remove()
      const { width, height } = math.getBoundingClientRect()
      label = { html: math.outerHTML, width, height }
    } catch { /* Pele displays the original TeX when a label cannot be laid out. */ }
    finally { probe.remove() }
    labels.set(key, label)
    return label
  }
}

async function diagramImage(source) {
  const [{ renderAsync }, { default: purifier }, katex] = await Promise.all([
    import('pele/lazy'), import('dompurify'), source.includes('$$') ? import('katex') : null,
  ])
  const { svg } = await renderAsync(source.trim(), {
    links: false, images: false, autoDirection: false, responsive: false,
    math: katex ? mathLabels(katex) : undefined,
  })
  const fragment = purifier.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_ATTR: ['href', 'xlink:href', 'src', 'srcset'],
    FORBID_TAGS: ['a', 'img', 'image', 'script', 'style', 'use'],
    RETURN_DOM_FRAGMENT: true,
    ...(katex && {
      ADD_TAGS: ['foreignObject', 'div', ...mathTags],
      ADD_ATTR: (attr, tag) => mathTags.has(tag) && mathAttrs.has(attr),
      HTML_INTEGRATION_POINTS: { foreignobject: true },
    }),
  })
  const image = fragment.firstElementChild
  if (!(image instanceof SVGSVGElement)) throw new Error('无效图表')
  // The SVG stays in an image document, never in the privileged work page DOM.
  const theme = getComputedStyle(document.body)
  for (const [token, name] of Object.entries(colors)) {
    image.style.setProperty('--pele-' + token, theme.getPropertyValue('--cf-' + name))
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(image))
}

export function Preview({ src, close, alt = 'Mermaid 图表', index = 0, count = 1, change }) {
  const dialog = useRef(null)
  const [zoom, setZoom] = useState(false)
  useEffect(() => { dialog.current.showModal() }, [])
  function move(direction) {
    setZoom(false)
    change((index + direction + count) % count)
  }
  return (
    <dialog ref={dialog} className="diagram-preview" aria-label={alt + '预览'} onClose={close}
      onKeyDown={event => {
        event.stopPropagation()
        if (count > 1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault()
          move(event.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
      onClick={event => { if (event.target === dialog.current) dialog.current.close() }}>
      <button type="button" className="tool-icon" aria-label="关闭预览" onClick={() => dialog.current.close()}>×</button>
      {count > 1 && <>
        <span className="gallery-count" aria-live="polite">{index + 1} / {count}</span>
        <button type="button" className="gallery-prev" aria-label="上一张" onClick={() => move(-1)}><ChevronLeft /></button>
        <button type="button" className="gallery-next" aria-label="下一张" onClick={() => move(1)}><ChevronRight /></button>
      </>}
      <div key={src}>
        <button type="button" aria-label={zoom ? (change ? '缩小图片' : '缩小图表') : '放大细节'} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <img src={src} alt={alt} />
        </button>
      </div>
    </dialog>
  )
}

export function Diagram({ code, fallback }) {
  const [result, setResult] = useState(null)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    let cancelled = false
    diagramImage(code).then(
      src => { if (!cancelled) setResult({ code, src }) },
      () => { if (!cancelled) setResult({ code }) },
    )
    return () => { cancelled = true }
  }, [code])
  if (result?.code !== code) return <div className="diagram-loading" role="status">正在绘制图表…</div>
  if (!result.src) return <>
    <div className="diagram-error" role="status">无法绘制图表，已显示源码。</div>
    {fallback ?? <pre>{code}</pre>}
  </>
  return (
    <div className="chat-markdown-mermaid" data-markdown-mermaid="">
      <button type="button" aria-label="放大图表" onClick={() => setExpanded(true)}>
        <img src={result.src} alt="Mermaid 图表" onError={() => setResult({ code })} />
      </button>
      {expanded && <Preview src={result.src} close={() => setExpanded(false)} />}
    </div>
  )
}
