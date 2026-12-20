// Adapted from T3 Code's ProviderModelsSection (MIT, see T3-LICENSE.txt).
import { Dropdown } from './dropdown.jsx'
import React, { useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { effortLabel } from './model-options.js'

export function Switch({ label, checked, onChange, disabled }) {
  return <button type="button" className="pr-switch" role="switch" aria-label={label} aria-checked={checked}
    disabled={disabled} onClick={() => onChange(!checked)} />
}

export function Tool({ label, children, ...props }) {
  return <button type="button" className="tool-icon" title={label} aria-label={label} {...props}>{children}</button>
}

function ModelForm({ model, codex, save, cancel }) {
  const [levels, setLevels] = useState(model?.efforts ?? [])
  const [initial, setInitial] = useState(model?.defaultEffort || '')
  return <form className="pr-box" onSubmit={async e => {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    const id = fields.get('slug').trim()
    await save({ id, name: fields.get('label').trim() || id, ...(levels.length && {
      efforts: levels, defaultEffort: levels.includes(initial) ? initial : levels[0],
    }) })
  }}>
    <label>模型 ID<input name="slug" required defaultValue={model?.id} placeholder="CLI 调用的模型 ID" /></label>
    <label>显示名称<input name="label" defaultValue={model?.name} placeholder="使用模型 ID" /></label>
    {codex && <>
      <div>思考强度</div>
      <div className="pr-actions">{['none','minimal','low','medium','high','xhigh','max'].map(level =>
        <label key={level}><input type="checkbox" checked={levels.includes(level)} onChange={e =>
          setLevels(e.target.checked ? [...levels,level] : levels.filter(l => l !== level))} />{effortLabel(level)}</label>)}</div>
      {!!levels.length && <label>默认强度<Dropdown aria-label="默认强度" value={levels.includes(initial) ? initial : levels[0]} onChange={e => setInitial(e.target.value)}>
        {levels.map(l => <option key={l} value={l}>{effortLabel(l)}</option>)}</Dropdown></label>}
    </>}
    <div className="pr-actions"><button type="button" onClick={cancel}>取消</button><button>保存模型</button></div>
  </form>
}

export function ProviderModels({ entry, health, patch }) {
  const [filter, setFilter] = useState('')
  const [editing, edit] = useState(null)
  const [error, issue] = useState('')
  const { hidden, favorites, customModels, modelOrder } = entry
  const models = health?.models || []
  const builtins = models.filter(m => !m.custom).map(m => m.id)
  const allHidden = builtins.every(id => hidden.includes(id))
  const rows = models.filter(m => (m.name + ' ' + m.id).toLowerCase().includes(filter.trim().toLowerCase()))
  const favorite = id => favorites.includes(id) ? favorites.filter(v => v !== id) : [...favorites,id]
  const move = (id, direction) => {
    const items = models.map(m => m.id), index = items.indexOf(id)
    items.splice(index, 1)
    items.splice(index + direction, 0, id)
    patch({ modelOrder: items })
  }
  const save = async model => {
    const id = editing.id
    if (model && model.id !== id && models.some(m => m.id === model.id)) return issue('模型已存在。')
    const updated = id ? customModels.flatMap(m => m.id === id ? (model ? [model] : []) : [m]) : [...customModels, model]
    if (await patch({ customModels: updated, modelOrder: modelOrder.map(v => v === id ? model.id : v), favorites: favorites.flatMap(v => v === id ? model ? [model.id] : [] : [v]) })) edit(null)
  }
  return <section className="pr-models">
    <h3>模型 <small>{models.length} 个 · 已隐藏 {models.filter(m => m.hidden).length} 个</small></h3>
    <div className="pr-actions">
      <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="筛选模型" aria-label="筛选模型" />
      <button disabled={!builtins.length} onClick={() => patch({ hidden: allHidden ? hidden.filter(id => !builtins.includes(id)) : [...new Set([...hidden, ...builtins])] })}>{allHidden ? '全部启用' : '全部停用'}</button>
      <button onClick={() => { issue(''); edit({}) }}><Plus />添加自定义模型</button>
    </div>
    {editing && <ModelForm key={editing.id || 'new'} model={editing} codex={entry.driver === 'codex'} save={save} cancel={() => edit(null)} />}
    {editing && error && <small role="alert">{error}</small>}
    {health?.modelError && <small>{health.modelError}</small>}
    {!rows.length && <small>{filter ? '没有匹配的模型。' : health?.modelsStatus === 'loading' ? '正在读取模型…' : '尚未获取模型列表。'}</small>}
    {['收藏','可用模型','已从选择器隐藏'].map((title, index) => {
      const group = rows.filter(m => (m.favorite ? 0 : m.hidden ? 2 : 1) === index)
      return !!group.length && <React.Fragment key={title}><h4>{title}</h4>
        {group.map((m, i) => <div className="pr-line" key={m.id}>
          <Tool label={(m.favorite ? '取消收藏 ' : '收藏 ') + m.name} onClick={() => patch({ favorites: favorite(m.id) })}>
            <Star className={m.favorite ? 'pr-starred' : ''} />
          </Tool>
          <div className="pr-grow">{m.name}<small>{[m.id !== m.name && m.id,m.custom && '自定义',m.efforts?.map(effortLabel).join(' · ')].filter(Boolean).join(' · ')}</small></div>
          {!filter.trim() && group.length > 1 && <>
            <Tool label={'上移 ' + m.name} disabled={i === 0} onClick={() => move(m.id, -1)}><ArrowUp /></Tool>
            <Tool label={'下移 ' + m.name} disabled={i === group.length - 1} onClick={() => move(m.id, 1)}><ArrowDown /></Tool>
          </>}
          {m.custom ? <>
            <Tool label={'编辑 ' + m.name} onClick={() => { issue(''); edit(m) }}><Pencil /></Tool>
            <Tool label={'删除 ' + m.name} onClick={() => patch({ customModels: customModels.filter(v => v.id !== m.id),
              modelOrder: modelOrder.filter(v => v !== m.id), favorites: favorites.filter(v => v !== m.id) })}><Trash2 /></Tool>
          </> : <Switch label={'在选择器显示 ' + m.name} checked={!m.hidden} onChange={on =>
            patch({ hidden: on ? hidden.filter(v => v !== m.id) : [...hidden,m.id] })} />}
        </div>)}
      </React.Fragment>
    })}
  </section>
}
