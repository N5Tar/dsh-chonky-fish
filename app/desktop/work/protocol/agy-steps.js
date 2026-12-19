// ACP only guarantees a title and a call id. Project the optional native
// fields into display text without copying arbitrary arguments or metadata.
import { isAbsolute, relative } from 'node:path'
import { viewedImagePath } from '../algorithms/step.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { cuaRegistry } from '../../../../core/modules/cua/registry.js'

const { maxStepChars, maxStepSummaryChars } = DESKTOP.work
const labels = {
  command: '执行命令', read: '读取文件', search: '搜索', list: '列出目录',
  edit: '修改文件', web: '访问网络', mcp: 'MCP 工具', tool: '调用工具',
}
const types = { execute: 'command', read: 'read', search: 'search', edit: 'edit', delete: 'edit', move: 'edit', fetch: 'web' }

function category({ kind, name, mcp }) {
  if (mcp) return 'mcp'
  if (/^(run_command|execute_command)$/i.test(name)) return 'command'
  if (/^(grep_search|find_by_name)$/i.test(name)) return 'search'
  if (/^(view_file|read_file|view_image)$/i.test(name)) return 'read'
  if (/^(list_dir|list_directory|list_files)$/i.test(name)) return 'list'
  if (/^(search_web|read_url_content)$/i.test(name)) return 'web'
  if (/^mcp[_./:]/i.test(name)) return 'mcp'
  return Object.hasOwn(types, kind) ? types[kind] : 'tool'
}

const string = value => typeof value === 'string' ? value : ''
const line = value => string(value).replace(/[\r\n]+/g, ' ').trim().slice(0, maxStepSummaryChars + 1).toWellFormed()
const file = (cwd, path) => isAbsolute(path) ? relative(cwd, path) || '.' : path
const distinct = values => [...new Set(values.filter(Boolean))].join('\n')

// Keep only a bounded snapshot. Some providers resend the entire output on
// every update while others send new text blocks or status-only updates.
function output(previous, next) {
  if (!next || previous?.endsWith(next)) return previous
  const detail = !previous || next.startsWith(previous) ? next : previous + '\n' + next
  // Leave the final truncation, omission label and masking to stepContent.
  return detail.length > 2 * maxStepChars
    ? detail.slice(0, maxStepChars) + detail.slice(-maxStepChars)
    : detail
}

function inputFields(raw) {
  const command = raw?.CommandLine ?? raw?.commandLine ?? raw?.command ?? raw?.cmd ?? raw
  const path = raw?.AbsolutePath ?? raw?.TargetFile ?? raw?.DirectoryPath ?? raw?.SearchPath ?? raw?.path ?? raw?.file_path ?? raw?.filePath
  return {
    command: line(Array.isArray(command) ? command.map(string).join(' ') : command),
    query: line(raw?.Query ?? raw?.query ?? raw?.Pattern ?? raw?.pattern),
    path: line(path), image: viewedImagePath(path, DESKTOP.work),
    url: line(raw?.Url ?? raw?.URL ?? raw?.url),
    cwd: line(raw?.Cwd ?? raw?.cwd),
  }
}

function outputText(raw) {
  if (typeof raw === 'string') return raw
  const blocks = Array.isArray(raw) ? raw : raw?.content
  const content = Array.isArray(blocks) && blocks.filter(b => b?.type === 'text').map(b => string(b.text)).join('\n')
  const streams = distinct([string(raw?.stdout), string(raw?.stderr)])
  const result = streams || content || string(raw?.output) || string(raw?.result) || string(raw?.text) || string(raw?.message)
  return distinct([result, string(raw?.error?.message) || string(raw?.error)])
}

export function agyStep(cwd, tool, event, status) {
  // A thought is never a visible tool transcript.
  if (tool.kind === 'think') return
  const kind = category(tool)
  const title = tool.kind === 'delete' ? '删除文件' : tool.kind === 'move' ? '移动文件' : labels[kind]
  if (event.rawInput != null) {
    tool.rawInput = event.rawInput
    tool.input = inputFields(event.rawInput)
  }
  const cua = cuaRegistry.projectCall({
    server: tool.mcp?.server || tool.server,
    tool: tool.mcp?.tool || tool.name,
    arguments: tool.rawInput,
  }, tool.cuaPrevious, DESKTOP.work)
  if (cua) tool.cuaPrevious = cua
  const input = tool.input ?? {}
  const image = kind === 'read' && (input.image ||
    (!input.path && viewedImagePath(tool.locations?.[0]?.path, DESKTOP.work)))
  const places = (tool.locations ?? []).filter(loc => string(loc?.path)).map(loc =>
    file(cwd, loc.path) + (Number.isSafeInteger(loc.line) ? ':' + loc.line : ''))
  const parts = Array.isArray(event.content) ? event.content : []
  const text = []
  for (const part of parts) {
    if (part?.type === 'content' && part.content?.type === 'text') text.push(string(part.content.text))
    if (part?.type === 'diff' && string(part.path)) tool.changed = line(file(cwd, part.path))
  }
  const path = input.path ? file(cwd, input.path) : tool.changed
  const native = tool.title !== title && line(tool.title)
  const subject = kind === 'command' ? input.command || native : kind === 'web' ? input.url || input.query
    : kind === 'search' ? input.query : kind === 'mcp' ? line(tool.name) : path || input.query
  const summary = line(subject || places[0] || native || tool.name)
  const raw = event.rawOutput
  const exitCode = raw?.exitCode ?? raw?.exit_code ?? raw?.ExitCode
  const durationMs = raw?.durationMs ?? raw?.duration_ms ?? raw?.DurationMs
  if (Number.isSafeInteger(exitCode)) tool.exitCode = exitCode
  if (Number.isSafeInteger(durationMs) && durationMs >= 0) tool.durationMs = durationMs
  const visible = text.join('\n')
  const result = outputText(raw)
  tool.output = output(tool.output, visible.includes(result) ? visible : output(visible, result))
  const directory = input.cwd && input.cwd !== cwd ? input.cwd : ''
  const context = distinct([path, ...places, input.query, input.url, directory].filter(v => v !== summary))
  if (cua) {
    return {
      type: 'step', id: event.toolCallId, kind: 'computer',
      title: cua.title, summary: line(cua.summary), status,
      detail: output(context, tool.output) || '',
      ...(cua.appId && { appId: cua.appId }),
      ...(tool.exitCode != null && { exitCode: tool.exitCode }),
      ...(tool.durationMs != null && { durationMs: tool.durationMs }),
    }
  }
  return {
    type: 'step', id: event.toolCallId, kind, title, summary, status,
    detail: output(context, tool.output) || '',
    ...(image && { viewedImagePath: image }),
    ...(tool.exitCode != null && { exitCode: tool.exitCode }),
    ...(tool.durationMs != null && { durationMs: tool.durationMs }),
  }
}

export function agyPlan(entries) {
  if (!Array.isArray(entries)) return
  const rows = entries.filter(entry => string(entry?.content).trim())
  if (!rows.length) return
  const current = rows.find(entry => entry.status === 'in_progress') ?? rows.find(entry => entry.status !== 'completed')
  const detail = rows.map(({ content, status }) =>
    '- [' + (status === 'completed' ? 'x' : status === 'in_progress' ? '>' : ' ') + '] ' + line(content)).join('\n')
  return {
    type: 'step', id: 'turn/plan', kind: 'plan', title: '执行计划', status: current ? 'running' : 'completed',
    summary: line((current ?? rows.at(-1)).content), detail,
  }
}
