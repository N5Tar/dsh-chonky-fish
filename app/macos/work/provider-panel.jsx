// T3 Code ProviderSettingsPanel / ProviderInstanceCard, adapted to the local work plugins.
import { TextGenerators } from './text-generators.jsx'
import { Dropdown } from './dropdown.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, ChevronDown, Eye, EyeOff, Laptop, Lock, Pencil, Plus, RefreshCw, Trash2, Undo2, X } from 'lucide-react'
import { authMethods, defaults, effective, providerNames, suggestInstance } from '../../desktop/work/algorithms/provider-settings.js'
import { ProviderModels, Switch, Tool } from './provider-models.jsx'

const label = c => c.name || providerNames[c.driver]
const operationLabels = { check: '正在检查…', login: '请在浏览器完成登录', logout: '正在退出…', update: '正在更新…' }
function status(c) {
  if (!c.plugin) return '执行器插件未启用'
  if (c.operation) return operationLabels[c.operation]
  if (c.error || c.reason) return c.error || c.reason
  if (c.driver === 'dsh' && c.authenticated) return '已配置凭证 · DeepSeek 预充值'
  if (c.authenticated) return '已认证' + (c.plan ? ' · ' + c.plan : '')
  return c.authenticated === false ? '未登录' : '尚未检查'
}
function Logo({ driver }) {
  return <img alt={providerNames[driver]} aria-hidden="true" src={document.getElementById('sidebar-' + driver).content.firstElementChild.src} />
}
function Row({ title, hint, children }) {
  return <div className="pr-line pr-field">
    <div className="pr-grow"><strong>{title}</strong>{hint && <small>{hint}</small>}</div>
    <div className="pr-value">{children}</div>
  </div>
}

function Field({ title, hint, value, placeholder, commit, secret, saved }) {
  return <Row title={title} hint={hint}>
    <input key={value} type={secret ? 'password' : 'text'} autoComplete="off" aria-label={title} defaultValue={value}
      placeholder={saved ? '已保存，输入新值以替换' : placeholder}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
      onBlur={async e => {
        const node = e.currentTarget, next = node.value.trim()
        if (secret) node.value = ''
        if (next !== (value || '') && !await commit(next)) node.value = value || ''
      }} />
    {saved && <Tool label={'清除' + title} onClick={() => commit('')}><X /></Tool>}
  </Row>
}

function Variables({ entries, patch }) {
  const [index, setIndex] = useState(-1)
  const [sensitive, protect] = useState(false)
  const old = entries[index]
  const open = i => { setIndex(i); protect(entries[i]?.sensitive ?? true) }
  return <section>
    <h3>环境</h3>
    <Row title="变量" hint="各实例的 API 密钥、基础 URL 和其他 CLI 设置。">
      <button onClick={() => open(entries.length)}><Plus />添加变量</button>
    </Row>
    {entries.map((v,i) => <div className="pr-line" key={v.name}>
      <div className="pr-grow">{v.name}<small>{v.sensitive ? '敏感值 · 已单独保存' : v.value}</small></div>
      <Tool label={'编辑变量 ' + v.name} onClick={() => open(i)}><Pencil /></Tool>
      <Tool label={'移除变量 ' + v.name} onClick={() => { setIndex(-1); patch({ environment: entries.filter((_, j) => i !== j) }) }}><Trash2 /></Tool>
    </div>)}
    {index >= 0 && <form className="pr-box" key={index} onSubmit={async e => {
      e.preventDefault()
      const fields = new FormData(e.currentTarget)
      const name = fields.get('name').trim(), value = fields.get('value')
      const environment = [...entries]
      environment[index] = { name, sensitive, ...(value || !sensitive || name !== old?.name ? { value } : {}) }
      if (await patch({ environment })) setIndex(-1)
    }}>
      <label>变量名<input required name="name" defaultValue={old?.name} placeholder="NAME" /></label>
      <label>变量值<input required={!old?.sensitive || !sensitive} type={sensitive ? 'password' : 'text'} autoComplete="off" name="value"
        defaultValue={old?.value} placeholder={old?.sensitive ? '留空保留原值' : '值'} /></label>
      <div className="pr-actions"><label className="pr-grow"><input type="checkbox" checked={sensitive}
        onChange={e => protect(e.target.checked)} /><Lock size={13} />敏感值，单独保存</label>
        <button type="button" onClick={() => setIndex(-1)}>取消</button><button>保存变量</button>
      </div>
    </form>}
  </section>
}

function Accent({ color, change }) {
  return <div className="pr-accent">
    <label style={{ color: color || undefined }} title="标记颜色">
      {color ? <i style={{ background: color }} /> : <Plus size={16} />}
      <input aria-label="标记颜色" type="color" value={color || __PROVIDER_COLOR__} onChange={e => change(e.target.value)} />
    </label>
    {color && <Tool label="清除标记颜色" onClick={() => change('')}><X /></Tool>}
  </div>
}

function AddProvider({ rows, send, cancel }) {
  const [driver, setDriver] = useState('codex')
  const [color, change] = useState('')
  const [pending, wait] = useState(false)
  const [name, rename] = useState('')
  const [custom, identify] = useState(null)
  const suggested = suggestInstance(driver, name, rows, __PROVIDER_ID_LENGTH__)
  const [enabled, toggle] = useState(true)
  return <form className="pr-detail pr-add" onSubmit={async e => {
    e.preventDefault()
    const fields = new FormData(e.currentTarget)
    const id = driver + '.' + fields.get('key').trim()
    wait(true)
    await send({ action: 'add', id, config: { ...defaults(id), enabled, color, name: fields.get('name').trim(),
      binaryPath: fields.get('path').trim() } })
    wait(false)
  }}>
    <h2>添加提供方</h2>
    <div className="pr-actions">{Object.entries(providerNames).map(([id,name]) =>
      <button type="button" key={id} aria-pressed={id === driver} onClick={() => setDriver(id)}><Logo driver={id} />{name}</button>)}</div>
    <Row title="显示名称"><Accent color={color} change={change} /><input required aria-label="显示名称" name="name"
      onChange={e => rename(e.target.value)} placeholder="例如，工作" /></Row>
    <Row title="实例 ID" hint="字母、数字、短横线或下划线。">
      <span>{driver}.</span><input required name="key" aria-label="实例 ID" maxLength={__PROVIDER_ID_LENGTH__ - driver.length - 1}
        value={custom ?? suggested} onChange={e => identify(e.target.value)} pattern="[a-zA-Z0-9_\-]+" placeholder="work" />
    </Row>
    <Row title="可执行文件路径"><input name="path" aria-label="可执行文件路径" placeholder={driver} /></Row>
    <Row title="启用" hint="默认复用本机登录。也可以先停用，配置好运行环境后再启用。">
      <Switch label="启用新实例" checked={enabled} onChange={toggle} />
    </Row>
    <div className="pr-actions"><button type="button" onClick={cancel}>取消</button><button className="pr-primary" disabled={pending}>添加</button></div>
  </form>
}

function Usage({ entry, patch }) {
  const { usage, quota, usageAccess, driver } = entry
  const limits = quota?.length ? quota : [usage?.primary, usage?.secondary].filter(Number.isFinite)
  const values = [
    limits.length && '已用配额 ' + limits.map(n => n + '%').join(' · '),
    usage?.size && '上下文 ' + usage.used + ' / ' + usage.size,
    usage?.total && usage.total.toLocaleString() + ' tokens',
  ].filter(Boolean)
  const hint = driver === 'cursor' ? '通过提供方环境变量 CURSOR_API_KEY 查询 Cursor 账号历史与本期额度。' : '在用量面板统计此 CLI 的本机历史，并查询' + (driver === 'dsh' ? ' DeepSeek 官方预充值余额。' : '当前账号额度。')
  return <Row title="用量访问" hint={usageAccess && values.length ? values.join(' · ') : hint}>
    <Switch label="用量访问" checked={!!usageAccess} onChange={usageAccess => patch({ usageAccess })} />
  </Row>
}

function Editor({ entry: c, health, send, scoped }) {
  const [reveal, show] = useState(false)
  const [confirm, ask] = useState('')
  const patch = changes => send({ action: 'save', id: c.id, changes })
  const action = action => send({ action, id: c.id })
  const codex = c.driver === 'codex'
  const cloud = ['agent-platform','oauth-business'].includes(c.authMethod)
  const keyAuth = ['gemini-api-key','agent-platform'].includes(c.authMethod)
  const title = label(c)
  const prompts = {
    reset: '将此实例恢复为默认值？项目覆盖、模型偏好和保存的变量也会清除。',
    delete: '移除此实例？历史对话仍会保留，关联会话将改用内置提供方。',
    logout: '退出此 CLI 的登录？使用相同本机账号的其他应用也会受影响。',
    login: '切换本机 CLI 账号？使用相同登录的其他应用也会受影响。',
    update: '使用本机 CLI 的更新命令更新安装？其他使用该 CLI 的应用也会受影响。',
  }
  return <div className="pr-detail">
    <div className="pr-head"><Logo driver={c.driver} /><h2 className="pr-grow">{title}</h2>
      <code>{c.version ? 'v' + c.version : ''}</code>
      <Tool label="恢复默认设置" onClick={() => ask('reset')}><Undo2 /></Tool>
      {c.id.includes('.') && <Tool label="删除实例" onClick={() => ask('delete')}><Trash2 /></Tool>}
    </div>
    {confirm && <div className="pr-box" role="alert">
      {prompts[confirm]}<div className="pr-actions">
        <button onClick={() => ask('')}>取消</button><button onClick={() => { action(confirm); ask('') }}>确认</button>
      </div>
    </div>}
    {scoped && <small>开关仅应用于所选项目。以下实例配置在此设备的所有项目中共享。</small>}
    <div className="pr-account">
      <strong>状态</strong>
      <div>{c.authenticated && c.email && !c.operation ? <>
        已认证身份　<button className="pr-email" aria-label={reveal ? '隐藏账号' : '显示账号'} onClick={() => show(!reveal)}>
          {reveal ? c.email : '••••••••••••••'}{reveal ? <EyeOff /> : <Eye />}</button> · {c.plan}
      </> : status(c)}</div>
      {!c.plugin && <small>{c.reason}</small>}
      {c.driver !== 'dsh' && c.plugin && c.available && <div className="pr-actions">
        {c.operation && c.operation !== 'check' ? <button onClick={() => action('cancel')}>取消操作</button> : <>
          {!keyAuth && <button disabled={!!c.operation} onClick={() => c.authenticated ? ask('login') : action('login')}>{c.authenticated ? '切换账号' : '登录'}</button>}
          {!keyAuth && c.authenticated && <button disabled={!!c.operation} onClick={() => ask('logout')}>退出登录</button>}
          <button disabled={!!c.operation} onClick={() => { ask('update'); document.querySelector('.pr-detail').scrollTop = 0 }}>更新 CLI</button>
        </>}
      </div>}
    </div>
    <Row title="显示名称">
      <Accent color={c.color} change={color => patch({ color })} />
      <input aria-label="显示名称" key={c.name} defaultValue={c.name} placeholder={providerNames[c.driver]}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur() }}
        onBlur={async e => {
          const input = e.currentTarget, name = input.value.trim()
          if (name !== c.name && !await patch({ name })) input.value = c.name
        }} />
    </Row>
    <Usage entry={c} patch={patch} />
    <section>
      <h3>运行环境</h3>
      {c.driver === 'agy' && <Row title="登录方式" hint="使用 API 密钥或 Vertex AI 可能产生按量费用。">
        <Dropdown aria-label="登录方式" value={c.authMethod} onChange={e => patch({ authMethod: e.target.value })}>
          {Object.entries(authMethods).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </Dropdown>
      </Row>}
      {keyAuth && <Field title="API 密钥" hint="密钥在本机单独加密保存。" secret saved={c.hasKey} commit={apiKey => patch({ apiKey })} />}
      {cloud && <>
        <Field title="GCP 项目" placeholder="my-project-id" value={c.gcpProject} commit={gcpProject => patch({ gcpProject })} />
        <Field title="GCP 区域" placeholder="us-central1" value={c.gcpLocation} commit={gcpLocation => patch({ gcpLocation })} />
      </>}
      <Field title="可执行文件路径" hint={'此实例使用的 ' + providerNames[c.driver] + ' 可执行文件路径。'}
        value={c.binaryPath} placeholder={c.driver === 'cursor' ? 'cursor-agent' : c.driver} commit={binaryPath => patch({ binaryPath })} />
      {codex && <Field title="CODEX_HOME 路径" hint="留空沿用本机 Codex 的主目录、配置与登录。"
        value={c.homePath} placeholder="~/.codex" commit={homePath => patch({ homePath })} />}
      {c.driver !== 'dsh' && <Field title="启动参数" hint={'传给 ' + (codex ? 'codex app-server' : c.driver === 'agy' ? 'agy acp' : c.driver === 'cursor' ? 'cursor-agent acp' : 'grok agent stdio') + ' 的额外参数。密钥请用下方的敏感变量保存。'}
        value={c.launchArgs} commit={launchArgs => patch({ launchArgs })} />}
    </section>
    <Variables entries={c.environment} patch={patch} />
    <ProviderModels entry={c} patch={patch} health={health} />
  </div>
}

function Panel({ state, workspace }) {
  const [rows, setRows] = useState([])
  const [selected, select] = useState('codex')
  const [projects, scope] = useState([])
  const [error, fail] = useState('')
  const [saving, mark] = useState(0)
  const [now, tick] = useState(Date.now())
  const ref = useRef({ queue: Promise.resolve(), rows: [] }).current
  ref.background = state.providerRefreshSeconds
  const checked = Math.max(0,...rows.map(row => row.checkedAt || 0))
  const checking = rows.some(row => row.operation || row.checking)
  const c = rows.find(r => r.id === selected)
  const scoped = projects.length > 0
  function send(request) {
    const { action, id, changes } = request
    if (action !== 'read') { mark(n => n + 1); fail('') }
    ref.queue = ref.queue.then(async () => {
      if (changes) {
        const row = ref.rows.find(v => v.id === id)
        if (!row) return false
        const config = Object.fromEntries(Object.keys(defaults(id)).map(key => [key, row[key]]))
        request = { action, id, config: { ...config, ...changes } }
      }
      const data = await workspace.providers(request)
      ref.rows = data
      setRows(data)
      tick(Date.now())
      if (action === 'add') select(id)
      if (action === 'delete') select('codex')
      return true
    }).catch(e => { fail(e.message); return false }).finally(() => {
      if (action !== 'read') mark(n => n - 1)
    })
    return ref.queue
  }
  useEffect(() => {
    let open = true
    send({ action: 'read' }).then(() => {
      if (open && ref.rows.some(v => (v.enabled || Object.values(v.overrides).includes(true)) && v.plugin && !v.operation && Date.now() - (v.checkedAt || 0) >= __PROVIDER_REFRESH_MS__)) send({ action: 'refresh' })
    })
    const timer = setInterval(() => {
      tick(Date.now())
      if (ref.background) send({ action: 'read' })
    }, __PROVIDER_REFRESH_MS__)
    return () => { open = false; clearInterval(timer) }
  }, [])
  useEffect(() => {
    if (!checking) return
    const timer = setTimeout(() => send({ action: 'read' }), 600)
    return () => clearTimeout(timer)
  }, [rows, checking])
  const minutes = Math.max(0, Math.floor((now - checked) / 60000))
  const projectNames = state.projects.filter(p => projects.includes(p.id)).map(p => p.name)
  return <div className="pr-wrap">
    <div className="pr-scope">设置应用于
      <details data-prefs-menu><summary>{scoped ? projectNames.join('、') : '所有项目'}<ChevronDown /></summary>
        <div className="pr-scope-menu">
          <button onClick={e => { scope([]); e.currentTarget.closest('details').open = false }}>{!scoped && <Check />}所有项目</button>
          {state.projects.map(p => <label key={p.id} title={p.path}><input type="checkbox" checked={projects.includes(p.id)}
            onChange={e => scope(e.target.checked ? [...projects,p.id] : projects.filter(id => id !== p.id))} />{p.name}</label>)}
        </div>
      </details>位于<span><Laptop />{state.deviceName || '本机'}</span>
    </div>
    <div className="pr-head"><h2>智能体提供方</h2>
      <Tool label="添加提供方" onClick={() => select('new')}><Plus /></Tool>
      <button className="pr-refresh" disabled={checking} aria-label="刷新提供方状态" onClick={() => send({ action: 'refresh' })}>
        <RefreshCw />{checking ? '正在检查…' : saving ? '正在保存…' : !checked ? '检查状态' : minutes ? '检查于 ' + minutes + ' 分钟前' : '刚刚检查'}
      </button>
    </div>
    {error && <div role="alert" className="pr-error">{error}<Tool label="关闭提示" onClick={() => fail('')}><X /></Tool></div>}
    <div className="pr-grid">
      <aside>{rows.map(row => {
        const on = scoped ? projects.every(p => effective(row,p)) : row.enabled
        const mixed = scoped && !on && projects.some(p => effective(row,p))
        const overridden = projects.some(id => row.overrides[id] !== undefined)
        return <div className="pr-item" data-active={selected === row.id} key={row.id}>
          <button className="pr-select" aria-pressed={selected === row.id} onClick={() => { select(row.id); fail('') }}>
            <Logo driver={row.driver} /><span className="pr-grow"><span style={{ color: row.color || undefined }}>{label(row)}</span>
              {row.version && <code> v{row.version}</code>}
              <small>{mixed ? '部分项目已启用' : !on ? '已停用' : status(row)}</small>
            </span>
          </button>
          {overridden && <Tool label="恢复设备设置" onClick={() => send({ action: 'scope', id: row.id, projects, enabled: null })}><Undo2 /></Tool>}
          <Switch label={'启用 ' + label(row)} checked={on} onChange={enabled => send(scoped ?
            { action: 'scope', id: row.id, projects, enabled } : { action: 'save', id: row.id, changes: { enabled } })} />
        </div>
      })}
      <button className="pr-new" onClick={() => select('new')}><Plus />添加提供方</button></aside>
      {selected === 'new' ? <AddProvider rows={rows} send={send} cancel={() => select('codex')} /> : c &&
        <Editor key={c.id} entry={c} send={send} scoped={scoped} health={state.providers?.[c.id]} />}
    </div>
    {state.textGeneration && <TextGenerators workspace={workspace} providers={state.providers}/>}
    <details className="pr-advanced">
      <summary>高级</summary>
      <Field title="后台检查间隔（秒）" value={String(state.providerRefreshSeconds || 0)}
        hint="定期刷新提供方状态、版本和模型。设为 0 可关闭后台检查。"
        commit={value => send({ action: 'interval', seconds: Number(value) })} />
    </details>
  </div>
}

export function providerPanel(pane, workspace) {
  let root, state
  function render() { root?.render(<Panel workspace={workspace} state={state} />) }
  return {
    show(active) {
      if (!active) { root?.unmount(); root = null; return }
      root ??= createRoot(pane)
      render()
    },
    sync(ready, next) {
      pane.dataset.available = String(!!next.providerSettings && ready)
      if (state !== next) { state = next; render() }
    },
  }
}
