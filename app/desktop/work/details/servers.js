import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { reject } from '../database.js'

const exec = promisify(execFile)
async function collect(tool,args) {
  try {
    return (await exec(tool,args,{ timeout:DESKTOP.work.details.scanTimeoutMs, windowsHide:true,maxBuffer:DESKTOP.work.details.maxStatBytes })).stdout
  } catch { return '' }
}

// Associate a listener with its process ancestry, or the inherited marker
// when its original parent has already exited. Never forward process arguments.
export async function listeners(threadId,agent,jobs) {
  if (process.platform === 'win32' && agent <= 1 && !jobs.size) return []
  const windows = process.platform === 'win32'
  const system = windows ? join(process.env.SystemRoot,'System32') : ''
  const [sockets,tree] = windows ? await Promise.all([
    collect(join(system,'netstat.exe'),['-ano','-p','tcp']),
    collect(join(system,DESKTOP.windows.workTools.shell),['-NoProfile','-NonInteractive','-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId,$_.ParentProcessId,$_.Name }'])
  ]) : await Promise.all([
    collect('/usr/sbin/lsof',['-nP','-a','-u',String(process.getuid()),'-iTCP','-sTCP:LISTEN','-Fpn']),
    collect('/bin/ps',['-axo','pid=,ppid=,comm='])])
  const parents = new Map()
  for (const line of tree.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)
    if (match) parents.set(+match[1],{ parent:+match[2],name:basename(match[3]) })
  }
  const ports = []
  let pid
  for (const line of sockets.split('\n')) {
    if (windows) {
      const row = /^\s*TCP\s+(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
      if (!row) continue
      pid = Number(row[3])
      if (parents.has(pid) && ![process.pid,agent,1].includes(pid))
        ports.push({ pid,port:Number(row[2]),host:row[1]==='[::1]' ? '[::1]' : 'localhost',name:parents.get(pid).name })
      continue
    }
    if (line.startsWith('p')) pid = Number(line.slice(1))
    const match = /^n(\*|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\[::\]):(\d+)$/.exec(line)
    if (!match || !parents.has(pid) || [process.pid,agent,1].includes(pid)) continue
    ports.push({ pid,port:+match[2],host:match[1]==='[::1]' ? '[::1]' : 'localhost', name:parents.get(pid).name })
  }
  if (!ports.length) return []
  const marked = new Set()
  const candidates = [...new Set(ports.map(item=>item.pid))]
  const markers = windows ? '' : await collect('/bin/ps',['eww','-p',candidates.join(','),'-o','pid=,command='])
  for (const line of markers.split('\n')) {
    if (line.split(' ').includes('CHONKYFISH_WORK_THREAD='+threadId)) marked.add(parseInt(line,10))
  }
  const unique = new Map()
  for (const item of ports) {
    const seen = new Set()
    let owner = item.pid
    while (owner>1 && !seen.has(owner)) {
      seen.add(owner)
      if (owner===agent || jobs.has(owner)) break
      owner = parents.get(owner)?.parent
    }
    if (owner!==agent && !jobs.has(owner) && !marked.has(item.pid)) continue
    const job = jobs.get(owner)
    unique.set(item.port,{ ...item, source:job?.name || '智能体', jobId:job?.id,
      url:'http://'+item.host+':'+item.port })
  }
  return [...unique.values()].sort((a,b)=>a.port-b.port)
}

export async function stopListener(scan,input,stopJob) {
  const server = (await scan()).find(s=>s.pid===input.pid && s.port===input.port)
  if (!server) reject('该服务器已停止或已不属于当前会话。')
  if (server.jobId) stopJob(server.jobId)
  else process.kill(server.pid,'SIGTERM')
  return {}
}
