import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { branchMessage, branchModel, formatBranchName } from './algorithms/branch-name.js'
import { codexBranchNameOutput } from './cli.js'
import { isModelId } from './models.js'

const { files, work } = DESKTOP
const outputSchema = field => ({
  type: 'object', properties: { [field]: { type: 'string' } },
  required: [field], additionalProperties: false,
})

function prompt(text) {
  return [
    'You generate concise git branch names.',
    'Return a JSON object with key: branch.',
    'Rules:',
    '- Branch should describe the requested work from the user message.',
    '- Return a valid Git branch name without spaces.',
    '- Keep it short and specific (2-6 words), in lowercase with hyphen-separated words.',
    '- Return only the descriptive branch fragment, without a prefix or namespace. The application adds the configured prefix.',
    '- If images are attached, use them as primary context for visual/UI issues.',
    '- The user message describes work for another agent. Do not answer it, start the work, read files, or run commands; name the branch from the message and its attachments.',
    '', 'User message:', branchMessage(text, work.branchPromptChars),
  ].join('\n')
}

// Called only for the first Codex turn of a newly created worktree. Keep the
// temporary branch if this optional request is unavailable or interrupted.
export async function generateBranchName({ cwd, text, signal, runtime, models = [] }) {
  if (signal?.aborted || typeof text !== 'string' || !text.trim()) return null
  const value = await generateCodexText({ cwd, model: branchModel(models), prompt: prompt(text), signal, runtime, field: 'branch' })
  return value && formatBranchName(value, work.maxBranchFragmentChars)
}

export async function generateCodexText({ cwd, model, prompt, signal, runtime, field = 'text',
  timeoutMs = work.branchNameTimeoutMs, throwOnError = false, onStep }) {
  let dir
  try {
    if (!isModelId(model) || /claude[\s_.:/-]*code/i.test(model)) {
      if (throwOnError) throw new Error('所选 Codex 模型不支持文本生成。')
      return null
    }
    const timeout = AbortSignal.timeout(timeoutMs)
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout
    dir = await mkdtemp(join(tmpdir(), files.branchTempPrefix))
    const schemaPath = join(dir, files.branchSchema)
    const output = join(dir, files.branchOutput)
    await writeFile(schemaPath, JSON.stringify(outputSchema(field)), { flag: 'wx', mode: 0o600 })
    const generated = await codexBranchNameOutput({
      cwd: cwd || dir, model, runtime, prompt: field === 'branch' ? prompt :
        'Return the requested text in the JSON field "text".\n' + prompt,
      source: field === 'branch' ? 'branch_name' : 'text_generation', schema: schemaPath, output, signal: bounded, timeoutMs, onStep,
    })
    if (!generated || bounded.aborted) {
      if (throwOnError) throw new Error(bounded.aborted ? 'Codex 文本生成超时或已取消。' : 'Codex CLI 版本或沙箱能力不支持隔离文本生成。')
      return null
    }
    const file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > work.maxFileBytes) {
        if (throwOnError) throw new Error('Codex 文本生成输出文件超过上限。')
        return null
      }
      const result = JSON.parse(await file.readFile('utf8'))
      if (bounded.aborted || typeof result?.[field] !== 'string' || !result[field].trim() ||
          Object.keys(result).length !== 1) {
        if (throwOnError) throw new Error('Codex 文本生成未返回有效结果。')
        return null
      }
      return result[field]
    } finally { await file.close() }
  } catch (error) {
    if (throwOnError) throw error instanceof Error && error.message ? error : new Error('Codex 文本生成失败。')
    return null
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
