// Cursor CLI handles work authentication. The dashboard is opt-in and uses
// explicitly configured Cursor credentials, never another app's keychain.
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { cursorLimits } from './algorithms/limits.js'
import { cursorEvents } from './algorithms/cursor.js'

const usage = DESKTOP.work.usage
const field = (runtime,key) => runtime.env?.[key] ?? process.env[key]
export const hasCursorAccess = runtime => !!(field(runtime,'CURSOR_API_KEY') || field(runtime,'CURSOR_AUTH_TOKEN'))

async function dashboard(runtime, signal) {
  async function post(url, bearer, params) {
    const response = await fetch(url, { signal, redirect:'error', method:'POST',
      headers:{ 'Content-Type':'application/json', 'Connect-Protocol-Version':'1', Authorization:'Bearer '+bearer },
      body:JSON.stringify(params) })
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (!data || typeof data !== 'object' || data.error || data.message || data.code) throw new Error()
    return data
  }
  const key = field(runtime, 'CURSOR_API_KEY')
  const token = key ? (await post(usage.cursorExchange,key,{})).accessToken : field(runtime,'CURSOR_AUTH_TOKEN')
  if (!token || typeof token !== 'string') throw new Error()
  return (method,body={})=>post(usage.cursorDashboard + method, token, body)
}

export async function readCursorQuota(runtime,signal) {
  if (!hasCursorAccess(runtime)) return { notice:'请在 Cursor 提供方环境变量中配置 CURSOR_API_KEY 以查询账号用量。' }
  const read = await dashboard(runtime,signal)
  return { windows:cursorLimits(await read('GetCurrentPeriodUsage')) }
}

export async function cursorHistory(runtime,since,until,signal) {
  const read = await dashboard(runtime,signal)
  const [{ userId },{ teams = [] }] = await Promise.all([read('GetMe'),read('GetTeams')])
  const ids = [...new Set(teams.map(t=>t.id))]
  if (![userId,...ids].every(n=>Number.isSafeInteger(n) && n>0)) throw new Error()
  const records = []
  for (const teamId of [undefined,...ids]) {
    const pages = [], pageSize = usage.cursorPageSize
    let total
    for (let page=1; ; page++) {
      if (page > usage.cursorMaxPages) throw new Error()
      const data = await read('GetFilteredUsageEvents', { page,pageSize,startDate:String(since),endDate:String(until),
        ...(teamId && { teamId,userId }) })
      const count = data.totalUsageEventsCount
      if (count != null && (!Number.isSafeInteger(count) || count<0 || (total!=null && total!==count))) throw new Error()
      total ??= count
      const events = data.usageEventsDisplay ?? []
      if (!Array.isArray(events) || events.length > pageSize) throw new Error()
      pages.push(events)
      if (events.length<pageSize) break
    }
    records.push(...cursorEvents(pages,total,userId+':'+(teamId ?? 'personal'),since,until))
  }
  return records
}
