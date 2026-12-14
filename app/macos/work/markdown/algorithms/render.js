// Adapted from T3 Code's chat/markdownRenderer.ts. Cache immutable output only,
// never a progressively growing series of partial replies.
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { wordsHast } from './t3/wordsHast.ts'
import { shouldPreserveAssistantLineBreaks } from './t3/prose.ts'
import { linkProseFiles } from './destination.js'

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
