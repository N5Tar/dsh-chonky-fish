import { lstat, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { launchAgyText } from './cli.js'
import { Connection, isRecord } from './protocol/rpc.js'
import { openSession } from './protocol/agy.js'

const { work, files } = DESKTOP

// An ACP tool denial cannot prevent hooks or servers from running at startup.
async function checkProfile(runtime) {
  if (Object.keys(runtime.env || {}).some(key => /^(GEMINI_CLI_HOME|AGY_.*(HOME|DIR|PATH|CONFIG))$/i.test(key))) throw new Error()
  for (const [name, key] of Object.entries(files.agyTextChecks)) {
    const path = join(homedir(), files.agyTextConfig, name)
    try {
      const stat = await lstat(path)
      if (!stat.isFile() || stat.size > work.details.maxConfigBytes) throw new Error()
      const source = (await readFile(path, 'utf8')).trim()
      if (!source) continue
      const config = JSON.parse(source)
      if (!isRecord(config) || !isRecord(config[key] ?? config) || Object.keys(config[key] ?? config).length) throw new Error()
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

export async function textReply(rpc) {
  await openSession(rpc)
  const { sessionId } = rpc.identity
  for (const entry of await readdir(rpc.options.cwd, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    if (!entry.isDirectory() || !files.agyTextDirectories.includes(path.slice(rpc.options.cwd.length + 1))) throw new Error()
  }
  const id = rpc.start('session/prompt', { sessionId, prompt: [{ type: 'text', text: rpc.options.prompt }] })
  rpc.interrupt = () => rpc.notify('session/cancel', { sessionId })
  let text = ''
  for (;;) {
    const message = await rpc.next()
    if (!message.method && message.id === id) {
      if (message.result?.stopReason !== 'end_turn') throw new Error()
      return { status: 'completed', text }
    }
    if (message.id != null) {
      rpc.unsupported(message)
      throw new Error()
    }
    if (message.method !== 'session/update' || message.params?.sessionId !== sessionId) continue
    const update = message.params.update
    if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) throw new Error()
    if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      text += update.content.text
      if (text.length > work.textGeneration.outputChars) throw new Error()
    }
  }
}

export async function generateAgyText({ runtime, model, prompt, signal }) {
  await checkProfile(runtime)
  const cwd = await realpath(await mkdtemp(join(tmpdir(), files.textTempPrefix)))
  let cli
  try {
    cli = launchAgyText(cwd, signal, runtime)
    const result = await new Connection({ provider: 'agy', cwd, child: cli.child, textOnly: true, signal,
      prompt, model, onEvent() {} }).run(textReply)
    if (result.status === 'completed') return result.text
  } finally {
    await cli?.close()
    await rm(cwd, { recursive: true, force: true })
  }
}
