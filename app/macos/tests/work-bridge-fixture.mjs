// Two controlled pipe peers for the hidden WKWebView test. Never imports a provider or reads a project.
import { readFileSync, appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

const file = name => join(process.env.HOME, name)
const output = (message, prefix = '') => process.stdout.write(prefix + JSON.stringify(message) + '\n')
const commands = createInterface({ input: process.stdin })
const log = (name, record) => appendFileSync(file(name), JSON.stringify(record) + '\n')
if (process.env.CHONKYFISH_DESKTOP_PARENT) {
  const plugins = JSON.parse(readFileSync(file('plugins.json')))
  const active = plugins.map(row => row.id).filter(id => id.startsWith('work.') || id === 'pet.avatar')
  output({ active, plugins, revision: 'test', readOnly: process.env.FIXTURE_MODE === 'muted' }, 'PLUGINS=')
  output(1234, 'PORT=')
  let first = true
  for await (const line of commands) {
    const command = JSON.parse(line)
    if (command.type === 'shutdown') break
    log('companion.log', command)
    output({ requestId: 'wrong', available: true }, 'PET_AVAILABILITY=')
    output({ requestId: command.requestId, available: !first }, 'PET_AVAILABILITY=')
    first = false
  }
} else {
  const projectId = '8eee1187-9118-4823-a28c-50361661cd9e'
  const workspaceId = 'd076039e-4b32-4b47-ba99-d7c36496670b'
  const threads = ['codex', 'agy'].map(id => ({ id, projectId, provider: 'codex', lastProvider: 'codex', status: 'idle' }))
  threads[0].workspaceId = workspaceId
  threads.push(
    { id: 'f014b75d-5a02-4c59-8629-7ccdc3ba38e1', projectId, isDraft: true },
    { id: '41eb6216-441b-4e09-a9d3-74c5aea9a173', projectId, workspaceId, worktreePath: '/fixture/测试工作树', canDeleteWorktree: true,
      isDraft: false, turnId: randomUUID(), status: 'completed', draft: '继续原来的工作', settledAt: null },
  )
  const state = { threads, revision: 0, noticeLevel: 'off', noticeEnabled: true }
  let worktrees = []
  for await (const line of commands) {
    const command = JSON.parse(line)
    log('work.log', command)
    const { requestId, type, threadId } = command
    const thread = threads.find(item => item.id === threadId)
    if (requestId === 'crash') process.exit(2)
    if (type === 'listWorktrees') {
      worktrees = ['linked', 'clean', 'dirty', 'clean', 'clean'].map((status, index) => ({
        id: randomUUID(), projectId, projectName: '测试项目', path: '/fixture/' + (index === 0 ? '旧工作树' : 'fish-' + index),
        branch: 'topic/' + index, threadCount: index === 0 ? 1 : 0, status, canClean: status !== 'dirty',
      }))
      output({ requestId, ok: true, worktrees, skippedProjects: 0 })
      continue
    }
    if (type === 'cleanWorktrees') {
      const ok = Object.keys(command).length === 3 && command.worktreeIds.every(id => worktrees.some(row => row.id === id && row.canClean))
      output({ requestId, ok, removed: ok ? command.worktreeIds.length : 0, failures: [], state })
      worktrees = []
      continue
    }
    if (type === 'loadRefs') {
      output({ requestId, ok: true, git: { isRepo: true, currentBranch: 'main' } })
      continue
    }
    if (type === 'deleteThread') {
      output({ requestId, ok: true, state, command })
      continue
    }
    if (type === 'history') {
      output({ requestId, ok: true, messages: [], historyTruncated: false })
      continue
    }
    if (type === 'stepOutput') {
      output({ requestId, ok: true, text: '本机步骤输出' })
      continue
    }
    if (type === 'agentThread') {
      output({ requestId, ok: true, agents: [{ name: '检查', status: 'completed', messages: [] }] })
      continue
    }
    if (type === 'setNotice') state.noticeLevel = command.level
    if (type === 'setSettled') thread.settledAt = command.settled ? new Date().toISOString() : null
    if (type === 'renameThread') thread.title = command.title
    if (type === 'saveDraft' && 'provider' in command) thread.provider = command.provider
    if (type === 'saveDraft' && 'model' in command) thread.model = command.model
    if (type === 'saveDraft' && 'effort' in command) thread.effort = command.effort
    if (type === 'startTurn') {
      if (command.expectedWorkspaceId !== thread.workspaceId) {
        output({ requestId, ok: false, error: 'incorrect workspace' })
        continue
      }
      thread.status = 'starting'
      thread.turnId = 'turn'
    }
    if (type === 'answer') thread.status = 'running'
    if (type === 'cancel') thread.status = 'cancelled'
    if (requestId === 'failed') threads[0].status = 'failed'
    if (type === 'retryTurn') thread.status = 'completed'
    if (requestId === 'unknown') threads[0].status = 'unknown'
    if (requestId === 'reject') {
      output({ v: 1, kind: 'completed', private: 'must-never-reach-pet' })
      output({ v: true, kind: 'failed' })
      output({ v: 2, kind: 'completed' })
      output({ v: '1', kind: 'needs_attention' })
      output({ v: 1, kind: 'cancelled' })
      process.stdout.write(' '.repeat(DESKTOP.work.maxNoticeBytes) + '{"v":1,"kind":"completed"}\n')
    }
    if (requestId.startsWith('notice.')) output({ v: 1, kind: requestId.slice(7) })
    state.revision++
    output({ requestId, ok: true, state })
    if (type === 'startTurn') {
      state.revision++
      thread.status = 'waiting'
      thread.approvals = [{ id: 'approval', title: 'secret', options: [{ id: 'allow', label: '准许' }] },
        { id: 'question', questions: [{ type:'choice' }, { type:'text' }, { type:'text' }], options: [] }]
      output({ type: 'update', state })
      output({ type: 'update', state: { revision: 0, threads: [], noticeLevel: 'off', noticeEnabled: false } })
    }
  }
  log('work.log', { type: 'eof' })
}
