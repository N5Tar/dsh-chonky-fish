import { DESKTOP } from '../../../core/contracts/spec.js'
import { browserTasks } from './algorithms/browser-tasks.js'

export const parallelInstructions = ' For independent starting pages use one parallel call with tasks:[{id,operation:"open",url,...}]. Idle work tabs are reused. Use each returned tabId for follow-ups. Snapshot restores archived pages by URL with fresh references. For pages needing persistent state or explicitly requested for retention use keepTab:true. Keep dependent actions on the same tab in order. Optional dependsOn contains predecessor IDs. Match results by id. If a tab needs human control, leave it alone and continue the other tasks. Never replay completed tasks. The app stacks previews automatically.'

// Shared by all turns in this workbench. A tab is serialized even when the
// commands came from different transports. Unrelated tabs can pass a busy one.
export function browserPool(limit = () => DESKTOP.work.browserParallelism) {
  const queue = [], owners = new Map()
  let active = 0
  // A waiting parent keeps its tab but yields its execution slot. This also
  // works when every outer task forks and when the user sets the limit to 1.
  function drain() {
    while (active < limit()) {
      const index = queue.findIndex(job => job.resume || !owners.has(job.key))
      if (index < 0) return
      const [job] = queue.splice(index,1)
      active++
      if (job.resume) { job.resume(); continue }
      job.signal.removeEventListener('abort', job.cancel)
      owners.set(job.key,job)
      void run(job)
    }
  }
  async function run(job) {
    const {stats}=job
    function enter() {
      stats.busy++
      stats.peak=Math.max(stats.peak,stats.busy)
    }
    enter()
    const lane = {
      get parallel() { return limit()>1 },
      bind(tabId) {
        if (!tabId) return
        const owner=owners.get(tabId)
        if (owner && owner!==job) throw Error('Browser tab already in use')
        owners.set(tabId,job)
      },
      async map(items, execute) {
        job.signal.throwIfAborted()
        stats.branches+=items.length
        stats.busy--
        active--
        try {
          const children = items.map((item,i) => schedule(Symbol(),job.signal,child=>execute(item,i,child),stats))
          const results=await Promise.allSettled(children)
          const error=results.find(r=>r.status==='rejected')
          if (error) throw error.reason
          return results.map(r=>r.value)
        } finally {
          // Resume even after cancellation so cleanup and accounting run once.
          await new Promise(resume=>{queue.unshift({resume});drain()})
          enter()
        }
      },
    }
    try { job.signal.throwIfAborted(); job.resolve(await job.execute(lane)) }
    catch (e) { job.reject(e) }
    finally {
      for(const [key,owner] of owners) if(owner===job)owners.delete(key)
      stats.busy--
      active--
      drain()
    }
  }
  function schedule(key, signal, execute, stats={busy:0,peak:0,branches:0}) {
    if (signal.aborted) return Promise.reject(signal.reason)
    const job = { key, signal, execute, stats, ...Promise.withResolvers() }
    job.cancel = () => {
      const i = queue.indexOf(job)
      if (i >= 0) queue.splice(i,1)
      job.reject(signal.reason)
    }
    signal.addEventListener('abort',job.cancel,{once:true})
    queue.push(job)
    drain()
    return job.promise
  }
  return {drain,schedule}
}

export async function runBrowserTasks(tasks, validate, run, signal) {
  const graph = browserTasks(tasks, validate)
  const start = performance.now()
  const elapsed = () => Math.round(performance.now()-start)
  const calls = new Map()
  function launch(id) {
    if (calls.has(id)) return calls.get(id)
    const {command, dependsOn} = graph.get(id)
    const operation = (async () => {
      if (dependsOn.length) {
        const parents = await Promise.all(dependsOn.map(launch))
        if (parents.some(p=>p.status!=='completed')) return {id,status:'blocked',dependsOn}
      }
      signal.throwIfAborted()
      let startMs
      try {
        const result = await run(command, () => {startMs=elapsed()})
        const status = result.quickDecision?.status || (result.control?.owner==='human' ? 'needs_user'
          : command.research ? 'needs_agent' : 'completed')
        return {...result,id,status,startMs,endMs:elapsed()}
      } catch (e) {
        signal.throwIfAborted()
        const status = /User has control|控制权/.test(e.message) ? 'needs_user' : 'failed'
        return {id,tabId:command.tabId,startMs,endMs:elapsed(),status,error:e.message}
      }
    })()
    calls.set(id,operation)
    return operation
  }
  const results = await Promise.all([...graph.keys()].map(launch))
  signal.throwIfAborted()
  return {results,elapsedMs:elapsed(),untrustedWebContent:true}
}
