import { stripVTControlCharacters } from 'node:util'
import { localImagePath } from './image-path.js'

// Tool output is for display only. Keep terminal controls out of SQLite and
// mask common credential formats before projection, including command lines.
function display(value) {
  return stripVTControlCharacters(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1•••@')
    .replace(/(\b(?:bearer|basic)\s+)[\w.+/=-]+/gi, '$1•••')
    .replace(/((?:\b|_)(?:api[_-]?key|(?:access[_-]?|refresh[_-]?|auth[_-]?)?token|password|secret)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s&,;]+)/gi, '$1•••')
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,})/g, '•••')
    .toWellFormed()
}

function clip(text, max) {
  if (text.length <= max) return text
  const omission = '\n… 已省略部分输出 …\n'
  const start = Math.floor((max - omission.length) / 2)
  return (text.slice(0, start) + omission + text.slice(start + omission.length - max)).toWellFormed()
}

// Only a typed CLI path may identify a read outside the checkout. Never
// turn prose, a redacted string, a remote URL or a tool's raw output into one.
export function viewedImagePath(value, limits) {
  const path = localImagePath(value)
  if (path && path.length <= limits.maxPathChars && !path.includes('•••') && display(path) === path) return path
}

export function appIdentifier(value, limits) {
  const id = typeof value === 'string' && value.trim()
  if (id && id.length <= limits.maxAppIdentifierChars && /^[A-Za-z0-9._-]+$/u.test(id)) return id
}

export function stepContent(event, limits) {
  const image = viewedImagePath(event.viewedImagePath, limits)
  const appId = event.kind === 'computer' && appIdentifier(event.appId, limits)
  const line = text => display(text || '').replace(/\s+/g, ' ').trim()
  const title = line(event.title) || '工具步骤'
  const summary = event.kind === 'command' ? display(event.summary || '').trim() : line(event.summary)
  const short = text => text.length <= limits.maxStepSummaryChars ? text :
    text.slice(0, limits.maxStepSummaryChars - 1).toWellFormed() + '…'
  return {
    ...(appId && { appId }),
    ...(image && { viewedImagePath: image }),
    title: short(title), summary: short(summary),
    detail: clip(display(event.detail || ''), limits.maxStepChars),
    exitCode: Number.isSafeInteger(event.exitCode) ? event.exitCode : null,
    durationMs: Number.isFinite(event.durationMs) && event.durationMs >= 0 && event.durationMs <= Number.MAX_SAFE_INTEGER
      ? Math.round(event.durationMs) : null,
  }
}
