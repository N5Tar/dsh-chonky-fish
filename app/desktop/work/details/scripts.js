import { randomUUID } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { join } from 'node:path'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { reject } from '../database.js'

const limits = DESKTOP.work.details
const icons = ['play','test','lint','configure','build','debug']
function normalize(raw) {
  function str(value,n) {
    if (typeof value !== 'string' || value.includes('\0') || value.length>n) reject('脚本格式无效。')
    return value.trim()
  }
  const name = str(raw.name,limits.maxLabelChars), command = str(raw.command,limits.maxCommandChars)
  if (!name || !command) reject('请输入脚本名称和命令。')
  const icon = icons.includes(raw.icon) ? raw.icon : 'play'
  const previewUrl = str(raw.previewUrl || '',DESKTOP.work.maxPathChars)
  if (previewUrl && (!URL.canParse(previewUrl) || !/^https?:\/\//i.test(previewUrl))) reject('请使用 HTTP 或 HTTPS 预览地址。')
  const shortcut = str(raw.shortcut || '',limits.maxLabelChars).toLowerCase()
  if (shortcut && !/^(?:(?:cmd|shift|alt|ctrl)\+)+[a-z0-9]$/.test(shortcut)) reject('快捷键格式示例 cmd+shift+r')
  return { name,command,icon,previewUrl,shortcut,autoOpenPreview:!!previewUrl && raw.autoOpenPreview===true,
    runOnWorktreeCreate:raw.runOnWorktreeCreate===true,async:raw.async!==false,
    runOnSettle:raw.runOnSettle===true,stopOnSettle:raw.stopOnSettle===true }
}

export function projectScripts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS projectAction(
    id TEXT PRIMARY KEY,projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    spec TEXT NOT NULL, lastUsed INTEGER NOT NULL DEFAULT 0) STRICT`)
  const jobs = new Map()
  const list = projectId=>db.prepare('SELECT * FROM projectAction WHERE projectId=? ORDER BY lastUsed DESC,rowid')
    .all(projectId).map(row=>({id:row.id,...JSON.parse(row.spec)}))
  function save(projectId,raw) {
    const spec = normalize(raw), existing = list(projectId)
    if (!raw.id && existing.length >= limits.maxScripts) reject('项目脚本数量已达上限。')
    if (existing.some(s=>s.id!==raw.id && (spec.name===s.name || (spec.shortcut && s.shortcut===spec.shortcut)))) reject('脚本名称或快捷键重复。')
    const id = raw.id || randomUUID()
    if (raw.id && !existing.some(s=>s.id===id)) reject('脚本已删除。')
    db.prepare('INSERT INTO projectAction(id,projectId,spec) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET spec=excluded.spec')
      .run(id,projectId,JSON.stringify(spec))
    return {id}
  }
  async function imports(base) {
    const handle = await open(join(base,DESKTOP.files.t3Project),constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK)
      .catch(()=>reject('未找到项目根目录的 '+DESKTOP.files.t3Project+'。'))
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size>limits.maxConfigBytes) reject('项目配置格式或大小无效。')
      const config = JSON.parse(await handle.readFile('utf8'))
      if (!Array.isArray(config.scripts) || !config.scripts.length) reject('项目配置中没有脚本。')
      return {scripts:config.scripts.slice(0,limits.maxScripts).map(normalize)}
    } finally { await handle.close() }
  }
  function start(ctx,spec,manual) {
    if (!spec) reject('找不到这个项目脚本。')
    if (jobs.size>=limits.maxJobs) {
      const done = [...jobs.values()].find(j=>j.finished)
      if (!done) reject('运行中的脚本过多。')
      jobs.delete(done.id)
    }
    if (manual) db.prepare('UPDATE projectAction SET lastUsed=? WHERE id=?').run(Date.now(),spec.id)
    const {cwd,threadId,base} = ctx
    const windows = process.platform === 'win32'
    const shell = windows ? join(process.env.SystemRoot, 'System32', DESKTOP.windows.workTools.shell) : '/bin/zsh'
    const args = windows ? ['-NoLogo','-NonInteractive','-NoProfile','-Command',spec.command] : ['-lc',spec.command]
    const env = { ...process.env, CHONKYFISH_WORK_THREAD:threadId, T3_ORIGINAL_PROJECT_ROOT:base,
      T3_WORKTREE_PATH:cwd, T3_PROJECT_ROOT:base, T3_THREAD_ID:threadId, TERM:'dumb' }
    delete env.GITHUB_TOKEN
    for (const key of Object.keys(env)) if (/^CHONKYFISH_.*_SOCKET$/i.test(key)) delete env[key]
    const child = spawn(shell,args,{cwd,detached:!windows,windowsHide:true,stdio:'pipe',
      env })
    const job = {id:randomUUID(),threadId,spec,child,name:spec.name,log:'',finished:false,code:null}
    jobs.set(job.id,job)
    function append(chunk) {
      job.log = (job.log+stripVTControlCharacters(chunk)).slice(-limits.maxLogChars)
    }
    child.stdout.setEncoding('utf8').on('data',append)
    child.stderr.setEncoding('utf8').on('data',append)
    child.stdin.on('error',()=>{})
    child.on('error',error=>append(error.message))
    job.done = new Promise(resolve=>child.once('close',code=>{
      job.finished = true
      job.code = code ?? -1
      clearTimeout(job.timeout)
      resolve(job.code)
    }))
    return job
  }
  function stop(job) {
    if (!job || job.finished || !job.child.pid || job.timeout) return
    if (process.platform === 'win32') {
      execFile(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(job.child.pid), '/T', '/F'],
        { windowsHide:true, timeout:limits.stopTimeoutMs }, error => { if (error && !job.finished) job.child.kill() })
      return
    }
    const kill = signal=>{ try {process.kill(-job.child.pid,signal)} catch {} }
    kill('SIGTERM')
    job.timeout = setTimeout(()=>kill('SIGKILL'),limits.stopTimeoutMs)
    job.timeout.unref()
  }
  const scoped = threadId=>[...jobs.values()].filter(j=>j.threadId===threadId)
  async function hooks(ctx,event,signal) {
    if (event==='runOnSettle') for (const job of scoped(ctx.threadId)) if (job.spec.stopOnSettle) stop(job)
    if (!ctx.tree) return
    for (const spec of list(ctx.projectId).filter(s=>s[event])) {
      signal?.throwIfAborted()
      const job = start(ctx,spec,false)
      if (event==='runOnWorktreeCreate' && !spec.async) {
        const cancel = ()=>stop(job)
        signal.addEventListener('abort',cancel,{once:true})
        const code = await job.done
        signal.removeEventListener('abort',cancel)
        if (code!==0) reject('工作树初始化脚本失败，请查看「'+spec.name+'」输出。')
      }
    }
  }
  function handle(ctx,input) {
    const {projectId,threadId} = ctx
    switch (input.action) {
      case 'imports': return imports(ctx.base)
      case 'saveScript': return save(projectId,input.script)
      case 'deleteScript':
        db.prepare('DELETE FROM projectAction WHERE id=? AND projectId=?').run(input.id,projectId)
        return {}
      case 'run': {
        const script = list(projectId).find(s=>s.id===input.id)
        const job = start(ctx,script,true)
        return {id:job.id,preview:script.autoOpenPreview ? script.previewUrl : ''}
      }
      case 'stdin':
      case 'stopJob': {
        const job = scoped(threadId).find(j=>j.id===input.id)
        if (!job || job.finished) reject('该脚本已结束。')
        if (input.action==='stopJob') stop(job)
        else if (typeof input.text==='string' && input.text.length<=limits.maxCommandChars) job.child.stdin.write(input.text+'\n')
        return {}
      }
      default: reject('未知项目操作。')
    }
  }
  function removed(ids) {
    const stopped = []
    for (const job of jobs.values()) if (!ids || ids.includes(job.threadId)) {
      stop(job)
      stopped.push(job.done)
      jobs.delete(job.id)
    }
    if (!ids && process.platform === 'win32') return Promise.allSettled(stopped)
  }
  return {list,handle,hooks,removed,scoped,stop}
}
