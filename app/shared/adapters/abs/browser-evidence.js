import { homedir } from 'node:os'
import { resolve, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'

const LOOPBACK_CDP_URL = /^wss?:\/\/(127\.0\.0\.1|localhost)[:/]/

/**
 * Split one shell command into words. Returns null for anything that is not a
 * single plain command: operators, newlines, command substitution, or unclosed quotes.
 */
export function shellWords(command) {
  const words = []
  let word = null, quote = null
  const endWord = () => { if (word !== null) { words.push(word); word = null } }
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (ch === '`' || (ch === '$' && command[i + 1] === '(')) return null
    if (quote === "'") { if (ch === "'") quote = null; else word += ch; continue }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && i + 1 < command.length) word += command[++i]
      else word += ch
      continue
    }
    if (ch === "'" || ch === '"') { quote = ch; word ??= ''; continue }
    if (ch === '\\') { if (i + 1 >= command.length) return null; word = (word ?? '') + command[++i]; continue }
    if (ch === '\n' || ch === '\r' || ';&|<>()'.includes(ch)) return null
    if (/\s/.test(ch)) { endWord(); continue }
    word = (word ?? '') + ch
  }
  if (quote !== null) return null
  endWord()
  return words
}

function samePath(raw, workdir, target) {
  const expanded = raw === '~' || raw.startsWith('~/') ? homedir() + raw.slice(1) : raw.replace(/^\$HOME(?=\/|$)/, homedir())
  const absolute = isAbsolute(expanded) ? resolve(expanded)
    : typeof workdir === 'string' && isAbsolute(workdir) ? resolve(workdir, expanded) : null
  return absolute === target
}

/**
 * Browsing evidence: exactly `python3 <cdp.py> <loopback ws url> eval "<expr>"` that
 * succeeded with non-empty output. `goto` only prints a title and does not count.
 * The key is independent of a `path` field: bash results carry no meta path.
 */
export function browseEvidenceKey({ command, workdir } = {}, output, cdpPath) {
  if (!cdpPath || typeof command !== 'string' || typeof output !== 'string') return null
  const words = shellWords(command)
  if (!words || words.length !== 5 || !/^python3?$/.test(words[0]) || words[3] !== 'eval' || !words[4].trim()) return null
  if (!samePath(words[1], workdir, cdpPath) || !LOOPBACK_CDP_URL.test(words[2])) return null
  const body = output.trim()
  if (!body || body === 'null' || body === 'undefined' || body.includes('Traceback')) return null
  return createHash('sha256').update('browse' + words[4] + output).digest('hex')
}
