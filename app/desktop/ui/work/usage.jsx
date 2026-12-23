import { dismissOnBackdrop, showDialog } from '../dialog.js'
// T3 UsagePage, UsageProviderChart, UsageLimits and UsageModelDialog adapted
// to the local work window. Only normalized counters cross the native bridge.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, Check, ChevronDown, ChevronLeft, Laptop, RefreshCw, RotateCw, Gauge, TrendingDown, TrendingUp, X } from 'lucide-react'
import { onLocaleChange, t } from '../i18n.js'
import { defaults } from '../../work/algorithms/provider-settings.js'
import { sum, grouped, percent, chartData, resetText, quotaBar, quotaStripItem, visibleQuotaProviders } from './algorithms/usage.js'

const daysList = __USAGE_PERIODS__
const limitsRefreshMs = __USAGE_LIMITS_REFRESH_MS__
const modes = [['cost','费用'],['tokens','token'],['limits','限制']]
const colors = { codex: 'var(--cf-ink)', agy: '#9077df', dsh: '#3880ef', grok: '#ca8830', cursor: '#319b87' }
const money = value => 'US$' + value.toLocaleString('en-US',{ minimumFractionDigits: 2, maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en-US',{ notation: 'compact', maximumSignificantDigits: 3 })
const tokens = v => compact.format(v)
const costOf = r => !r.requests || r.unpriced === r.requests ? '—' : money(r.cost)
const display = (r,metric) => metric === 'cost' ? costOf(r) : r.requests ? tokens(r.total) : '—'
const when = (ts,days) => new Date(ts).toLocaleString('zh-CN',days === 1 ? { hour: 'numeric', hour12: true } : { month:'short',day:'numeric' })
function Logo({ p }) {
  const ref = useRef()
  React.useLayoutEffect(() => {
    const icon = document.getElementById('sidebar-' + p.driver)?.content
    if (icon) ref.current.replaceChildren(icon.cloneNode(true))
  }, [p.driver])
  return <span className="u-logo" ref={ref} aria-hidden="true"/>
}

function Options({ items, value, change, label }) {
  return <div role="group" aria-label={label} className="u-select">
    {items.map(([v,name]) => <button key={v} aria-pressed={v===value} onClick={()=>change(v)}>{name}</button>)}
  </div>
}

function Filter({ title, children }) {
  const root = useRef()
  useEffect(() => {
    const close = e => { if (root.current && !root.current.contains(e.target)) root.current.open = false }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  return <details ref={root} className="u-filter">
    <summary><span>{title}</span><ChevronDown/></summary>
    <div role="menu">{children}</div>
  </details>
}

function Chart({ rows, providers, metric, data, days }) {
  const [hover, highlight] = useState(null)
  const { times, labels, series } = chartData(rows,providers,data.since,days,metric)
  const format = metric === 'cost' ? money : tokens
  const index = hover == null ? null : Math.min(hover,times.length-1)
  const left = i => i/(times.length-1)*100+'%'
  return <div className="u-trend">
    <h3>{days===1?'每小时':'每日'}{metric==='cost'?'费用':'处理的 token'}</h3>
    <div className="u-chart" role="img" aria-label="各提供方用量趋势" tabIndex={0}
      onPointerLeave={()=>highlight(null)} onBlur={()=>highlight(null)}
      onKeyDown={e=>{if (['ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault()
        highlight(Math.max(0,Math.min(times.length-1,(index ?? times.length) + (e.key==='ArrowLeft'?-1:1))))
      }}}
      onPointerMove={e=>{
        const box = e.currentTarget.getBoundingClientRect()
        highlight(Math.max(0,Math.round((e.clientX-box.left)/box.width*(times.length-1))))
      }}>
      {labels.map((v,i)=><div key={i} className="u-grid" style={{ top: i*100/3+'%' }}><span>{v ? format(v) : '0'}</span></div>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {series.filter(p=>p.values.some(Boolean)).map(p=><g key={p.id}>
          <path fill={p.color} opacity=".115" d={p.path+' L100 100 H0Z'}/>
          <path fill="none" vectorEffect="non-scaling-stroke" strokeWidth="1.8" stroke={p.color} d={p.path}/>
        </g>)}
      </svg>
      {[0,Math.floor(times.length/2),times.length-1].map((i,j)=>
        <small key={i} style={{ left:left(i), transform:'translateX(-'+j*50+'%)' }}>{when(times[i],days)}</small>)}
      {index != null && <div className="u-marker" style={{left:left(index)}}>
        <div style={index>=times.length/2 ? {right:8} : {left:8}}>
          <strong>{when(times[index],days)}</strong>
          {series.map(p=><div className="u-flex" key={p.id}><i style={{background:p.color}}/>{p.name}<b>{format(p.values[index])}</b></div>)}
        </div>
      </div>}
    </div>
  </div>
}

function Mix({ total, metric }) {
  const cost = metric === 'cost'
  const values = cost ? [total.inputCost,total.readCost,total.writeCost,total.outputCost]
    : [total.input,total.cached,total.writes,total.output]
  const names = ['输入','缓存读取','缓存写入','输出']
  const all = values.reduce((a,b)=>a+b,0)
  if (!all) return null
  return <div className="u-mix">
    <h3>按类型统计的{cost ? '费用' : ' token'}</h3>
    <div className="u-stripe">{values.map((v,i)=>v>0 && <span key={i} style={{flex:v}} className={'u-c'+i}/>)}</div>
    <div className="u-legend">{values.map((v,i)=>v>0 && <span key={i}><i className={'u-c'+i}/>{names[i]} {(cost ? money : tokens)(v)}</span>)}</div>
    {!!total.premium && cost && <small>其中加速溢价 {money(total.premium)}</small>}
  </div>
}

function Totals({ total, metric }) {
  return <section className="u-totals">
    <h3>总计</h3>
    <div>{[['处理的 token',total.total],['缓存的输入',total.cached],['未缓存的输入',total.input],['输出',total.output],
      ['缓存节省',total.savings]].map(([label,n],i)=><div key={label} title={n.toLocaleString()}>
        <small>{label}</small><strong>{i===4 ? total.unpriced === total.requests ? '—' : money(n) : tokens(n)}</strong>
      </div>)}</div>
    <Mix total={total} metric={metric}/>
  </section>
}

const priceFields = ['inputCostPerMillionTokens','cacheReadCostPerMillionTokens','cacheWriteCostPerMillionTokens','outputCostPerMillionTokens']
function Prices({ model, list, custom, save }) {
  const [issue, set] = useState('')
  return <form className="u-prices" onSubmit={e=>{
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const input = Number(form.get(priceFields[0]))
    const item = Object.fromEntries(priceFields.map(key=>[key, form.get(key)===''?input:Number(form.get(key))]))
    if (!Object.values(item).every(v=>Number.isFinite(v)&&v>=0&&v<=1e9)) return set('请检查单价。')
    set('')
    save({ ...custom, [model]:item })
  }}>
    <h3>模型单价 <small>每百万 token 的美元价格 · 适用于所有同名模型</small></h3>
    <div className="u-flex">{priceFields.map((key,i)=><label key={key}>{['输入','缓存读取','缓存写入','输出'][i]}
      <input type="number" min="0" step="any" name={key} required={i===0||i===3} placeholder={list?.[i] ?? (i===1||i===2?'沿用输入':'未定价')}
        defaultValue={custom[model]?.[key] ?? list?.[i] ?? ''}/>
    </label>)}</div>
    <button type="submit">保存单价</button>
    {custom[model] && <button type="button" onClick={()=>{const next = {...custom}; delete next[model]; save(next)}}>恢复默认</button>}
    <small>{issue}</small>
  </form>
}

function Breakdown({ rows, providers, total, days, metric, detail, select }) {
  const [tab, setTab] = useState('model')
  const [sort, setSort] = useState(null)
  const by = detail ? 'time' : tab
  const other = metric==='cost'?'total':'cost'
  const data = grouped(rows,by,metric)
  if (sort) data.sort((a,b)=>sort.order*(sort.key==='name' ? by==='model'?a.model.localeCompare(b.model):a.key-b.key : a[sort.key]-b[sort.key]))
  const label = days===1?'小时':'天'
  const order = key=>setSort({key, order:sort?.key===key?-sort.order:-1})
  return <section className="u-break">
    <div className="u-flex"><h3>明细</h3>
      {!detail && <Options items={[['model','模型'],['time',label]]} value={by} label="明细维度" change={v=>{setTab(v);setSort(null)}}/>}
    </div>
    <table><thead><tr><th>#</th>
      {[['name',by==='model'?'模型':label],[metric,metric==='cost'?'费用':'token'],['share','占比'],[other,other==='cost'?'费用':'token']].map(([k,v])=>
        <th key={k}><button onClick={()=>order(k==='share'?metric:k)}>{v}{sort?.key===k?(sort.order===1?' ↑':' ↓'):''}</button></th>)}
    </tr></thead><tbody>
      {data.map((r,i)=>{
        const p = providers.find(p=>p.id===r.id)
        const share = percent(r[metric],total[metric])
        return <tr key={r.key} onClick={by==='model'?()=>select(r):undefined}>
          <td>{i+1}</td>
          <td>{by==='model'?<button className="u-flex" title={p.name+' · '+r.model}><Logo p={p}/><span>{r.model}</span></button>:when(r.key,days)}
            <div className="u-share" style={{width:share/2+'%',background:by==='model'?p.color:'var(--cf-accent)'}}/></td>
          <td>{display(r,metric)}</td><td>{total[metric] && display(r,metric)!=='—'?share.toFixed(1)+'%':'—'}</td>
          <td>{display(r,other)}</td>
        </tr>
      })}
    </tbody></table>
  </section>
}

const paces = {
  ahead: [TrendingUp, '额度消耗快于时间进度'],
  under: [TrendingDown, '额度消耗慢于时间进度'],
  on: [Gauge, '额度消耗与时间进度一致'],
}
function WindowBar({ slot, now }) {
  const { remaining, tick, pace } = quotaBar(slot,now)
  const [Icon, title] = paces[pace] || []
  const reset = resetText(slot.resetsAt,now)
  return <div className="u-window">
    <div>{slot.label && <div className="u-window-label">{slot.label}</div>}
      <div className="u-number"><strong>{remaining}%</strong>剩余
        {Icon && <span title={title}><Icon aria-label={title}/></span>}</div>
    </div>
    <div className="u-meter" role="meter" aria-label={(slot.label || '额度')+'剩余'} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={remaining} title={slot.resetsAt ? '重置时间 '+new Date(slot.resetsAt).toLocaleString() : undefined}>
      <div className="u-fill" style={{width:remaining+'%'}}/>
      {tick!=null && <i style={{left:tick+'%'}} title={'周期剩余 '+tick+'%'}/>}
      {reset && <span><RotateCw/>{reset}</span>}
    </div>
  </div>
}

function Limits({ providers }) {
  const [now, update] = useState(Date.now)
  useEffect(()=>{ const id=setInterval(()=>update(Date.now()),30000);return ()=>clearInterval(id) },[])
  return <div className="u-cards">{providers.map(p=>
    <section className="u-quota" key={p.id}>
      <h3 className="u-flex" title={p.checked ? '检查于 '+new Date(p.checked).toLocaleString() : undefined}>
        <Logo p={p}/>{p.name}{p.driver==='dsh' && <small>预充值余额</small>}</h3>
      {p.balances?.map(b=><div key={b.currency} className="u-balance">
        <small>可用余额 · {b.currency}</small>
        <strong>{b.currency==='CNY'?'¥':'US$'}{b.remaining}</strong>
        <div className="u-flex"><span>充值余额 {b.paid}</span><span>赠送余额 {b.gift}</span></div>
        {!p.available && <small>当前账户不可用</small>}
      </div>)}
      {p.windows?.map((w,i)=><WindowBar key={i} slot={w} now={now}/>)}
      {!p.balances?.length && !p.windows?.length && <p>{p.pending ? '正在查询…' : p.notice || '当前账户未返回额度信息。'}</p>}
      {p.notice && (p.windows?.length || p.balances?.length) ? <small>{p.notice}</small> : null}
    </section>
  )}</div>
}

function Overview({ data, providers, prefs, detail, select, change }) {
  const { days, prices } = prefs
  const metric = prefs.metric === 'tokens' ? 'total' : 'cost'
  const rows = data.rows.filter(r=>providers.some(p=>p.id===r.id) && (!detail || r.id===detail.id && r.model===detail.model))
  const summary = sum(rows)
  const items = providers.filter(p=>!detail || p.id===detail.id).map(p=>({ ...p, stats:sum(rows.filter(r=>r.id===p.id)) }))
    .sort((a,b)=>b.stats[metric]-a.stats[metric])
  const model = detail?.model
  return <>
    {detail && <button className="u-back u-flex" onClick={()=>select(null)}><ChevronLeft/>所有模型 / {model}</button>}
    <div className="u-summary">
      <div className="u-highlights">
        <div className="u-big">{display(summary,metric)}</div>
        <small>{summary.sessions} 个会话{metric==='cost' && (summary.reported===summary.requests && summary.requests ? ' · 提供方报告' :
          summary.reported?' · 提供方报告和 API 估算':' · API 估算')}</small>
        {items.map(p=><div key={p.id} className="u-item">
          <div className="u-flex"><i style={{background:p.color}}/><Logo p={p}/><span>{p.name}</span>
            {!!p.stats.sessions && <small>{p.stats.sessions} 个会话</small>}<strong>{display(p.stats,metric)}</strong></div>
          {!!p.stats.requests && <small>占{metric==='cost'?'费用':' token '}的 {summary[metric] && display(p.stats,metric)!=='—'?
            percent(p.stats[metric],summary[metric]).toFixed(1)+'%':'—'} · {metric==='cost'?tokens(p.stats.total)+' token':costOf(p.stats)}</small>}
        </div>)}
      </div>
      <Chart rows={rows} providers={items} metric={metric} data={data} days={days}/>
    </div>
    {providers.map(p=>p.notice && <p key={p.id}>{p.notice}</p>)}
    {!!data.warnings?.some(id=>providers.some(p=>p.id===id)) && <p>部分本机历史暂时无法读取，统计可能不完整。</p>}
    {!!summary.unpriced && <p>{summary.unpriced} 次请求缺少单价，已计入 token，未计入费用。点击模型可补充单价。</p>}
    {rows.length ? <>
      <Totals total={summary} metric={metric}/>
      {detail && <Prices key={model+JSON.stringify(prices[model])} model={model} custom={prices} list={data.prices[model]} save={prices=>change({prices})}/>}
      <Breakdown key={detail?.key || metric} rows={rows} providers={providers} total={summary} days={days} metric={metric} detail={detail} select={select}/>
    </> : <p>此时间段没有可用的本机用量记录。</p>}
    <small>统计本机 CLI 历史。同一目录只计一次。API 估算不代表订阅账单或充值扣款。</small>
  </>
}

const initial = { metric:'limits',days:30,hidden:[],prices:{} }
function Page({ workspace, dialog, initialMetric, onUpdated }) {
  const [prefs, setPrefs] = useState(null)
  const [viewMetric, setViewMetric] = useState(initialMetric || null)
  const [data, setData] = useState(null)
  const [busy, mark] = useState(true)
  const [error, fail] = useState('')
  const [refresh, request] = useState(0)
  const applied = useRef(0)
  const [detail, show] = useState(null)
  const [device, choose] = useState(false)
  const scroll = useRef()
  const { days,hidden,prices } = prefs || initial
  const metric = viewMetric || (prefs || initial).metric
  const limits = metric==='limits'
  const host = workspace.view().state.deviceName || '本机'
  const providers = (data?.providers || []).map(p=>({...p,color:p.color || colors[p.driver]}))
  const visible = providers.filter(p=>!hidden.includes(p.id))
  const active = visible.filter(p=>p.access && p.plugin)
  const query = input=>workspace.providers({ action:'usage', ...input })
  const select = value=>{show(value);scroll.current?.scrollTo(0,0)}
  const change = changes=>{
    if (!prefs) return
    if (changes.metric) setViewMetric(null)
    const next = {...prefs,...changes}
    if (!changes.prices) select(null)
    setPrefs(next)
    query({mode:'preferences',value:next}).then(()=>onUpdated?.()).catch(e=>fail(e.message))
  }
  useEffect(()=>{
    let live = true
    query({ mode:'preferences' }).then(p=>{if(live)setPrefs(p || initial)}).catch(e=>{ if(live){fail(e.message);mark(false)} })
    return ()=>{live=false}
  },[])
  useEffect(()=>{
    if (!prefs) return
    let live = true
    mark(true)
    fail('')
    async function load() {
      const force = applied.current !== refresh
      applied.current = refresh
      if (!limits) {
        const args = { mode:'history',days,prices }
        const result = await query({ ...args, provisional:!force, refresh:force })
        if (!live) return
        setData({...result,days,limits})
        if (result.refreshing) {
          const updated = await query(args)
          if (live) setData({...updated,days,limits})
        }
        return
      }
      const result = await query({ mode:'index',days })
      if (!live) return
      const pending = result.providers.map(p=>({...p,pending:p.access && p.plugin && (force || p.pending !== false)}))
      setData({providers:pending,days,limits})
      await Promise.all(pending.filter(p=>p.pending).map(async p=>{
        let resolved
        try {
          const response = await query({mode:'limits',days,instance:p.id,refresh:force})
          resolved = response.providers.find(entry=>entry.id===p.id)
        } catch { /* Keep independent results if this account failed. */ }
        if (live) setData(prev=>({...prev,providers:prev.providers.map(entry=>entry.id!==p.id?entry:
          resolved || {...entry,pending:false,notice:'查询失败，请刷新后重试。'})}))
      }))
      if (live) onUpdated?.()
    }
    load().catch(e=>{if(live)fail(e.message)}).finally(()=>{if(live)mark(false)})
    return ()=>{live=false}
  },[!!prefs,limits,days,refresh,prices])
  useEffect(()=>{
    function keys(e) {
      if (!dialog.open || e.isComposing) return
      if (e.key==='Escape') {
        const filter = dialog.querySelector('details[open]')
        if (filter) filter.open=false
        else if (detail) select(null)
        else dialog.close()
      } else if (e.target.closest('input,textarea,select,details[open]')) return
      else if ((e.metaKey || e.ctrlKey) && e.shiftKey && /^Digit[1-4]$/.test(e.code) && !limits) change({days:daysList[Number(e.code.at(-1))-1]})
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && ['c','t','l'].includes(e.key)) change({metric:({c:'cost',t:'tokens',l:'limits'})[e.key]})
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown',keys,true)
    return ()=>window.removeEventListener('keydown',keys,true)
  })
  async function enable(id) {
    mark(true)
    try {
      const rows = await workspace.providers({action:'read'})
      const row = rows.find(p=>p.id===id)
      const config = Object.fromEntries(Object.keys(defaults(id)).map(k=>[k,row[k]]))
      await workspace.providers({action:'save',id,config:{...config,usageAccess:true}})
      request(n=>n+1)
    } catch(e){fail(e.message);mark(false)}
  }
  return <>
    <div className="u-bar u-flex">
      <b>用量</b><span>/</span>
      <Filter title={device?host:'所有环境'}>
        {[false,true].map(v=><button role="menuitemradio" aria-checked={v===device} key={String(v)}
          onClick={e=>{choose(v); e.currentTarget.closest('details').open=false}}>
          {v && <Laptop/>}{v?host:'所有环境'}{device===v && <Check/>}</button>)}
      </Filter>
      <span>/</span>
      <Filter title={visible.length===providers.length?'所有提供方':visible.length===1?visible[0].name:visible.length+' 个提供方'}>
        <button role="menuitemcheckbox" aria-checked={!hidden.length} onClick={()=>change({hidden:[]})}>所有提供方{!hidden.length && <Check/>}</button>
        {providers.map(p=><button key={p.id} role="menuitemcheckbox" aria-checked={!hidden.includes(p.id)}
          onClick={()=>change({hidden:hidden.includes(p.id)?hidden.filter(id=>id!==p.id):[...hidden,p.id]})}>
          <Logo p={p}/>{p.name}{!hidden.includes(p.id) && <Check/>}</button>)}
      </Filter>
      <div className="u-controls u-flex">
        {!limits && <Options label="时间范围" value={days} change={days=>change({days})}
          items={daysList.map(d=>[d,d===1?'过去 24 小时':d+' 天'])}/>}
        <Options label="用量类型" value={metric} change={metric=>change({metric})} items={modes}/>
        <button className="u-tool" title="刷新" aria-label="刷新" disabled={busy} onClick={()=>prefs?request(n=>n+1):setPrefs(initial)}><RefreshCw className={busy?'u-spin':''}/></button>
        <button className="u-tool" aria-label="关闭" title="关闭（Esc）" onClick={()=>dialog.close()}><X/></button>
      </div>
    </div>
    <div className="u-scroll" ref={scroll} aria-busy={busy}>
      <div className="u-main">
        {error && <p role="alert">{error}</p>}
        {data && data.limits===limits && data.days===days ? <>
          {!visible.length && <button className="u-link" onClick={()=>change({hidden:[]})}>显示所有提供方</button>}
          {!!active.length && (limits?<Limits providers={active}/>:<Overview {...{data,providers:active,prefs,detail,select,change}}/>)}
          {visible.some(p=>!p.access || !p.plugin) && <section className="u-permissions">
            <h3>用量访问</h3>
            <small>启用后会读取此 CLI 在本机的用量历史，并向对应的官方服务查询额度或预充值余额。可在智能体提供方设置中关闭。</small>
            {visible.filter(p=>!p.access || !p.plugin).map(p=><div key={p.id} className="u-flex"><Logo p={p}/>{p.name}
              {p.plugin?<button className="u-link" onClick={()=>enable(p.id)}>启用用量访问</button>:<small>请先在插件中启用执行器并重启</small>}
            </div>)}
          </section>}
        </> : busy && <p role="status">正在读取用量…</p>}
      </div>
    </div>
  </>
}

function quotaTooltip(provider, item, now) {
  const lines = [provider.name]
  if (item.kind === 'percent') {
    for (const w of item.windows) {
      const base = t('usage.bar.window', { label: w.label ? w.label + ' · ' : '', used: w.used, remaining: w.remaining })
      const reset = w.resetsAt ? resetText(w.resetsAt, now) : ''
      lines.push(reset ? base + ' · ' + t('usage.bar.resetAt', { time: reset }) : base)
    }
    if (item.notice) lines.push(item.notice)
  } else if (item.kind === 'balance') {
    for (const b of item.balances) {
      lines.push(t('usage.bar.balance', { currency: b.currency, amount: b.remaining }))
    }
    if (item.unavailable) lines.push(t('usage.bar.unavailable'))
    if (item.notice) lines.push(item.notice)
  } else if (item.kind === 'pending') {
    lines.push(t('usage.bar.loading'))
  } else {
    lines.push(item.notice || t('usage.bar.warning'))
  }
  if (provider.checked) {
    lines.push(t('usage.bar.checkedAt', { time: new Date(provider.checked).toLocaleTimeString() }))
  }
  lines.push(t('usage.bar.openDetails'))
  return lines.join('\n')
}

function QuotaBar({ workspace, bar, openLimits, signal }) {
  const [providers, setProviders] = useState([])
  const [hidden, setHidden] = useState([])
  const [busy, setBusy] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [autoTick, setAutoTick] = useState(0)
  const [, setLocaleTick] = useState(0)
  const appliedRefresh = useRef(0)
  const { enabled, ready, version, providerSig } = signal

  useEffect(() => onLocaleChange(() => setLocaleTick(n => n + 1)), [])

  useEffect(() => {
    if (!enabled || !ready) return
    const id = setInterval(() => {
      if (!document.hidden) setAutoTick(n => n + 1)
    }, limitsRefreshMs)
    return () => clearInterval(id)
  }, [enabled, ready])

  useEffect(() => {
    if (!enabled || !ready) {
      setProviders([])
      setBusy(false)
      return
    }
    let live = true
    const force = appliedRefresh.current !== refreshTick
    appliedRefresh.current = refreshTick
    const query = input => workspace.providers({ action: 'usage', ...input })
    async function load() {
      setBusy(true)
      const [prefRes, indexRes] = await Promise.all([
        query({ mode: 'preferences' }).catch(() => null),
        query({ mode: 'index', days: daysList[0] }),
      ])
      if (!live) return
      const nextHidden = Array.isArray(prefRes?.hidden) ? prefRes.hidden : []
      setHidden(nextHidden)
      const pending = (indexRes.providers || []).map(p => ({
        ...p,
        pending: p.access && p.plugin && (force || p.pending !== false),
      }))
      setProviders(pending)
      const targets = visibleQuotaProviders(pending, nextHidden).filter(p => p.pending)
      await Promise.all(targets.map(async p => {
        let resolved
        try {
          const response = await query({ mode: 'limits', days: daysList[0], instance: p.id, refresh: force })
          resolved = response.providers.find(entry => entry.id === p.id)
        } catch { /* Keep independent results if this provider failed. */ }
        if (live) {
          setProviders(prev => prev.map(entry => entry.id !== p.id ? entry :
            resolved || { ...entry, pending: false, notice: entry.notice || t('usage.bar.warning') }))
        }
      }))
    }
    load().catch(() => {}).finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [enabled, ready, version, providerSig, refreshTick, autoTick])

  const items = visibleQuotaProviders(providers, hidden)
  const show = !!(enabled && ready && items.length)
  useLayoutEffect(() => {
    bar.hidden = !show
  }, [bar, show])

  if (!show) return null
  const now = Date.now()
  return <div className="u-strip">
    <span className="u-strip-label">{t('usage.bar.used')}</span>
    <div className="u-strip-list" role="group" aria-label={t('usage.bar.label')}>
      {items.map(p => {
        const item = quotaStripItem(p)
        const title = quotaTooltip(p, item, now)
        const summary = item.kind === 'percent' ? item.used + '%'
          : item.kind === 'balance' ? item.text
          : item.kind === 'pending' ? t('usage.bar.loading')
          : t('usage.bar.warning')
        return <button key={p.id} type="button" className="u-strip-item"
          data-kind={item.kind} data-tone={item.tone || (item.unavailable ? 'warn' : 'normal')}
          title={title} aria-label={`${p.name} ${summary}`}
          onClick={e => openLimits(e.currentTarget)}>
          <Logo p={p}/>
          {item.kind === 'percent' ? <span className="u-strip-val">{item.used}<small>%</small></span>
            : item.kind === 'balance' ? <span className="u-strip-val u-strip-bal">{item.text}</span>
            : item.kind === 'pending' ? <span className="u-strip-pending">…</span>
            : <AlertTriangle className="u-strip-warn" aria-hidden="true"/>}
        </button>
      })}
    </div>
    <button type="button" className="u-strip-refresh" disabled={busy}
      title={t('usage.bar.refresh')} aria-label={t('usage.bar.refresh')}
      onClick={() => setRefreshTick(n => n + 1)}>
      <RefreshCw className={busy ? 'u-spin' : ''} aria-hidden="true"/>
    </button>
  </div>
}

function providerSignature(providers) {
  if (!providers || typeof providers !== 'object') return ''
  return JSON.stringify(Object.entries(providers).sort(([a], [b]) => a.localeCompare(b)).map(([id, info]) => [
    id, !!info?.enabled, !!info?.available, !!info?.checking, info?.name || '', !!info?.usageEnabled,
  ]))
}

export function createUsage(workspace, beforeOpen) {
  const entry = document.getElementById('showUsage'), dialog = document.getElementById('workUsage')
  const bar = document.getElementById('quotaBar')
  const root = createRoot(dialog)
  const barRoot = bar ? createRoot(bar) : null
  let returnFocus = entry
  let stripSignal = { enabled: false, ready: false, version: 0, providerSig: '' }

  function renderBar() {
    if (!barRoot) return
    barRoot.render(<QuotaBar workspace={workspace} bar={bar} openLimits={trigger => openDialog('limits', trigger)} signal={stripSignal}/>)
  }

  function bumpBar() {
    stripSignal = { ...stripSignal, version: stripSignal.version + 1 }
    renderBar()
  }

  function openDialog(initialMetric = null, trigger = entry) {
    if (document.querySelector('dialog:modal')) return
    beforeOpen()
    returnFocus = trigger || entry
    showDialog(dialog, returnFocus)
    root.render(<Page workspace={workspace} dialog={dialog} initialMetric={initialMetric} onUpdated={bumpBar}/>)
  }

  entry.onclick = () => openDialog(null, entry)
  dialog.addEventListener('close', () => {
    root.render(null)
    const target = returnFocus?.isConnected ? returnFocus : entry
    target?.focus({ preventScroll: true })
    bumpBar()
  })
  document.getElementById('workSettings')?.addEventListener('close', () => {
    if (stripSignal.enabled && stripSignal.ready) bumpBar()
  })
  dismissOnBackdrop(dialog)

  return {sync({ state, ready }) {
    entry.hidden = !state.usage
    entry.disabled = !ready
    if (dialog.open && (!state.usage || !ready)) dialog.close()
    const nextEnabled = !!state.usage
    const nextReady = !!ready
    const nextSig = providerSignature(state.providers)
    if (stripSignal.enabled !== nextEnabled || stripSignal.ready !== nextReady || stripSignal.providerSig !== nextSig) {
      stripSignal = { ...stripSignal, enabled: nextEnabled, ready: nextReady, providerSig: nextSig }
      renderBar()
    }
  }}
}
