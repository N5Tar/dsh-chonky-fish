import React, { useEffect, useState } from 'react'
import { Pencil, Plus, Trash2, RefreshCw, Check, X } from 'lucide-react'
import { Dropdown } from './dropdown.jsx'
import { Switch, Tool } from './provider-models.jsx'
import { drivers } from '../../work/drivers.js'
import { providerNames } from '../../work/algorithms/provider-settings.js'
import { t, useLocale } from '../i18n.js'

const presets = { openai: 'OpenAI', anthropic: 'Anthropic', compatible: '兼容 OpenAI 的 API' }

function generatorChoices(data, providers) {
  return [
    ...(data?.generators || []),
    ...Object.entries(providers || {}).filter(([, provider]) => drivers[provider.driver]?.text && provider.enabled).map(([id, provider]) => ({
      id, cli: true, name: provider.name || providerNames[provider.driver] || id,
      models: (provider.models || []).filter(model => !model.hidden).map(model => model.id),
    })),
  ]
}
function Connection({ entry, busy, run, done }) {
  const [kind, setKind] = useState(entry.kind || 'openai')
  const [name, setName] = useState(entry.name || presets.openai)
  const [endpoint, setEndpoint] = useState(entry.endpoint || '')
  const [key, setKey] = useState('')
  const [clearKey, clear] = useState(false)
  const reuse = entry.hasKey && kind === entry.kind && endpoint === entry.endpoint && !clearKey
  async function submit(e) {
    e.preventDefault()
    const response = await run({ op:'connect', id:entry.id, name, kind, endpoint, key, clearKey })
    if (response) done(response.connected)
  }
  return <form className="tg-form" onSubmit={submit}>
    <div className="pr-head"><strong className="pr-grow">{entry.id ? '编辑生成器' : '连接生成器'}</strong>
      <Tool label="取消连接" disabled={busy} onClick={()=>done()}><X/></Tool></div>
    <label>提供方<Dropdown value={kind} onChange={e=>{
      const next = e.target.value
      setKind(next)
      if (name === presets[kind]) setName(presets[next])
      setKey('')
      setEndpoint('')
    }}>{Object.entries(presets).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Dropdown></label>
    <label>显示名称<input required value={name} onChange={e=>setName(e.target.value)}/></label>
    {kind === 'compatible' && <label>基础 URL<input type="url" required placeholder="https://example.com/v1"
      value={endpoint} onChange={e=>setEndpoint(e.target.value)}/></label>}
    <label>API 密钥<input type="password" autoComplete="off" spellCheck="false" value={key}
      required={kind !== 'compatible' && !reuse} placeholder={reuse ? '已保存，留空保留' : kind === 'compatible' ? '可选' : '输入密钥'}
      onChange={e=>setKey(e.target.value)}/></label>
    {kind === 'compatible' && !!entry.hasKey && <label>移除原密钥<input type="checkbox" checked={clearKey} onChange={e=>clear(e.target.checked)}/></label>}
    <div className="pr-actions"><small className="pr-grow">密钥加密保存在本机。连接后读取模型列表。</small>
      <button disabled={busy}>{busy ? '正在连接…' : '连接并保存'}</button></div>
  </form>
}

function ModelRow({ task:[name,label,hint], data, choices, run, busy }) {
  useLocale()
  const selected = data.selections[name]
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const effective = selected || data.selections.title
  const [tested, setTested] = useState('')
  const current = choices.find(c => c.id === selected?.provider)
  const listed = !selected || current?.models.includes(selected.model)
  const valid = listed || current?.cli
  return <div className="pr-line">
    <div className="pr-grow"><strong>{label}</strong><small>{hint}</small></div>
    <div className="pr-value">
      <Dropdown aria-label={label+'模型'} value={value} disabled={busy} onChange={e=>{
        const [provider, model] = e.target.value ? JSON.parse(e.target.value) : [null,null]
        setTested('')
        run({ op:'select', name, provider, model })
      }}>
        <option value="">{name === 'title' ? t('textGeneration.autoCurrentCli') : t('textGeneration.followTitle')}</option>
        {!listed && <option value={value} disabled={!valid}>{valid ? current.name : t('textGeneration.unavailable')} · {selected.model}</option>}
        {choices.map(c=><optgroup key={c.id} label={c.name}>{c.models.map(model=>
          <option key={model} value={JSON.stringify([c.id,model])}>{c.name} · {model}</option>)}</optgroup>)}
      </Dropdown>
      {effective && <button disabled={busy || !valid} aria-label={t('textGeneration.testModel', { label })} onClick={async()=>{
        setTested('')
        if (await run({ op:'test', ...effective })) setTested(JSON.stringify(effective))
      }}>{tested === JSON.stringify(effective) ? <><Check/>{t('textGeneration.modelReady')}</> : t('textGeneration.test')}</button>}
    </div>
  </div>
}

export function TextGenerators({ workspace, providers }) {
  useLocale()
  const tasks = [
    ['title','文本生成','会话标题等短文本'],
    ['git','版本控制','分支名称、提交信息和 PR 描述'],
    ['memory',t('memories.textTask'),t('memories.textTaskHelp')],
    ['speech','语音后处理','整理转写文本，保留原意'],
  ]
  const [data, setData] = useState(null)
  const [edit, setEdit] = useState(null)
  const [recent, setRecent] = useState('')
  const [remove, setRemove] = useState(null)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(input) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const next = await workspace.providers({ action:'textGenerators', ...input })
      if (next.generators) setData(next)
      return next
    } catch (e) { fail(e.message) } finally { setBusy(false) }
  }
  useEffect(()=>{ run({ op:'read' }) }, [])
  const choices = generatorChoices(data, providers)
  function open(entry) { setRecent(''); setRemove(null); setEdit(entry); fail('') }
  return <section className="tg">
    <div className="pr-head"><h2 className="pr-grow">文本生成器</h2>
      <button disabled={busy} onClick={()=>open({})}><Plus/>添加生成器</button></div>
    <div className="tg-card">
      {!edit && data?.generators.length === 0 && <div className="tg-empty"><strong>尚未添加文本生成器</strong>
        <small>默认使用当前 CLI。也可以连接独立 API 生成短文本。</small></div>}
      {data?.generators.map(row=><div key={row.id} className="pr-line">
        <div className="pr-grow"><strong>{row.name}</strong><small>{row.endpoint} · {row.models.length} 个模型{row.hasKey ? ' · 已设置密钥' : ''}</small></div>
        {remove === row.id ? <><small>移除并重置关联选择？</small>
          <button disabled={busy} onClick={async()=>{ if (await run({ op:'remove', id:row.id })) open(null) }}>移除</button>
          <button onClick={()=>setRemove(null)}>取消</button></> : <>
          <Tool label={'刷新 '+row.name+' 模型'} disabled={busy} onClick={()=>run({ op:'connect', id:row.id, kind:row.kind, name:row.name, endpoint:row.endpoint, key:'' })}><RefreshCw/></Tool>
          <Tool label={'编辑 '+row.name} disabled={busy} onClick={()=>open(row)}><Pencil/></Tool>
          <Tool label={'移除 '+row.name} disabled={busy} onClick={()=>{ open(null); setRemove(row.id) }}><Trash2/></Tool></>}
      </div>)}
      {edit && <Connection key={edit.id || 'new'} entry={edit} busy={busy} run={run} done={id=>{ open(null); setRecent(id) }}/>}
      {error && <div className="pr-error" role="alert">{error}{!data && <button onClick={()=>run({ op:'read' })}>重试</button>}</div>}
      {data && <>
        {recent && <p role="status">已连接。请在下方选择模型和用途。</p>}
        {tasks.map(task=><ModelRow key={task[0]} {...{task, data, choices, run, busy}}/>)}
        <div className="pr-line"><div className="pr-grow"><strong>整理语音转写</strong>
          <small>仅发送识别后的文字，整理失败时保留原文。</small></div>
          <Switch label="整理语音转写" checked={data.cleanup} disabled={busy} onChange={enabled=>run({ op:'cleanup', enabled })}/></div>
      </>}
    </div>
    <small>适用于本机所有项目。选用 API 后，对应用途的首条消息、代码差异或转写文本会发送至该服务。上下文压缩由对话 CLI 负责。</small>
  </section>
}

export function MemoryModelSelector({ workspace, onModelChange, refreshKey = 0 }) {
  useLocale()
  const [data, setData] = useState(null)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(input) {
    if (busy) return null
    setBusy(true)
    fail('')
    try {
      const next = await workspace.providers({ action:'textGenerators', ...input })
      if (Array.isArray(next?.generators) && next?.selections && typeof next.selections === 'object') {
        setData(next)
        if (input.op === 'select') await onModelChange?.()
      }
      return next
    } catch (cause) { fail(cause.message); return null }
    finally { setBusy(false) }
  }
  useEffect(() => { run({ op:'read' }) }, [refreshKey])
  const choices = generatorChoices(data, workspace.view().state.providers)
  const task = ['memory', t('memories.textTask'), t('memories.textTaskHelp')]
  return <div className="memory-model-selector">
    {data ? <ModelRow {...{ task, data, choices, run, busy }} /> : <small role="status">{t('textGeneration.loading')}</small>}
    {error && <small className="pr-error" role="alert">{error}</small>}
  </div>
}
