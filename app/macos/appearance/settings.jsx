import React, { useLayoutEffect, useState } from 'react'
import { Copy, Download, Eye, ImagePlus, Moon, Paintbrush, Pencil, Plus, RotateCcw, Sun, Trash2, X } from 'lucide-react'
import { resolveTheme, selectTheme, parseTheme, portableTheme, defaults, original } from './algorithms/theme.js'

const roles = { canvas: '底色', ink: '文字', muted: '辅助文字', accent: '强调色', surface: '卡片', sidebar: '侧栏' }
const modes = [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]

function Options({ label, value, items, select }) {
  return <div className="options" role="group" aria-label={label}>
    {items.map(([id, name]) => <button key={id} aria-pressed={id === value} onClick={() => select(id)}>{name}</button>)}
  </div>
}

function IconButton({ label, children, ...props }) {
  return <button title={label} aria-label={label} className="icon" {...props}>{children}</button>
}

function preview(c) {
  return { '--base': c.canvas, '--side': c.sidebar, '--fg': c.ink, '--tint': c.accent, '--surface': c.surface }
}

// Each half of the system tile uses its own selected theme.
function Wireframe({ mode, pair }) {
  return <span className={'frame ' + mode} aria-hidden="true">
    {['light', 'dark'].filter(half => mode === 'system' || mode === half).map(half =>
      <span className={'window ' + half} key={half} style={preview(pair[half])}>
        <span className="rail"><i/><i/><i/><i/></span>
        <span className="text"><i/><i/><i/></span>
        <span className="info"><i/><i/><i/></span>
        <span className="input"><i/><b/></span>
      </span>)}
  </span>
}

function ThemeCard({ theme, state, choose, copy, edit, custom }) {
  return <div className="tile" data-skin={theme.id}>
    <button className="whole" aria-label={'使用' + theme.name} onClick={() => choose(theme)} />
    <div className="pair">{modes.slice(1).map(([half, label]) => {
      const active = state[half] === theme.id
      return <button className="orb" key={half} data-half={half} style={preview(theme[half])}
        aria-pressed={active} title={theme.name + ' · ' + label} aria-label={theme.name + ' · ' + label} onClick={() => choose(theme, half)}>
        {active && <b>{half === 'light' ? <Sun/> : <Moon/>}</b>}
      </button>
    })}</div>
    <div className="tile-caption"><span title={theme.name}>{theme.name}{theme.published && ' · 已发布'}</span>
      {custom && <IconButton label={'编辑' + theme.name} onClick={edit}><Pencil/></IconButton>}
      <IconButton label={'复制' + theme.name} onClick={copy}><Copy/></IconButton>
    </div>
  </div>
}

export function Settings({ state, builtin, change, error, request, system, spec, image, dialog, pane }) {
  const [editing, edit] = useState(null)
  const [removing, remove] = useState(false)
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const current = resolveTheme(state, builtin, system.matches)
  const { asset, colors } = current
  const themes = [...builtin, ...state.custom]
  const pair = Object.fromEntries(['light', 'dark'].map(k => [k, themes.find(t => state[k] === t.id)?.[k] || original[k]]))
  const patch = (changes, continuous) => change({ ...state, ...changes }, continuous)
  const choose = (theme, half) => change(selectTheme(state, theme, half))
  useLayoutEffect(() => {
    if (editing) pane.shadowRoot.getElementById('editor')?.scrollIntoView({ block: 'nearest' })
  }, [editing, pane])
  async function run(fn) {
    if (busy) return
    setBusy(true)
    setProblem('')
    try { await fn() } catch (e) { setProblem(e.message || String(e)) } finally { setBusy(false) }
  }
  function start(item, action) {
    if (action !== 'edit' && state.custom.length >= spec.maxThemes) return setProblem('自定义主题已满，请先移除一个。')
    const id = action === 'edit' ? item.id : crypto.randomUUID()
    const data = parseTheme(item, id, item.asset, spec)
    if (!data) return setProblem('主题需要名称和有效的十六进制颜色。')
    if (action === 'copy') data.name = data.name.slice(0, spec.nameLength - 3) + ' 副本'
    if (action === 'new') data.name = '自定义主题'
    setDraft(data)
    remove(false)
    edit(id)
  }
  function done() {
    edit(null)
    setDraft(null)
    setProblem('')
  }
  function save() {
    const item = { ...draft, name: draft.name.trim() }
    const update = state.custom.some(t => t.id === item.id)
    const custom = update ? state.custom.map(t => t.id === item.id ? item : t) : [...state.custom, item]
    if (update) patch({ custom })
    else change({ ...selectTheme(state, item), wallpaper: 'theme', custom })
    done()
  }
  function deleteTheme() {
    if (!removing) return remove(true)
    patch({ light: state.light === editing ? defaults.light : state.light, dark: state.dark === editing ? defaults.dark : state.dark,
      custom: state.custom.filter(t => t.id !== editing) })
    done()
  }
  function range(key, label, px = false) {
    return <label className="range">{label}
      <input type="range" aria-label={label} min="0" max={px ? spec.maxBlur : 100} value={state[key]}
        onChange={e => patch({ [key]: e.target.valueAsNumber }, true)} />
      <output>{state[key]}{px ? ' px' : '%'}</output>
    </label>
  }
  const pick = () => run(async () => {
    const key = await request('pick')
    if (key) patch({ wallpaper: key })
  })
  const currentExport = () => portableTheme(state, current, spec)
  const source = ['theme', 'none'].includes(state.wallpaper) ? state.wallpaper : 'local'
  return <fieldset disabled={busy}>
    {(problem || error) && <p role="alert">{problem || error}</p>}
    <section id="modes">
      <h2>配色模式</h2>
      <div className="tiles modes" role="group" aria-label="配色模式">
        {modes.map(([id, label]) => <button key={id} className="mode" aria-pressed={state.mode === id} onClick={() => patch({ mode: id })}>
          <Wireframe mode={id} pair={pair}/>{label}
        </button>)}
      </div>
    </section>
    <section>
      <div className="row heading"><h2>主题</h2>
        <button onClick={() => start(currentExport(), 'new')}><Paintbrush/>创建主题</button>
        <button onClick={() => run(async () => { const t = await request('import'); if (t) start(t, 'import') })}><Plus/>添加主题</button>
      </div>
      <div className="tiles themes">{themes.map(t => <ThemeCard key={t.id} theme={t} state={state} choose={choose}
        custom={state.custom.includes(t)} copy={() => start(t, 'copy')} edit={() => start(t, 'edit')}/>)}</div>
      {draft && <div id="editor" className="box">
        <div className="row"><input aria-label="主题名称" type="text" maxLength={spec.nameLength} value={draft.name}
          onChange={e => setDraft({ ...draft, name: e.target.value })} />
          <IconButton label="取消编辑" onClick={done}><X/></IconButton>
        </div>
        <div className="colors">{['light', 'dark'].map(half => <div key={half}>
          <h3>{half === 'light' ? '浅色' : '深色'}</h3>
          {Object.entries(roles).map(([k, label]) => <label key={k} className="row">{label}<code>{draft[half][k]}</code>
            <input type="color" value={draft[half][k]} onChange={e => setDraft({ ...draft, [half]: { ...draft[half], [k]: e.target.value } })}/>
          </label>)}
        </div>)}</div>
        <div className="row">
          {state.custom.some(t => t.id === draft.id) && <button className="danger" onClick={deleteTheme}><Trash2/>{removing ? '确认删除' : '删除主题'}</button>}
          <span className="space"/><button onClick={done}>取消</button>
          <button className="primary" disabled={!draft.name.trim()} onClick={save}>保存主题</button>
        </div>
      </div>}
      <div className="row sub"><button onClick={() => run(() => request('export', { theme: currentExport() }))}><Download/>导出当前主题</button></div>
    </section>
    <section id="background">
      <div className="row heading"><h2>窗口背景</h2>
        <button onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); dialog.classList.add('peek') }}
          onLostPointerCapture={() => dialog.classList.remove('peek')}><Eye/>按住预览</button>
      </div>
      <div className="box">
        <Options label="背景图片" value={source} items={[['theme', '随主题'], ['local', '本地图片'], ['none', '无背景']]}
          select={id => id === 'local' ? pick() : patch({ wallpaper: id })}/>
        <div className={'preview ' + state.fit}>
          {asset && <img key={asset} src={image(asset)} alt="当前背景" onError={() => setProblem('无法读取背景，请重新选择图片。')}/>}
          <button onClick={pick}><ImagePlus/>{asset ? '更换图片' : '选择图片'}</button>
        </div>
        {asset && <>
          <Options label="图片尺寸" value={state.fit} items={[['cover', '铺满'], ['contain', '适应'], ['auto', '原始尺寸']]} select={fit => patch({ fit })}/>
          {range('x', '水平位置')}{range('y', '垂直位置')}{range('opacity', '图片不透明度')}{range('blur', '图片模糊', true)}
          <div className="row">遮罩颜色<span className="space"/>
            <button onClick={() => patch({ tint: '' })} disabled={!state.tint}>随主题</button>
            <input aria-label="遮罩颜色" type="color" value={state.tint || colors.canvas} onChange={e => patch({ tint: e.target.value }, true)}/>
          </div>
          {range('mask', '遮罩浓度')}
        </>}
      </div>
    </section>
    <section id="materials">
      <h2>面板材质</h2>
      <div className="box">
        {range('sidebar', '侧栏不透明度')}{range('toolbar', '工具栏不透明度')}
        {range('composer', '输入框不透明度')}{range('card', '卡片不透明度')}{range('glass', '毛玻璃模糊', true)}
      </div>
      {(matchMedia('(prefers-reduced-transparency: reduce)').matches || matchMedia('(prefers-contrast: more)').matches) &&
        <p>系统已开启降低透明度或增强对比度，背景图和透明效果暂时隐藏。</p>}
      <div className="row sub"><button onClick={() => { change({ ...state, ...defaults }); done() }}><RotateCcw/>恢复默认外观</button></div>
    </section>
  </fieldset>
}
