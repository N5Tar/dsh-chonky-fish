import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { branchMessage, branchModel, formatBranchName } from './algorithms/branch-name.js'
import { codexBranchNameOutput } from './cli.js'
import { isModelId } from './models.js'

const { files, work } = DESKTOP
const schema = {
  type: 'object', properties: { branch: { type: 'string' } },
  required: ['branch'], additionalProperties: false,
}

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
export async function generateBranchName({ cwd, text, signal, models = [] }) {
  if (signal?.aborted || typeof text !== 'string' || !text.trim()) return null
  let dir
  try {
    const model = branchModel(models)
    if (!isModelId(model) || /claude[\s_.:/-]*code/i.test(model)) return null
    const timeout = AbortSignal.timeout(work.branchNameTimeoutMs)
    const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout
    dir = await mkdtemp(join(tmpdir(), files.branchTempPrefix))
    const schemaPath = join(dir, files.branchSchema)
    const output = join(dir, files.branchOutput)
    await writeFile(schemaPath, JSON.stringify(schema), { flag: 'wx', mode: 0o600 })
    const generated = await codexBranchNameOutput({
      cwd, model, prompt: prompt(text), schema: schemaPath, output, signal: bounded,
    })
    if (!generated || bounded.aborted) return null
    const file = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > work.maxFileBytes) return null
      const result = JSON.parse(await file.readFile('utf8'))
      if (bounded.aborted || typeof result?.branch !== 'string' || !result.branch.trim() ||
          Object.keys(result).length !== 1) return null
      return formatBranchName(result.branch, work.maxBranchFragmentChars)
    } finally { await file.close() }
  } catch {
    return null
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
