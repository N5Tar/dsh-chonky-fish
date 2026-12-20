import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, rmSync } from 'node:fs'
import { shellInstructions } from './tool-socket.js'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

const { work, files } = DESKTOP
const publishName = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.html$/

// Scoped application context only. Never write a skill, project instructions or CLI config.
export function visualInstructions(withTool) {
  const layout = `ChonkyFish can display interactive HTML in this work conversation. For a requested dashboard, chart, mockup or other in-chat visual, or to illustrate a data trend or comparison, show the finished visual here. Respect requests for source code or project changes instead. Never start a server for in-chat visuals.
Use one self-contained HTML document with <!doctype html>, <html>, a descriptive <title>, inline CSS/JavaScript, and </html>. It runs offline in a sandbox. Use inline SVG, canvas, data images and built-in browser APIs. Use responsive layout (~360 to ${work.visualPreview.width}px), natural height, fixed chart heights, no vh or 100% page height. Theme CSS variables: --background, --foreground, --muted-foreground, --card, --border, --accent, --chart-1 to --chart-6, --radius, --font-sans. The viewer adds an 8px gutter.`
  const tool = `Use the shell to write the document to "$CHONKYFISH_VISUAL_DIR/page.html". Run "$CHONKYFISH_VISUAL" preview "$CHONKYFISH_VISUAL_DIR/page.html" first. Check the returned screenshot path, height and consoleMessages, fix issues, then run "$CHONKYFISH_VISUAL" render "$CHONKYFISH_VISUAL_DIR/page.html" once. Both commands also accept - for stdin. A published:true result embeds the page automatically. Do not repeat the HTML or paths in your reply. These variables are valid only during this turn.`
  const inline = 'Output the entire interactive HTML in a single fish-html fenced block. Never split a page between messages.'
  return layout + '\n' + (withTool ? shellInstructions(tool).replaceAll('"$CHONKYFISH_VISUAL_DIR/', process.platform === 'win32' ? '"$env:CHONKYFISH_VISUAL_DIR/' : '"$CHONKYFISH_VISUAL_DIR/') + '\nIf the command is unavailable, ' + inline : inline)
}

// Import only completed publications from the current turn. Never follow a
// model-supplied path or a symlink. Scratch files and PNGs are not messages.
function readPage(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform === 'win32'
          ? !lstatSync(path).isFile() || lstatSync(path).ino !== stat.ino : stat.uid !== process.getuid()) ||
        stat.size <= 0 || stat.size > work.visualMaxBytes) return
    const data = Buffer.alloc(stat.size)
    if (readSync(fd, data, 0, stat.size, 0) !== stat.size || data.includes(0)) return
    const html = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (html.trim() && Buffer.byteLength(JSON.stringify(html)) <= work.historyBytes - work.maxRequestBytes) return html
  } catch { /* A partial or malformed document never breaks a work turn. */ }
  finally { if (fd !== undefined) closeSync(fd) }
}

export function createVisualSession(tool, onEvent, signal, previous) {
  const fallback = { instructions: visualInstructions(false), onEvent }
  if (!tool || !isAbsolute(tool) || basename(tool) !== files.workVisual) return fallback
  let directory, owner
  try {
    if (!lstatSync(tool).isFile()) return fallback
    // The CLI retains its environment. Recreate the private path exclusively,
    // with a fresh owner, callbacks and lifetime for each turn.
    if (previous) {
      mkdirSync(previous, { mode: 0o700 })
      directory = previous
    } else directory = mkdtempSync(join(realpathSync(tmpdir()), files.visualTempPrefix))
    owner = lstatSync(directory)
  } catch { return fallback }
  const seen = new Set()
  function current() {
    try {
      const actual = lstatSync(directory)
      return actual.isDirectory() && actual.dev === owner.dev && actual.ino === owner.ino && (process.platform === 'win32' || !(actual.mode & 0o077))
    } catch { return false }
  }
  let bytes = 0
  function collect() {
    if (signal.aborted || !current() || bytes >= work.maxTimelineBytes) return
    let items
    try { items = readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const item of items) {
      if (!item.isFile() || !publishName.test(item.name) || seen.has(item.name)) continue
      seen.add(item.name)
      const html = readPage(join(directory, item.name))
      if (!html) continue
      bytes += Buffer.byteLength(JSON.stringify(html))
      if (bytes > work.maxTimelineBytes) return
      onEvent({ type: 'visual', text: html })
    }
  }
  return {
    instructions: visualInstructions(true),
    environment: { CHONKYFISH_VISUAL: tool, CHONKYFISH_VISUAL_DIR: directory },
    onEvent(event) {
      onEvent(event)
      if (event.type === 'step' && event.status === 'completed') collect()
    },
    collect,
    close() {
      // An inaccessible scratch file must not change the outcome of completed work.
      try { if (current()) rmSync(directory, { recursive: true, force: true }) } catch {}
    },
  }
}
