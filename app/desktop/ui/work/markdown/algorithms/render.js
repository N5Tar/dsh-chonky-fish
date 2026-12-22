// Adapted from T3 Code's chat/markdownRenderer.ts. Cache immutable output only,
// never a progressively growing series of partial replies.
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { wordsHast } from './t3/wordsHast.ts'
import { shouldPreserveAssistantLineBreaks } from './t3/prose.ts'
import { linkProseFiles } from './destination.js'

const blockTags = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul',
])
const skipWrap = new Set(['pre', 'code', 'script', 'style', 'svg'])
const isBlock = child => child?.type === 'element' && blockTags.has(child.tagName)

// WebKit places bare text siblings of a block child (such as a tight <li> with
// a nested <ul>) into an anonymous RenderBlockFlow that cannot match any
// ::highlight() selector. Wrap those text nodes in a real <span> so selection
// and citation highlights paint continuously across the entire line.
export function wrapAnonymousText(node) {
  if (!node?.children?.length) return
  if (node.type === 'element' && skipWrap.has(node.tagName)) return
  const hasBlock = node.children.some(isBlock)
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]
    if (child.type === 'element') {
      wrapAnonymousText(child)
    } else if (hasBlock && child.type === 'text') {
      const wrap = /\S/.test(child.value) ||
        (child.value && !/[\r\n]/.test(child.value) &&
          i > 0 && i + 1 < node.children.length && !isBlock(node.children[i - 1]) && !isBlock(node.children[i + 1]))
      if (wrap) node.children[i] = { type: 'element', tagName: 'span', properties: {}, children: [child] }
    }
  }
}

export function createMarkdownRenderer(components) {
  const cache = new Map()
  const cost = key => key.length + __MARKDOWN_ENTRY_OVERHEAD__
  let used = 0
  return (source, user, breaks, complete) => {
    const key = (user ? 'u' : breaks ? 'b' : 'a') + source
    if (cache.has(key)) {
      const cached = cache.get(key)
      cache.delete(key)
      cache.set(key, cached)
      return cached
    }
    const tree = wordsHast(source, {
      math: !user, breaks, escapeHtml: user, insights: !user && source.includes('★ Insight'),
      extensions: user ? { userMessage: true, leadingWhitespace: true } : {},
    })
    linkProseFiles(tree)
    wrapAnonymousText(tree)
    const result = toJsxRuntime(tree, {
      Fragment, jsx, jsxs, components, passKeys: true, passNode: true, ignoreInvalidStyle: true,
    })
    if (complete && cost(key) <= __MARKDOWN_CACHE_CHARS__ / 4) {
      cache.set(key, result)
      used += cost(key)
      for (const oldest of cache.keys()) {
        if (used <= __MARKDOWN_CACHE_CHARS__) break
        cache.delete(oldest)
        used -= cost(oldest)
      }
    }
    return result
  }
}

export function preserveBreaks(text, user) {
  return user || shouldPreserveAssistantLineBreaks(text)
}
