import { workspacePath } from '../workspace-path.js'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { currentLocale, t, useLocale } from '../../i18n.js'
import { fileManagerLabel, shortcutLabel } from '../algorithms/shortcut.js'
import { createRoot } from 'react-dom/client'
import { Copy, Laptop, Folder, FolderGit2, ChevronDown, Check, Plus, GitBranch, GitPullRequest, FileDiff,
  Pin, PinOff, ChevronRight, Globe, Square, Play, Hammer, Bug, Wrench, FlaskConical, ListChecks, Terminal, Pencil, Trash2,
  FileDown, Bot, Gauge, ChartPie, RefreshCw, ExternalLink } from 'lucide-react'
import { contextMeter } from '../algorithms/context.js'
import { cardLayout, gitOptions, groupAgents, keyChord } from '../algorithms/details.js'
import { actions, Counts, DetailsDialog } from './dialogs.jsx'

const get = id=>document.getElementById(id)
const limits = __DETAILS__
const scriptIcons = {play:Play,test:FlaskConical,build:Hammer,debug:Bug,configure:Wrench,lint:ListChecks}
const optionKeys = {
  environment: 'details.option.environment', openIn: 'details.option.openIn', terminal: 'details.option.terminal',
  scripts: 'details.option.scripts', branch: 'details.option.branch', gitActions: 'details.option.gitActions',
  changes: 'details.option.changes', servers: 'details.option.servers', agents: 'details.option.agents',
  usage: 'details.option.usage', context: 'details.option.context',
}
const defaults = ['usage']
const empty = {servers:[],jobs:[]}
const agentStatusKeys = {failed:'details.agents.failed',cancelled:'details.agents.cancelled',unknown:'details.agents.unknown'}
const agentLabel = item=>{
  const fallback = t('agent.defaultName')
  const name = item.agentHistory ? item.summary || fallback : item.title || item.summary || fallback
  return name.replace(/^\/root\//,'') || name
}
const agentEditor = item=>{
  const provider = item.agentInstanceId || ''
  const driver = provider.split('.')[0]
  const image = driver && document.getElementById('sidebar-'+driver)?.content?.querySelector('img')
  return image?.src ? { icon: image.src } : null
}
const ports = window.webkit?.messageHandlers
const native = body=>ports.workDetails.postMessage(body)
const asset = editor=><img src={editor.icon} alt="" width="16" height="16"/>
const cut = value=><span className="truncate">{value}</span>

function Menu({menu,dismiss,children}) {
  const node = useRef()
  useLayoutEffect(()=>{
    const box = node.current
    const rect = menu.anchor.getBoundingClientRect()
    const x = menu.x ?? rect.right-box.offsetWidth
    const y = menu.y ?? (rect.bottom+box.offsetHeight+8 < innerHeight ? rect.bottom+4 : rect.top-box.offsetHeight-4)
    box.style.left = Math.max(6,Math.min(innerWidth-box.offsetWidth-6,x))+'px'
    box.style.top = Math.max(6,Math.min(innerHeight-box.offsetHeight-6,y))+'px'
  })
  return createPortal(<div className="dt-menu" ref={node} role="menu" onKeyDown={e=>{
    if (e.key==='ArrowDown' || e.key==='ArrowUp') {
      e.preventDefault()
      const buttons = [...node.current.querySelectorAll('button:enabled')]
      const index = buttons.indexOf(document.activeElement)
      buttons[(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus()
    }
  }} onClick={e=>{if (e.target.closest('button') && menu.type!=='custom') dismiss()}}>{children}</div>,document.body)
}

function Row({icon:Icon,label,editor,onClick,title,disabled,extra,children,hint}) {
  return <div className="dt-row">
    <button title={title} disabled={disabled} onClick={onClick}>
      {editor ? asset(editor) : <Icon/>}
      {hint ? <span className="dt-server">{cut(label)}{cut(hint)}</span> : cut(label)}
      {children}
    </button>{extra}
  </div>
}

function Servers({items,open,execute}) {
  useLocale()
  const [count,extend] = useState(4)
  return <section>
    <h4>{t('details.servers')}</h4>
    {items.slice(0,count).map(s=><div className="dt-listener" key={s.port} onAuxClick={e=>{ if (e.button===1) open(s.url,e) }}>
      <Row icon={Globe} label={s.host+':'+s.port} hint={s.source+' · '+s.name}
        title={t('details.openExternalHint', { url: s.url, key: shortcutLabel(t('details.cmdClick')) })}
        onClick={e=>open(s.url,e)} extra={<button className="dt-stop" title={t('details.stopServer')} onClick={()=>
          execute({action:'stopServer',pid:s.pid,port:s.port})}><Square/></button>}/>
    </div>)}
    {items.length>4 && <button className="dt-more" onClick={()=>extend(count<items.length ? count+4 : 4)}>
      {count<items.length ? t('details.showMore') : t('details.collapse')}</button>}
  </section>
}

function Agents({items,open}) {
  useLocale()
  const {running,finished} = groupAgents(items)
  const [expanded,setExpanded] = useState({running:true,finished:false})
  const toggle = key=>setExpanded(prev=>({...prev,[key]:!prev[key]}))
  const groups = [
    running.length>0 && {key:'running',title:t('details.agents.running'),items:running},
    finished.length>0 && {key:'finished',title:t('details.agents.finished'),items:finished},
  ].filter(Boolean)
  return <section className="dt-agents">
    <h4>{t('details.option.agents')}</h4>
    {groups.map(group=>{
      const isOpen = expanded[group.key]
      return <div className="dt-agent-group" key={group.key} data-group={group.key}>
        <button type="button" className="dt-agent-toggle" aria-expanded={isOpen} onClick={()=>toggle(group.key)}>
          {isOpen ? <ChevronDown/> : <ChevronRight/>}
          {cut(group.title)}
          <small>{group.items.length}</small>
        </button>
        {isOpen && <div className="dt-agent-list">
          {group.items.map(m=>{
            const label = agentLabel(m)
            const editor = agentEditor(m)
            const model = m.agentModel || ''
            const title = [label,m.agentInstanceId,model].filter(Boolean).join(' · ')
            return <Row icon={Bot} editor={editor} key={m.id} label={label} title={title}
              onClick={e=>open(e.currentTarget,m)}>
              {model && <small>{model}</small>}
              {m.status==='running'
                ? <span className="dt-agent-dot" aria-hidden="true"/>
                : agentStatusKeys[m.status] && <small>{t(agentStatusKeys[m.status])}</small>}
            </Row>
          })}
        </div>}
      </div>
    })}
  </section>
}

function Repositories({items,canPin,go,request,execute,busy,open,fail}) {
  useLocale()
  const [expanded,select] = useState('')
  const [more,show] = useState(false)
  const [current,update] = useState(null)
  const visible = items.filter(r=>r.dirty || r.pinned || r.name===expanded || more)
  useEffect(()=>{
    if (!expanded) return
    let live = true
    request({action:'info',repository:expanded}).then(data=>{if(live) update(data)},e=>{if(live) fail(e.message)})
    return ()=>{live=false}
  },[expanded,items])
  const git = current?.git
  return <section className="dt-repositories">
    <h4>{t('details.repositories')}</h4>
    {visible.map(item=><React.Fragment key={item.name}>
      <Row icon={item.name===expanded?ChevronDown:ChevronRight} label={item.name} title={item.branch}
        onClick={()=>{update(null);select(item.name===expanded?'':item.name)}}
        extra={canPin && <button title={item.pinned?t('details.unpinRepo'):t('details.pinRepo')}
          onClick={()=>execute({action:'pin',repository:item.name,pinned:!item.pinned})}>{item.pinned?<PinOff/>:<Pin/>}</button>}>
        <small>{item.dirty>0?t('details.dirtyCount',{count:item.dirty}):item.branch}</small>
      </Row>
      {item.name===expanded && git && <div className="dt-repo-actions">
        <Row icon={FileDiff} label={git.branch || 'HEAD'} title={t('details.compareWith',{base:git.compare})}
          onClick={()=>go({type:'changes',git,repository:item.name,cwd:current.cwd})}><Counts item={git}/></Row>
        {gitOptions(git).map(op=><Row key={op} icon={actions[op][1]} label={actions[op][0]} disabled={busy}
          onClick={()=>go({type:'git',op,git,repository:item.name,cwd:current.cwd})}/>)}
        {git.pr && <Row icon={GitPullRequest} label={git.pr.title} onClick={e=>open(git.pr.url,e)}/>}
      </div>}
    </React.Fragment>)}
    {(items.length>visible.length || more) && <button className="dt-more" onClick={()=>show(!more)}>{more?t('details.collapse'):t('details.otherRepositories')}</button>}
  </section>
}

function ThreadDetails({view,workspace,branches,timeline,prefs,button,terminalOnly}) {
  useLocale()
  const {thread,project,state} = view
  const [settings,changeSettings] = useState(prefs.settings)
  const [layout,resize] = useState({inline:false})
  const [popup,show] = useState(false)
  const [menu,pop] = useState(null)
  const [modal,dialog] = useState(null)
  const [info,setInfo] = useState(null)
  const [runtime,update] = useState(empty)
  const [error,fail] = useState('')
  const [busy,lock] = useState(false)
  const [memoryBusy,setMemoryBusy] = useState(false)
  const [memoryError,setMemoryError] = useState('')
  const [revision,refresh] = useState(0)
  const root = useRef()
  const live = useRef(true)
  const closed = settings[thread.id]
  const visible = layout.inline ? !closed : popup
  const hidden = settings.hidden || defaults
  const available = terminalOnly ? {terminal:t(optionKeys.terminal)} : Object.fromEntries(Object.entries(optionKeys).map(([k,key])=>[k,t(key)]))
  const has = key=>Object.hasOwn(available,key) && !hidden.includes(key)
  const {editors} = prefs
  const preferred = editors.find(e=>e.id===settings.preferred) || editors[0]
  const terminal = editors.find(e=>e.terminal || e.id==='com.apple.Terminal')
  const showEditor = has('openIn') && preferred
  const showTerminal = has('terminal') && terminal && !(showEditor && preferred===terminal)
  const git = info?.git
  const scripts = info?.scripts || []
  const mainScript = scripts[0]
  const jobs = runtime.jobs
  const agents = (thread.messages || []).filter(m=>m.role==='agent')
  const cwd = terminalOnly ? project.path : thread.worktreePath || project.path
  const base = thread.envMode==='worktree' && !thread.worktreePath
  const changes = git?.repo && has('changes')
  const memoryEnabled = !!state.memoryStatus?.enabled
  const active = !terminalOnly && (visible || !!modal)
  useEffect(()=>{
    const resume = ()=>{ if (!document.hidden && active) refresh(x=>x+1) }
    document.addEventListener('visibilitychange',resume)
    return ()=>document.removeEventListener('visibilitychange',resume)
  },[active])
  const request = input=>{
    const current = workspace.view().thread
    if (!live.current || current?.id!==thread.id || current?.workspaceId!==thread.workspaceId) return Promise.reject(new Error(t('details.threadSwitched')))
    return workspace.details(input)
  }
  async function toggleMemory(enabled) {
    if (memoryBusy) return
    setMemoryBusy(true)
    setMemoryError('')
    try { await workspace.setThreadMemoryMode(thread.id, enabled ? 'enabled' : 'disabled') }
    catch (cause) { setMemoryError(cause.message || t('details.memoryModeFailed')) }
    finally { setMemoryBusy(false) }
  }
  function save(key,value) {
    prefs.settings = {...prefs.settings,[key]:value}
    changeSettings(prefs.settings)
    native({action:'save',key,value}).catch(e=>fail(e.message))
  }
  function dismiss() { dialog(null); fail('') }
  function go(next) { pop(null); fail(''); dialog(next) }
  function toggle() {
    pop(null)
    branches.close()
    if (layout.inline) save(thread.id,!closed)
    else show(!popup)
  }
  function menuFor(type) {
    return event=>{
      event.preventDefault()
      event.stopPropagation()
      const anchor = event.currentTarget
      pop(menu?.type===type ? null : {type,anchor,...(['custom','directory'].includes(type) && {x:event.clientX,y:event.clientY})})
    }
  }
  function open(url,e) {
    if (e?.metaKey || e?.ctrlKey || e?.button===1 || !ports.workBrowser) native({action:'external',url}).catch(e=>fail(e.message))
    else { show(false); window.openWorkPreview?.(url) }
  }
  function openDirectory(id) {
    native({action:'openEditor',id,cwd}).catch(e=>fail(e.message))
  }
  function editor(app) {
    if (!app) return
    if (app!==preferred) save('preferred',app.id)
    openDirectory(app.id)
  }
  async function execute(input,keep=false) {
    if (busy) return
    pop(null); lock(true); fail('')
    try {
      const result = await request(modal?.repository ? {...input,repository:modal.repository} : input)
      if (!live.current) return
      if (input.action==='imports') go({type:'script',imports:result.scripts,script:result.scripts[0]})
      else if (input.action==='run') {
        if (result.preview) open(result.preview)
        else go({type:'terminal',id:result.id,name:scripts.find(s=>s.id===input.id)?.name})
      } else if (!keep) dismiss()
      if (input.action==='git' && !modal?.repository) workspace.loadRefs(true)
    } catch (e) { fail(e.message) }
    finally { lock(false);refresh(x=>x+1) }
  }

  useLayoutEffect(()=>{
    const conversation = get('conversation')
    const measure = ()=>resize(cardLayout(conversation.clientWidth,conversation.clientHeight,limits))
    const observer = new ResizeObserver(measure)
    observer.observe(conversation)
    measure()
    return ()=>{ observer.disconnect(); live.current=false; conversation.style.removeProperty('--details-inset') }
  },[])
  useLayoutEffect(()=>{ show(false);pop(null) },[layout.inline])
  useLayoutEffect(()=>{
    button.setAttribute('aria-expanded',String(visible))
    get('conversation').style.setProperty('--details-inset',(layout.inline && visible ? layout.inset : 0)+'px')
    if (!root.current) return
    const card = root.current
    card.dataset.density='full'
    if (layout.inline && card.scrollHeight>card.clientHeight+1) {
      card.dataset.density='compact'
      if (card.scrollHeight>card.clientHeight+1) card.dataset.density='essential'
    }
  })
  useEffect(()=>{
    if (terminalOnly) return
    let current = true, timer
    if (!active) {
      request({action:'shortcuts'}).then(data=>{ if (current) setInfo(previous=>({...previous,...data})) },()=>{})
      return ()=>{current=false}
    }
    async function read() {
      if (!timer || !document.hidden) {
        try {
          const next = await request({action:'info'})
          if (current) setInfo(next)
        } catch (e) { if (current) fail(e.message) }
      }
      if (current && active) timer=setTimeout(read,limits.statusIntervalMs)
    }
    read()
    return ()=>{ current=false;clearTimeout(timer) }
  },[revision,view.state.panelRevision,active,thread.status,view.git?.currentBranch,terminalOnly])
  useEffect(()=>{
    if (!active) return
    let current = true, timer, lastScan = 0
    async function tick() {
      if (!timer || !document.hidden) {
        try {
          const logOnly = Date.now()-lastScan < limits.statusIntervalMs
          const next = await request({action:'runtime',id:modal?.id || '',logOnly})
          if (!logOnly) lastScan = Date.now()
          if (current) update(prior=>({...prior,...next}))
        } catch (e) { if (current) fail(e.message) }
      }
      if (current) timer=setTimeout(tick,modal?.type==='terminal'?limits.terminalIntervalMs:limits.statusIntervalMs)
    }
    tick()
    return ()=>{current=false;clearTimeout(timer)}
  },[revision,view.state.panelRevision,active,modal?.id,thread.status])
  useEffect(()=>{
    const outside = e=>{
      if (e.target.closest('.dt-menu,.dt-dialog,#workspaceMenu,#branchMenu')) return
      if (!menu?.anchor.contains(e.target)) pop(null)
      if (!button.contains(e.target) && !root.current?.contains(e.target)) show(false)
    }
    const key = e=>{
      if (document.querySelector('dialog:modal') || e.isComposing || e.repeat || e.defaultPrevented) return
      const chord = keyChord(e)
      if (chord==='cmd+shift+b') toggle()
      else if (chord==='cmd+o' && !terminalOnly) editor(preferred)
      else if (e.key==='Escape' && (menu || popup) && get('branchMenu').hidden && get('workspaceMenu').hidden) {
        if (menu) { menu.anchor.focus();pop(null) }
        else show(false)
      } else {
        const script = scripts.find(s=>s.shortcut===chord)
        if (!script) return
        execute({action:'run',id:script.id})
      }
      e.preventDefault()
      e.stopPropagation()
    }
    const custom = menuFor('custom')
    button.addEventListener('click',toggle)
    button.addEventListener('contextmenu',custom)
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('keydown',key,true)
    return ()=>{
      button.removeEventListener('click',toggle)
      button.removeEventListener('contextmenu',custom)
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('keydown',key,true)
    }
  })

  const extra = (type,label)=><button title={label} aria-label={label} aria-expanded={menu?.type===type}
    onClick={menuFor(type)}><ChevronDown/></button>
  const gitAction = op=>go({type:'git',op,git})
  const choices = git ? gitOptions(git) : []
  const quick = actions[git?.quick]
  const usage = info?.usage
  const meter = contextMeter(thread.contextUsage)
  const run = s=>execute({action:'run',id:s.id})
  const canBranch = git?.repo && !get('branchPicker').disabled && !get('branchToolbar').hidden
  const nested = info?.repositories?.length>0 && has('gitActions')
  const showGit = git && (git.repo || !nested) && ((git.repo && has('branch')) || changes || has('gitActions'))
  const pending = (text)=> <small>{text}</small>
  return <>
    {visible && <aside aria-label={t('details.panel')} ref={root} onContextMenu={menuFor('custom')}
      className={'dt-card '+(layout.inline?'inline':'popover')}>
      {(has('environment') || showEditor || showTerminal || has('scripts')) && <section>
        {has('environment') && <div className="dt-environment" onContextMenu={menuFor('directory')}>
          <Row icon={Laptop} label={state.deviceName || t('details.localDevice')} title={cwd}
            disabled={get('workspacePicker').disabled || get('branchToolbar').hidden}
            onClick={e=>branches.openWorkspace(e.currentTarget)}
            extra={<button title={(prefs.folderLabel || fileManagerLabel())+' '+cwd} onClick={()=>openDirectory(prefs.folderId || 'com.apple.finder')}>
              {thread.worktreePath && !project.scratch?<FolderGit2/>:<Folder/>}</button>}/>
        </div>}
        {showEditor && <div className="dt-open"><Row editor={preferred}
          label={preferred===terminal?t('details.openInTerminal'):t('details.openInEditor',{editor:preferred.label})}
          title={preferred===terminal?cwd:t('details.openWorkdir',{key:shortcutLabel('⌘O')})}
          onClick={()=>editor(preferred)} extra={extra('editors',t('details.chooseEditor'))}/></div>}
        {showTerminal && <Row icon={Terminal} label={t('details.openInTerminal')} title={cwd}
          hint={terminalOnly?t('details.projectRoot'):null} onClick={()=>openDirectory(terminal.id)}/>}
        {has('scripts') && (mainScript ?
          <Row icon={scriptIcons[mainScript.icon]} label={mainScript.name} title={mainScript.command} disabled={busy}
            onClick={()=>run(mainScript)} extra={extra('scripts',t('details.manageScripts'))}/> :
          <Row icon={Plus} label={t('details.addScript')} onClick={()=>go({type:'script'})}
            extra={<button className="dt-import" title={t('details.importT3')} onClick={()=>execute({action:'imports'})}><FileDown/></button>}/>)}
      </section>}
      {showGit && <section>
        {git.repo && has('branch') && <Row icon={GitBranch} label={base ? get('branchLabel').textContent : git.branch || 'HEAD'}
          title={canBranch?t('details.switchBranchTitle',{key:shortcutLabel('⌘⇧G')}):t('details.currentBranch')} disabled={!canBranch}
          onClick={e=>branches.openBranch(e.currentTarget)}>{(git.ahead>0 || git.behind>0) &&
            pending([git.ahead?'↑'+git.ahead:'',git.behind?'↓'+git.behind:''].join(' '))}<ChevronDown/></Row>}
        {has('gitActions') && <Row label={quick[0]} icon={quick[1]} disabled={busy || base || !choices.includes(git.quick)}
          onClick={()=>gitAction(git.quick)} extra={!base && extra('git',t('details.moreGit'))}/>}
        {changes && <Row icon={FileDiff} label={<>{t('details.changes')} <small>{git.compare==='HEAD'?t('details.workingTree'):t('details.compareWith',{base:git.compare})}</small></>}
          title={t('details.changesTooltip',{count:git.count,base:git.compare})+(git.partial?t('details.changesPartial'):'')}
          onClick={()=>go({type:'changes',git})}><Counts item={git}/></Row>}
        {git.pr && has('branch') && <Row icon={GitPullRequest} label={'#'+git.pr.number+' '+git.pr.title}
          onClick={e=>open(git.pr.url,e)}><ExternalLink/></Row>}
      </section>}
      {nested && <Repositories items={info.repositories} canPin={view.persisted}
        {...{go,request,execute,busy,open,fail}}/>}
      {has('scripts') && jobs.some(j=>!j.finished) && <section>
        {jobs.filter(j=>!j.finished).map(job=><Row key={job.id} icon={Terminal} label={job.name}
          onClick={()=>go({type:'terminal',...job})} extra={<button title={t('details.stopScript')}
            onClick={()=>execute({action:'stopJob',id:job.id})}><Square/></button>}/>)}
      </section>}
      {has('servers') && runtime.servers.length>0 && <Servers items={runtime.servers} open={open} execute={execute}/>}
      {has('agents') && agents.length>0 && <Agents items={agents}
        open={(trigger,m)=>{timeline.openAgent(trigger,m);show(false)}}/>}
      {memoryEnabled && <section className="dt-memory-section">
        <h4>{t('details.memory')}</h4>
        <label className="dt-memory-toggle">
          <span><strong>{t('details.memoryMode')}</strong><small>{t('details.memoryModeHelp')}</small></span>
          <input type="checkbox" role="switch" checked={thread.memoryMode !== 'disabled'} disabled={memoryBusy}
            onChange={event=>toggleMemory(event.target.checked)}/>
        </label>
        {memoryError && <p role="alert" className="dt-error">{memoryError}</p>}
      </section>}
      {(usage || meter) && <section className="dt-stats">
        {has('context') && meter && <div className="dt-context" title={meter.title} data-tone={meter.tone}>
          <ChartPie size={16}/>{t('details.context')}
          {meter.percent != null ? <><span><i style={{width:meter.percent+'%'}}/></span>{meter.percent}%</> : meter.label}
        </div>}
        {has('usage') && usage?.total!=null && <Row icon={Gauge} label={t('details.usage')} disabled>{pending(usage.total.toLocaleString()+' tokens')}</Row>}
        {has('usage') && usage?.primary!=null && <Row icon={Gauge} label={t('details.quotaUsed')} disabled>{pending([usage.primary,usage.secondary].filter(n=>n!=null).map(n=>n+'%').join(' · '))}</Row>}
      </section>}
      {!terminalOnly && !info?.cwd && !error && <p className="dt-muted">{t('details.loadingProject')}</p>}
      {info?.gitError && <button className="dt-error" title={t('details.reloadGit')} onClick={()=>refresh(x=>x+1)}><RefreshCw/>{info.gitError}</button>}
      {error && !modal && <button className="dt-error" onClick={()=>{fail('');refresh(x=>x+1)}}><RefreshCw/>{error}</button>}
      {Object.keys(available).every(k=>!has(k)) && <button className="dt-more" onClick={menuFor('custom')}>{t('details.customize')}</button>}
    </aside>}
    {menu && <Menu menu={menu} dismiss={()=>pop(null)}>
      {menu.type==='directory' && <button onClick={()=>navigator.clipboard.writeText(cwd).catch(e=>fail(e.message))}>
        <Copy/>{t('details.copyPath')}</button>}
      {menu.type==='custom' && <>
        {Object.entries(available).map(([k,label])=><button role="menuitemcheckbox" aria-checked={has(k)} key={k}
          onClick={()=>save('hidden',has(k)?[...hidden,k]:hidden.filter(x=>x!==k))}>
          {has(k)?<Check/>:<span className="dt-gap"/>}{label}</button>)}
        <hr/><button onClick={()=>{save('hidden',defaults);pop(null)}}>{t('details.restoreDefaults')}</button>
      </>}
      {menu.type==='editors' && editors.map(app=><button key={app.id} onClick={()=>editor(app)}>
        {asset(app)}{cut(app.label)}{app.id===preferred?.id && <Check/>}</button>)}
      {menu.type==='git' && <>
        {choices.map(op=>{
          const [label,Icon] = actions[op]
          return <button key={op} disabled={busy} onClick={()=>gitAction(op)}><Icon/>{label}</button>
        })}
        <hr/><button onClick={()=>{workspace.loadRefs(true);refresh(x=>x+1)}}><RefreshCw/>{t('details.refreshGit')}</button>
      </>}
      {menu.type==='scripts' && <>
        {scripts.map(s=><div className="dt-line" key={s.id}>
          <button title={s.command} onClick={()=>run(s)}><Play/>{cut(s.name)}<small>{s.shortcut}</small></button>
          <button title={t('details.editScript')} onClick={()=>go({type:'script',script:s})}><Pencil/></button>
          <button title={t('details.deleteScript')} onClick={()=>go({type:'delete',script:s})}><Trash2/></button>
        </div>)}
        <hr/><button onClick={()=>go({type:'script'})}><Plus/>{t('details.addScript')}</button>
        <button onClick={()=>execute({action:'imports'})}><FileDown/>{t('details.importT3')}</button>
        {jobs.length>0 && <hr/>}
        {jobs.slice().reverse().map(j=><button key={j.id} onClick={()=>go({type:'terminal',...j})}><Terminal/>{cut(j.name)}
          <small>{j.finished?t('details.exitCode',{code:j.code}):t('details.running')}</small></button>)}
      </>}
    </Menu>}
    {modal && <DetailsDialog {...{modal,execute,busy,dismiss,error,runtime}}
      info={modal.cwd?{...info,cwd:modal.cwd}:info}
      request={input=>request(modal.repository ? {...input,repository:modal.repository} : input)}/>}
  </>
}

export function createThreadDetails(workspace,branches,timeline) {
  const button = get('toggleDetails')
  if (!ports?.workDetails) return {sync(){}}
  const root = createRoot(get('threadDetails'))
  let prefs,loading,latest,signature
  function sync(view) {
    latest=view
    button.hidden = !(view.ready && view.state.details && view.thread && view.project && !view.project.unavailable &&
      workspacePath(view.project, view.thread) && !get('conversation').hidden)
    if (button.hidden) { signature=null;return root.render(null) }
    if (!prefs) {
      loading ||= native({action:'settings'}).then(value=>{prefs=value;sync(latest)},()=>{loading=null;button.hidden=true})
      return
    }
    // Streaming message bodies do not affect the panel. Avoid measuring
    // its layout and replacing event listeners for every token.
    const t = view.thread
    // A removed checkout can retain its old path. Only Terminal falls back
    // to the project root. Never redirect Git actions or scripts there.
    const terminalOnly = !!(t.worktreeUnavailable || t.worktreeCleaned)
    const next = JSON.stringify([currentLocale(),view.project.id,view.project.path,t.id,t.workspaceId,terminalOnly,t.contextUsage,t.envMode,t.worktreePath,t.status,t.turnId,t.isDraft,t.memoryMode,
      view.persisted,view.state.panelRevision,view.state.deviceName,view.state.memoryStatus?.enabled,view.git?.currentBranch,get('branchLabel').textContent,
      get('branchToolbar').hidden,get('branchPicker').disabled,get('workspacePicker').disabled,
      t.messages?.filter(m=>m.role==='agent').map(m=>[m.id,m.title,m.summary,m.status,m.agentRevision])])
    if (signature===next) return
    signature=next
    root.render(<ThreadDetails key={view.project.id+t.id+t.workspaceId+terminalOnly}
      {...{view,workspace,branches,timeline,prefs,button,terminalOnly}}/>)
  }
  return {sync}
}
