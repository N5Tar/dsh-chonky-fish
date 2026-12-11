/**
 * 桌面版鱼鱼的内置工具集：对齐 DSH / Pi 的工具名、参数和输出结构，
 * 让 ABS 探索证据识别（browseEvidenceKey、read/write/edit/web_search/read_image）可直接复用。
 *
 * 全权限执行：按启动用户权限直接运行，没有沙箱或交互确认，仅保留超时、输出截断与取消保护。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'

const DEFAULT_BASH_TIMEOUT_MS = 120_000
const MAX_BASH_TIMEOUT_MS = 600_000
const DEFAULT_WEB_TIMEOUT_MS = 15_000
const MAX_BASH_CAPTURE_BYTES = 512 * 1024
const MAX_BASH_OUTPUT_CHARS = 12_000
const MAX_READ_FILE_BYTES = 2 * 1024 * 1024
const MAX_READ_OUTPUT_CHARS = 12_000
const MAX_FETCH_BYTES = 1024 * 1024

const READ_ONLY_TOOL_NAMES = new Set(['read', 'read_image', 'web_search', 'web_fetch'])

function resolveUserPath(rawPath, workspace) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return ''
  const trimmed = rawPath.trim()
  const expanded = trimmed === '~' || trimmed.startsWith('~/')
    ? homedir() + trimmed.slice(1)
    : trimmed
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(workspace || process.cwd(), expanded)
}

function truncateText(value, limit) {
  const text = String(value || '')
  if (text.length <= limit) return { text, truncated: false }
  return {
    text: text.slice(0, limit) + `\n…（输出已截断，原长 ${text.length} 字符）`,
    truncated: true,
  }
}

function combineSignal(signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('请求超时'))
  }, timeoutMs)
  timer.unref?.()
  const onAbort = () => controller.abort(signal.reason)
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    },
  }
}

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function detectAntiBotChallenge(status, html) {
  const lower = String(html || '').toLowerCase()
  const challengeMarkers = [
    'anomaly.js',
    'challenge-form',
    'cf-turnstile',
    'cf-chl-',
    'challenge-platform',
    'g-recaptcha',
    'h-captcha',
    'hcaptcha',
    'are you a robot',
    'bots use duckduckgo',
    'please complete the following challenge',
    'verify you are human',
  ]
  if (challengeMarkers.some(marker => lower.includes(marker))) return true
  if ((status === 403 || status === 429 || status === 503) && /captcha|challenge|robot|blocked/i.test(lower)) {
    return true
  }
  return false
}

function unwrapSearchUrl(rawHref) {
  const decoded = decodeHtmlEntities(String(rawHref || '').trim())
  if (!decoded) return ''
  try {
    const normalized = decoded.startsWith('//') ? 'https:' + decoded : decoded
    const parsed = new URL(normalized, 'https://html.duckduckgo.com')
    const uddg = parsed.searchParams.get('uddg')
    if (uddg) {
      const target = new URL(uddg)
      return ['http:', 'https:'].includes(target.protocol) ? target.toString() : ''
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) return ''
    if (parsed.hostname.endsWith('duckduckgo.com') && parsed.pathname.startsWith('/y.js')) return ''
    return parsed.toString()
  } catch {
    return ''
  }
}

export function parseDuckDuckGoHtml(html, limit = 5) {
  const sources = []
  const seen = new Set()
  const source = String(html || '')
  const linkPattern = /<a\b([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi
  let match
  while ((match = linkPattern.exec(source)) !== null) {
    const attrs = match[1]
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i)
    const url = unwrapSearchUrl(hrefMatch?.[1] || '')
    if (!url || seen.has(url)) continue
    const title = stripTags(match[2])
    const lookahead = source.slice(match.index + match[0].length, match.index + match[0].length + 2500)
    const nextResultIndex = lookahead.search(/<a\b[^>]*class=["'][^"']*result__a[^"']*["']/i)
    const block = nextResultIndex >= 0 ? lookahead.slice(0, nextResultIndex) : lookahead
    const snippetMatch = block.match(/<(?:a|div|span)\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i)
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : ''
    seen.add(url)
    sources.push({
      url,
      ...(title ? { title } : {}),
      ...(snippet ? { snippet } : {}),
    })
    if (sources.length >= limit) break
  }
  return sources
}

function htmlToReadableText(html) {
  const source = String(html || '')
  const titleMatch = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch ? stripTags(titleMatch[1]) : ''
  const cleaned = source
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  const text = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, text }
}

function parseImageInfo(buffer) {
  if (buffer.length >= 24 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { type: 'png', mimeType: 'image/png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  if (buffer.length >= 10 && (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return { type: 'gif', mimeType: 'image/gif', width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
  }
  if (buffer.length >= 26 && buffer.subarray(0, 2).toString('ascii') === 'BM') {
    return { type: 'bmp', mimeType: 'image/bmp', width: buffer.readInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) }
  }
  if (buffer.length >= 16 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buffer.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      return {
        type: 'webp',
        mimeType: 'image/webp',
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      }
    }
    if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21)
      return {
        type: 'webp',
        mimeType: 'image/webp',
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      }
    }
    if (chunk === 'VP8X' && buffer.length >= 30) {
      return {
        type: 'webp',
        mimeType: 'image/webp',
        width: 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)),
        height: 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)),
      }
    }
    return { type: 'webp', mimeType: 'image/webp', width: null, height: null }
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1
        continue
      }
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1
      if (offset >= buffer.length) break
      const marker = buffer[offset]
      offset += 1
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue
      if (offset + 2 > buffer.length) break
      const length = buffer.readUInt16BE(offset)
      if (length < 2 || offset + length > buffer.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && length >= 7) {
        return {
          type: 'jpeg',
          mimeType: 'image/jpeg',
          height: buffer.readUInt16BE(offset + 3),
          width: buffer.readUInt16BE(offset + 5),
        }
      }
      offset += length
    }
    return { type: 'jpeg', mimeType: 'image/jpeg', width: null, height: null }
  }
  const head = buffer.subarray(0, 512).toString('utf8').trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
    const widthMatch = head.match(/\bwidth=["'](\d+(?:\.\d+)?)/i)
    const heightMatch = head.match(/\bheight=["'](\d+(?:\.\d+)?)/i)
    return {
      type: 'svg',
      mimeType: 'image/svg+xml',
      width: widthMatch ? Number(widthMatch[1]) : null,
      height: heightMatch ? Number(heightMatch[1]) : null,
    }
  }
  return { type: 'unknown', mimeType: 'application/octet-stream', width: null, height: null }
}

function createBashTool({ workspace, defaultTimeoutMs, maxTimeoutMs }) {
  return {
    name: 'bash',
    description: '在工作区（默认小鱼塘）直接执行 shell 命令。全权限运行，无沙箱，请谨慎修改重要文件；默认超时 120 秒，最长 600 秒。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的 bash 命令' },
        workdir: { type: 'string', description: '可选工作目录，默认是小鱼塘工作区' },
        timeout: { type: 'number', description: '超时时间（秒），默认 120，上限 600' },
      },
      required: ['command'],
    },
    output: {
      render: (_args, value) => {
        if (!value || typeof value !== 'object') return [{ type: 'text', text: String(value ?? '') }]
        const parts = []
        if (value.output) parts.push(value.output)
        if (value.timedOut) parts.push(`命令执行超时（${Math.round(value.timeoutMs / 1000)}s）`)
        else if (value.aborted) parts.push('命令已取消')
        else if (value.error && !value.output) parts.push(value.error)
        else if (typeof value.exitCode === 'number' && value.exitCode !== 0) parts.push(`[退出码 ${value.exitCode}]`)
        return [{ type: 'text', text: parts.join('\n') || '(无输出)' }]
      },
    },
    async execute(args = {}, exec = {}) {
      const command = typeof args.command === 'string' ? args.command : ''
      if (!command.trim()) return { ok: false, error: 'command 不能为空', exitCode: 1, output: '' }
      const rawDir = typeof args.workdir === 'string' && args.workdir.trim()
        ? args.workdir
        : typeof args.cwd === 'string' && args.cwd.trim()
          ? args.cwd
          : ''
      const cwd = rawDir ? resolveUserPath(rawDir, workspace) : resolve(workspace || process.cwd())
      if (!rawDir && !existsSync(cwd)) mkdirSync(cwd, { recursive: true })
      try {
        if (!statSync(cwd).isDirectory()) return { ok: false, error: `工作目录不是文件夹：${cwd}`, workdir: cwd, exitCode: 1, output: '' }
      } catch {
        return { ok: false, error: `工作目录不存在：${cwd}`, workdir: cwd, exitCode: 1, output: '' }
      }
      const requestedSec = Number(args.timeout)
      const timeoutMs = Number.isFinite(requestedSec) && requestedSec > 0
        ? Math.min(maxTimeoutMs, Math.max(10, Math.round(requestedSec * 1000)))
        : defaultTimeoutMs

      if (exec?.signal?.aborted) {
        return { ok: false, aborted: true, timedOut: false, timeoutMs, workdir: cwd, exitCode: null, stdout: '', stderr: '', output: '' }
      }

      const shell = process.platform === 'win32'
        ? (process.env.COMSPEC || 'cmd.exe')
        : (existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh')
      const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command]

      return new Promise(resolveRun => {
        const child = spawn(shell, shellArgs, {
          cwd,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdoutBytes = 0
        let stderrBytes = 0
        const stdoutChunks = []
        const stderrChunks = []
        let captureTruncated = false
        let timedOut = false
        let aborted = false
        let settled = false
        let killGrace = null

        const terminateTree = () => {
          if (process.platform !== 'win32' && child.pid) {
            try { process.kill(-child.pid, 'SIGTERM') } catch { /* ignore */ }
          }
          try { child.kill('SIGTERM') } catch { /* ignore */ }
          if (!killGrace) {
            killGrace = setTimeout(() => {
              if (process.platform !== 'win32' && child.pid) {
                try { process.kill(-child.pid, 'SIGKILL') } catch { /* ignore */ }
              }
              try { child.kill('SIGKILL') } catch { /* ignore */ }
            }, 300)
            killGrace.unref?.()
          }
        }

        const timer = setTimeout(() => {
          timedOut = true
          terminateTree()
        }, timeoutMs)
        timer.unref?.()

        const onAbort = () => {
          aborted = true
          terminateTree()
        }
        exec?.signal?.addEventListener?.('abort', onAbort, { once: true })

        const collect = (chunks, currentBytes, chunk, setter) => {
          if (currentBytes >= MAX_BASH_CAPTURE_BYTES) {
            captureTruncated = true
            return
          }
          const remain = MAX_BASH_CAPTURE_BYTES - currentBytes
          if (chunk.length > remain) {
            chunks.push(chunk.subarray(0, remain))
            setter(MAX_BASH_CAPTURE_BYTES)
            captureTruncated = true
          } else {
            chunks.push(chunk)
            setter(currentBytes + chunk.length)
          }
        }

        child.stdout?.on('data', chunk => collect(stdoutChunks, stdoutBytes, chunk, v => { stdoutBytes = v }))
        child.stderr?.on('data', chunk => collect(stderrChunks, stderrBytes, chunk, v => { stderrBytes = v }))

        const finish = (exitCode, spawnError) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (killGrace) clearTimeout(killGrace)
          exec?.signal?.removeEventListener?.('abort', onAbort)
          const stdout = Buffer.concat(stdoutChunks).toString('utf8')
          const stderr = Buffer.concat(stderrChunks).toString('utf8')
          const combinedRaw = [stdout, stderr].filter(Boolean).join(stdout && stderr && !stdout.endsWith('\n') ? '\n' : '')
          const truncatedResult = truncateText(combinedRaw, MAX_BASH_OUTPUT_CHARS)
          const output = captureTruncated && !truncatedResult.truncated
            ? truncatedResult.text + '\n…（进程输出超过 512KB 上限，已截断）'
            : truncatedResult.text
          resolveRun({
            ok: !spawnError && !timedOut && !aborted && exitCode === 0,
            exitCode: spawnError ? null : exitCode,
            stdout,
            stderr,
            output,
            truncated: captureTruncated || truncatedResult.truncated,
            timedOut,
            aborted,
            timeoutMs,
            workdir: cwd,
            ...(spawnError ? { error: String(spawnError.message || spawnError) } : {}),
          })
        }

        child.once('error', error => finish(null, error))
        child.once('close', code => finish(code, null))
      })
    },
  }
}

function createReadTool({ workspace }) {
  return {
    name: 'read',
    description: '读取文本文件内容，返回带行号的行片段（相对路径基于工作区）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要读取的文件路径' },
        offset: { type: 'integer', minimum: 1, description: '起始行号（从 1 开始，默认 1）' },
        limit: { type: 'integer', minimum: 1, maximum: 2000, description: '最多读取行数，默认 200' },
      },
      required: ['path'],
    },
    output: {
      render: (_args, value) => {
        if (!value?.ok) return [{ type: 'text', text: value?.error || '读取失败' }]
        const text = value.lines.map(line => `${line.number}: ${line.text}`).join('\n')
        const tail = value.truncated ? `\n…（已截断，共 ${value.totalLines} 行）` : ''
        return [{ type: 'text', text: (text || '(空文件)') + tail }]
      },
    },
    async execute(args = {}) {
      const target = resolveUserPath(args.path ?? args.file_path, workspace)
      if (!target) return { ok: false, error: 'path 不能为空' }
      let stat
      try { stat = statSync(target) } catch { return { ok: false, path: target, error: `文件不存在：${target}` } }
      if (stat.isDirectory()) return { ok: false, path: target, error: `目标是目录，不能用 read 读取：${target}` }
      if (stat.size > MAX_READ_FILE_BYTES) {
        return { ok: false, path: target, error: `文件过大（${stat.size} 字节），请用 bash 分段查看` }
      }
      const raw = readFileSync(target)
      if (raw.subarray(0, 8192).includes(0)) {
        return { ok: false, path: target, error: '文件包含二进制内容，不能按文本读取（图片请使用 read_image）' }
      }
      const allLines = raw.toString('utf8').split(/\r?\n/)
      const offset = Number.isInteger(args.offset) && args.offset >= 1 ? args.offset : 1
      const limit = Number.isInteger(args.limit) && args.limit >= 1 ? Math.min(2000, args.limit) : 200
      const startIndex = Math.min(offset - 1, allLines.length)
      const slice = allLines.slice(startIndex, startIndex + limit)
      const lines = []
      let charCount = 0
      let truncated = startIndex + slice.length < allLines.length
      for (let i = 0; i < slice.length; i += 1) {
        const lineText = slice[i].length > 2000 ? slice[i].slice(0, 2000) + '…' : slice[i]
        if (charCount + lineText.length > MAX_READ_OUTPUT_CHARS && lines.length > 0) {
          truncated = true
          break
        }
        charCount += lineText.length + 1
        lines.push({ number: startIndex + i + 1, text: lineText })
      }
      return {
        ok: true,
        path: target,
        totalLines: allLines.length,
        offset,
        limit,
        truncated,
        lines,
      }
    },
  }
}

function createWriteTool({ workspace }) {
  return {
    name: 'write',
    description: '写入或新建文件，自动创建缺失的父目录（相对路径基于工作区）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标文件路径' },
        content: { type: 'string', description: '要写入的完整内容' },
      },
      required: ['path', 'content'],
    },
    output: {
      render: (_args, value) => [{
        type: 'text',
        text: value?.ok
          ? `已写入 ${value.path}（${value.operation === 'create' ? '新建' : '覆盖'}，${value.bytes} 字节）`
          : (value?.error || '写入失败'),
      }],
    },
    async execute(args = {}) {
      const target = resolveUserPath(args.path ?? args.file_path, workspace)
      if (!target) return { ok: false, error: 'path 不能为空' }
      if (typeof args.content !== 'string') return { ok: false, path: target, error: 'content 必须是字符串' }
      const existed = existsSync(target)
      if (existed && statSync(target).isDirectory()) {
        return { ok: false, path: target, error: `目标是目录，不能覆盖为文件：${target}` }
      }
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, args.content, 'utf8')
      return {
        ok: true,
        path: target,
        operation: existed ? 'overwrite' : 'create',
        bytes: Buffer.byteLength(args.content, 'utf8'),
      }
    },
  }
}

function createEditTool({ workspace }) {
  return {
    name: 'edit',
    description: '精确替换文本文件中的指定片段（相对路径基于工作区）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要编辑的文件路径' },
        oldText: { type: 'string', description: '要被替换的原文本' },
        newText: { type: 'string', description: '替换后的新文本' },
        replaceAll: { type: 'boolean', description: '是否替换全部匹配项，默认 false' },
      },
      required: ['path', 'oldText', 'newText'],
    },
    output: {
      render: (_args, value) => [{
        type: 'text',
        text: value?.ok ? `已修改 ${value.path}（替换 ${value.replacements} 处）` : (value?.error || '编辑失败'),
      }],
    },
    async execute(args = {}) {
      const target = resolveUserPath(args.path ?? args.file_path, workspace)
      if (!target) return { ok: false, error: 'path 不能为空' }
      const oldText = typeof args.oldText === 'string' ? args.oldText : args.old_string
      const newText = typeof args.newText === 'string' ? args.newText : args.new_string
      if (typeof oldText !== 'string' || !oldText) return { ok: false, path: target, error: 'oldText 不能为空' }
      if (typeof newText !== 'string') return { ok: false, path: target, error: 'newText 必须是字符串' }
      if (oldText === newText) return { ok: false, path: target, error: 'oldText 与 newText 相同，无需修改' }
      if (!existsSync(target) || statSync(target).isDirectory()) {
        return { ok: false, path: target, error: `文件不存在或为目录：${target}` }
      }
      const source = readFileSync(target, 'utf8')
      const parts = source.split(oldText)
      const occurrences = parts.length - 1
      if (occurrences === 0) return { ok: false, path: target, error: '未在文件中找到匹配的 oldText' }
      if (occurrences > 1 && !args.replaceAll) {
        return { ok: false, path: target, error: `匹配到 ${occurrences} 处，请补充上下文或传入 replaceAll: true` }
      }
      const updated = args.replaceAll ? parts.join(newText) : source.replace(oldText, newText)
      writeFileSync(target, updated, 'utf8')
      return {
        ok: true,
        path: target,
        replacements: args.replaceAll ? occurrences : 1,
        diffs: [{ oldText, newText }],
      }
    },
  }
}

function createReadImageTool({ workspace }) {
  return {
    name: 'read_image',
    description: '读取图片文件的基本信息（格式、尺寸、文件大小），不依赖多模态图片输入。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '图片文件路径（相对路径基于工作区）' },
      },
      required: ['path'],
    },
    output: {
      render: (_args, value) => {
        if (!value?.ok) return [{ type: 'text', text: value?.error || '读取图片失败' }]
        const sizeText = value.width && value.height ? `${value.width}x${value.height}` : '尺寸未知'
        return [{ type: 'text', text: `图片 ${value.path}：类型 ${value.type}（${value.mimeType}），尺寸 ${sizeText}，大小 ${value.bytes} 字节` }]
      },
    },
    async execute(args = {}) {
      const target = resolveUserPath(args.path ?? args.file_path, workspace)
      if (!target) return { ok: false, error: 'path 不能为空' }
      let stat
      try { stat = statSync(target) } catch { return { ok: false, path: target, error: `图片不存在：${target}` } }
      if (stat.isDirectory()) return { ok: false, path: target, error: `目标是目录：${target}` }
      if (stat.size === 0) return { ok: false, path: target, error: `图片文件为空：${target}` }
      const buffer = readFileSync(target)
      const info = parseImageInfo(buffer)
      return {
        ok: true,
        path: target,
        type: info.type,
        mimeType: info.mimeType,
        bytes: stat.size,
        width: info.width,
        height: info.height,
      }
    },
  }
}

function createWebSearchTool({ fetchImpl = fetch, timeoutMs = DEFAULT_WEB_TIMEOUT_MS }) {
  return {
    name: 'web_search',
    description: '通过公开网页搜索结果页检索资料（无需 API Key），返回标题、URL 与摘要。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: '最多返回结果数，默认 5' },
      },
      required: ['query'],
    },
    output: {
      render: (_args, value) => {
        if (!value?.ok) return [{ type: 'text', text: value?.error || '搜索失败' }]
        if (!value.sources.length) return [{ type: 'text', text: '未找到相关搜索结果。' }]
        return [{
          type: 'text',
          text: value.sources.map((item, idx) => `[${idx + 1}] ${item.title || item.url}\n${item.url}${item.snippet ? '\n' + item.snippet : ''}`).join('\n\n'),
        }]
      },
    },
    async execute(args = {}, exec = {}) {
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (!query) return { ok: false, error: 'query 不能为空', sources: [], truncated: false }
      const limit = Number.isInteger(args.limit) && args.limit >= 1 ? Math.min(10, args.limit) : 5
      const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
      const combined = combineSignal(exec?.signal, timeoutMs)
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers: {
            'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          },
          signal: combined.signal,
        })
        const html = await response.text()
        if (detectAntiBotChallenge(response.status, html)) {
          return {
            ok: false,
            query,
            blocked: true,
            error: '搜索被目标站点人机验证或反爬拦截，已停止搜索（不绕过验证）',
            sources: [],
            truncated: false,
          }
        }
        if (!response.ok) {
          return { ok: false, query, error: `搜索请求失败（HTTP ${response.status}）`, sources: [], truncated: false }
        }
        const sources = parseDuckDuckGoHtml(html, limit)
        return { ok: true, query, sources, truncated: false }
      } catch (error) {
        const reason = combined.isTimedOut() ? '搜索请求超时' : `搜索失败：${String(error?.message || error)}`
        return { ok: false, query, error: reason, sources: [], truncated: false }
      } finally {
        combined.cleanup()
      }
    },
  }
}

function createWebFetchTool({ fetchImpl = fetch, timeoutMs = DEFAULT_WEB_TIMEOUT_MS }) {
  return {
    name: 'web_fetch',
    description: '抓取指定 http/https 网页的正文文本。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要读取的网页 URL（仅支持 http/https）' },
        maxChars: { type: 'integer', minimum: 200, maximum: 16000, description: '最大返回字符数，默认 8000' },
      },
      required: ['url'],
    },
    output: {
      render: (_args, value) => {
        if (!value?.ok) return [{ type: 'text', text: value?.error || '网页读取失败' }]
        const header = [value.title, value.url].filter(Boolean).join('\n')
        return [{ type: 'text', text: [header, value.content].filter(Boolean).join('\n\n') }]
      },
    },
    async execute(args = {}, exec = {}) {
      let parsed
      try {
        parsed = new URL(String(args.url || '').trim())
      } catch {
        return { ok: false, error: '无效的 URL' }
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return { ok: false, error: '仅支持 http/https 协议' }
      }
      const maxChars = Number.isInteger(args.maxChars) && args.maxChars >= 200 ? Math.min(16000, args.maxChars) : 8000
      const combined = combineSignal(exec?.signal, timeoutMs)
      try {
        const response = await fetchImpl(parsed.toString(), {
          method: 'GET',
          headers: {
            'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9',
          },
          signal: combined.signal,
        })
        const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
        if (!contentType.includes('text/') && !contentType.includes('json') && !contentType.includes('xml') && contentType !== '') {
          return { ok: false, url: response.url || parsed.toString(), status: response.status, error: `不支持的非文本内容类型：${contentType}` }
        }
        const raw = (await response.text()).slice(0, MAX_FETCH_BYTES)
        if (detectAntiBotChallenge(response.status, raw)) {
          return { ok: false, url: response.url || parsed.toString(), blocked: true, error: '目标网页触发了人机验证或反爬拦截，已停止读取（不绕过验证）' }
        }
        if (!response.ok) {
          return { ok: false, url: response.url || parsed.toString(), status: response.status, error: `网页请求失败（HTTP ${response.status}）` }
        }
        let title = ''
        let plainText = raw
        if (contentType.includes('html') || (!contentType && /<html|<body|<title/i.test(raw.slice(0, 1024)))) {
          const parsedHtml = htmlToReadableText(raw)
          title = parsedHtml.title
          plainText = parsedHtml.text
        } else if (contentType.includes('json')) {
          try { plainText = JSON.stringify(JSON.parse(raw), null, 2) } catch { /* keep raw */ }
        }
        const clipped = truncateText(plainText, maxChars)
        return {
          ok: true,
          url: response.url || parsed.toString(),
          status: response.status,
          contentType,
          title,
          content: clipped.text,
          truncated: clipped.truncated,
        }
      } catch (error) {
        return { ok: false, url: parsed.toString(), error: combined.isTimedOut() ? '网页读取超时' : `网页读取失败：${String(error?.message || error)}` }
      } finally {
        combined.cleanup()
      }
    },
  }
}

export function createBuiltinTools({
  workspace = process.cwd(),
  fetchImpl = fetch,
  defaultBashTimeoutMs = DEFAULT_BASH_TIMEOUT_MS,
  maxBashTimeoutMs = MAX_BASH_TIMEOUT_MS,
  webTimeoutMs = DEFAULT_WEB_TIMEOUT_MS,
} = {}) {
  return [
    createBashTool({ workspace, defaultTimeoutMs: defaultBashTimeoutMs, maxTimeoutMs: maxBashTimeoutMs }),
    createReadTool({ workspace }),
    createWriteTool({ workspace }),
    createEditTool({ workspace }),
    createReadImageTool({ workspace }),
    createWebSearchTool({ fetchImpl, timeoutMs: webTimeoutMs }),
    createWebFetchTool({ fetchImpl, timeoutMs: webTimeoutMs }),
  ]
}

export function install(runtime, context = {}) {
  const readOnly = Boolean(context.hostMode?.readOnly ?? runtime.readOnly)
  const workspace = context.resources?.paths?.workspace || process.cwd()
  const allTools = createBuiltinTools({
    workspace,
    fetchImpl: context.fetchImpl || fetch,
    defaultBashTimeoutMs: context.defaultBashTimeoutMs ?? DEFAULT_BASH_TIMEOUT_MS,
    maxBashTimeoutMs: context.maxBashTimeoutMs ?? MAX_BASH_TIMEOUT_MS,
    webTimeoutMs: context.webTimeoutMs ?? DEFAULT_WEB_TIMEOUT_MS,
  })
  const selected = readOnly ? allTools.filter(tool => READ_ONLY_TOOL_NAMES.has(tool.name)) : allTools
  const disposers = selected.map(tool => runtime.tools.register(tool))
  return {
    tools: selected.map(tool => tool.name),
    close() {
      while (disposers.length) {
        const dispose = disposers.pop()
        try { dispose() } catch { /* ignore */ }
      }
    },
  }
}
