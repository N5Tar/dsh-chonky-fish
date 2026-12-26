import { reject, WorkError } from '../database.js'
import { checkWorktree } from '../git-worktrees.js'
import { panelCommand } from './panel-command.js'
import { projectScripts } from './scripts.js'
import { createGit } from './git.js'
import { listeners, stopListener } from './servers.js'

export function createDetails({db,workspaces,enabled,changed}) {
  const git = createGit(), scripts = projectScripts(db)
  const usage = new Map()
  db.exec(`CREATE TABLE IF NOT EXISTS threadRepository(
    threadId TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY(threadId,name)) STRICT`)
  const pins = db.prepare('SELECT name FROM threadRepository WHERE threadId=?')
  const active = db.prepare("SELECT pid FROM turn WHERE threadId=? AND status IN ('running','starting','waiting','cancelling')")
  const bound = db.prepare("SELECT t.id threadId,t.projectId,coalesce(c.id,'') workspaceId FROM thread t LEFT JOIN checkout c ON c.threadId=t.id WHERE t.id=?")
  let closed = false
  function check() {
    if (closed || !enabled()) reject('会话详情插件未启用。')
  }
  async function handle(request) {
    check()
    const {input,threadId,projectId} = request
    const exclusive = input.op === 'pull' || !!input.branch
    const ctx = workspaces.detailsContext(request, input.action === 'git', exclusive)
    const {cwd} = ctx
    const generators = workspaces.generators
    const writeText = (name,text)=>{
      const thread = db.prepare('SELECT coalesce(instanceId,provider) provider,projectId FROM thread WHERE id=?').get(threadId)
      return thread && generators?.generate(name,text,thread)
    }
    const jobs = ()=>scripts.scoped(threadId)
    const scan = ()=>listeners(threadId,active.get(threadId)?.pid || -1,
      new Map(jobs().filter(j=>!j.finished).map(j=>[j.child.pid,j])))
    switch (input.action) {
      case 'shortcuts': return {scripts:scripts.list(projectId)}
      case 'info': {
        const path = await git.resolve(cwd,input.repository)
        const scriptsForProject = scripts.list(projectId)
        const pinned = pins.all(threadId).map(row=>row.name)
        const result = {cwd:path,tree:ctx.tree,scripts:scriptsForProject,usage:usage.get(threadId)}
        if (input.repository || input.ref) return {...result,git:await git.status(path,input.ref)}
        // Git status and script management are independent. A broken Git
        // checkout must not hide running jobs or disable the script editor.
        const [state,repositories] = await Promise.allSettled([git.status(path),git.sections(cwd,pinned)])
        return {...result,git:state.value,repositories:repositories.value,
          gitError:state.status==='rejected' ? (state.reason instanceof WorkError ? state.reason.message : '无法读取 Git 状态。') : ''}
      }
      case 'pin': {
        if (!ctx.item || !input.repository) reject('请先保存会话。')
        await git.resolve(cwd,input.repository)
        db.prepare(input.pinned===true ? 'INSERT OR IGNORE INTO threadRepository VALUES(?,?)' :
          'DELETE FROM threadRepository WHERE threadId=? AND name=?').run(threadId,input.repository)
        return {}
      }
      case 'patch': return git.patch(await git.resolve(cwd,input.repository),input)
      case 'suggestCommit':
        return git.suggest(await git.resolve(cwd,input.repository),input,writeText)
      case 'git':
        return workspaces.withProject(projectId,async()=>{
          if (ctx.tree) await checkWorktree(ctx.base,cwd)
          check()
          const path = await git.resolve(cwd,input.repository)
          const writer = generators?.hasWriter() && writeText
          if (writer && ['commit','commitPush','commitPushPR'].includes(input.op) && typeof input.message==='string' && !input.message.trim()) {
            const suggestion = await git.suggest(path,input,writer).catch(()=>null)
            check()
            if (suggestion) return git.act(path,{...input,message:suggestion.text},writer)
          }
          return git.act(path,input,writer)
        }, { threadId, path: cwd, exclusive })
      case 'runtime': return {
        jobs:jobs().map(({id,name,spec,finished,code,log})=>({id,name,finished,code,
          preview:spec.autoOpenPreview ? spec.previewUrl : '',log:id===input.id ? log : undefined})),
        ...(input.logOnly!==true && {servers:await scan()}) }
      case 'stopServer': return stopListener(scan,input,id=>scripts.stop(jobs().find(j=>j.id===id)))
      default: return scripts.handle(ctx,input)
    }
  }
  return {handle,
    async command(turn, command, args) {
      check()
      const binding = bound.get(turn.threadId)
      if (!binding || binding.projectId !== turn.projectId || turn.signal.aborted) reject('会话已失效。')
      const ctx = workspaces.detailsContext(binding)
      if (ctx.cwd !== turn.cwd) reject('会话工作目录已变更。')
      const result = panelCommand(scripts, ctx, command, args)
      if (!['scripts.list','jobs.list','jobs.logs'].includes(command)) changed?.()
      return result
    },
    record(threadId,value) {
      if (!closed && enabled()) usage.set(threadId,{...usage.get(threadId),...value})
    },
    async created(task) {
      if (closed || !enabled()) return
      const ctx = workspaces.detailsContext(bound.get(task.threadId))
      await scripts.hooks(ctx,'runOnWorktreeCreate',task.controller.signal)
    },
    settled(threadId) {
      if (closed || !enabled()) return
      const request = bound.get(threadId)
      try { scripts.hooks(workspaces.detailsContext(request),'runOnSettle').catch(()=>{}) } catch {}
    },
    removed(ids) {
      for (const id of ids) usage.delete(id)
      scripts.removed(ids)
    },
    close() { closed=true; return scripts.removed() }
  }
}
