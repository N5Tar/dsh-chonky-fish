import { dismissOnBackdrop } from '../../dialog.js'
import { Dropdown } from '../dropdown.jsx'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, FolderOpen, Square, ArrowUp, FileCode, GitBranch, CloudUpload, GitPullRequest, GitCommitHorizontal, CloudDownload, Check } from 'lucide-react'
import { patch } from '../elements.js'
import { fileHref } from '../composer-files.js'

export const actions = {
  commit:['提交',GitCommitHorizontal],commitPush:['提交并推送',CloudUpload],commitPushPR:['提交、推送并创建 PR',GitPullRequest],
  push:['推送',CloudUpload],pushPR:['推送并创建 PR',GitPullRequest],pr:['创建 PR',GitPullRequest],
  pull:['拉取',CloudDownload],init:['初始化 Git 仓库',GitBranch],publish:['发布仓库',CloudUpload],
  clean:['已是最新',Check], conflict:['请先解决冲突',GitBranch],diverged:['分支已分叉',GitBranch],detached:['分离的 HEAD',GitBranch],
}
export function Counts({item}) {
  if (item.binary) return <small>二进制</small>
  return <span className="dt-counts"><b>+{item.added.toLocaleString('en-US')}</b><b>−{item.deleted.toLocaleString('en-US')}</b></span>
}

function Commit({modal:{op,git},info,execute,busy,request:read}) {
  const [writing,write] = useState(false)
  const [generationError,fail] = useState('')
  const latest = useRef(null)
  async function suggest() {
    const current = latest.current
    write(true)
    fail('')
    try {
      const {text} = await read({action:'suggestCommit',version:git.version,files:[...selected]})
      if (latest.current===current) setMessage(text)
    } catch (e) { fail(e.message) }
    finally { write(false) }
  }
  const [selected,set] = useState(()=>new Set(git.entries.map(f=>f.path)))
  const [message,setMessage] = useState('')
  const [name,rename] = useState(info.cwd.split('/').pop())
  const [isPublic,share] = useState(false)
  const [service,choose] = useState('gh')
  const [protocol,connect] = useState('https')
  const [create,toggle] = useState(op==='commitPushPR' && git.primary)
  const [branch,change] = useState('')
  const commit = op.startsWith('commit'), push = /push/i.test(op)
  const needsBranch = op==='commitPushPR' && git.primary
  const request = {action:'git',op,version:git.version,files:[...selected],message,service,protocol,
    branch:create?branch.trim():'',name,public:isPublic}
  latest.current = JSON.stringify([git.version,message,[...selected]])
  const sending = push && git.primary && !create
  return <>
    {git.repo && <p className="dt-caption">{info.cwd} · {git.branch || 'HEAD'}{git.upstream && ' → '+git.upstream}</p>}
    {commit && <>
      <label className="dt-check"><input type="checkbox" checked={selected.size===git.entries.length}
        onChange={e=>set(new Set(e.target.checked ? git.entries.map(f=>f.path) : []))}/>选择全部 · {selected.size} 个文件</label>
      <div className="dt-list">{git.entries.map(f=><label className="dt-check" key={f.path}>
        <input type="checkbox" checked={selected.has(f.path)} onChange={e=>{
          const next = new Set(selected)
          if (e.target.checked) next.add(f.path)
          else next.delete(f.path)
          set(next)
        }}/><code>{f.status}</code><span className="truncate" title={f.path}>{f.path}</span>
      </label>)}</div>
      {git.entries.length<git.dirty && <small>仅列出前 {git.entries.length} 个文件</small>}
      <button disabled={busy || writing || !selected.size} onClick={suggest}>{writing?'正在生成…':'生成提交信息'}</button>
      {generationError && <small role="alert">{generationError}</small>}
      <textarea placeholder="提交信息（可选）"  value={message} maxLength={__DETAILS__.maxCommandChars}
        onChange={e=>setMessage(e.target.value)} rows={3}/>
      <label className="dt-check"><input type="checkbox" checked={create} disabled={needsBranch}
        onChange={e=>toggle(e.target.checked)}/>创建新分支</label>
      {create && <input value={branch} onChange={e=>change(e.target.value)} placeholder="新分支名称"/>}
    </>}
    {op==='publish' && <>
      <div className="dt-line">
        <Dropdown aria-label="服务商" value={service} onChange={e=>choose(e.target.value)}>
          <option value="gh">GitHub</option><option value="glab">GitLab</option>
        </Dropdown>
        <Dropdown aria-label="协议" value={protocol} onChange={e=>connect(e.target.value)}>
          <option value="https">HTTPS</option><option value="ssh">SSH</option>
        </Dropdown>
      </div>
      <label>仓库名<input value={name} onChange={e=>rename(e.target.value)}/></label>
      <label className="dt-check"><input type="checkbox" checked={isPublic} onChange={e=>share(e.target.checked)}/>公开仓库</label>
      <small>通过已登录的 {service} 创建远程仓库并推送当前分支。</small>
    </>}
    {op==='init' && <p>在 {info.cwd} 初始化 Git 仓库</p>}
    {op==='pull' && <p>仅允许快进，从 {git.upstream} 拉取 {git.behind} 个提交。</p>}
    {sending && <p className="dt-warn">将直接推送到 {git.remote}/{git.branch}，请确认目标分支。</p>}
    {op.endsWith('PR') || op==='pr' ? <p>使用本机 {git.forge} 创建合并请求。</p> : null}
    <footer><button className="dt-primary" disabled={busy || writing || (commit && !selected.size) || (create && !branch.trim())}
      onClick={()=>execute(request)}>{busy?'正在执行…':sending?'确认'+actions[op][0]:actions[op][0]}</button></footer>
  </>
}

function Changes({modal,info,request,dismiss}) {
  const [git,update] = useState(modal.git)
  const [file,select] = useState(git.files[0])
  const [error,fail] = useState('')
  const [loading,wait] = useState(false)
  const node = useRef()
  async function compare(ref) {
    wait(true)
    try {
      const data = await request({action:'info',ref})
      update(data.git)
      select(data.git.files[0])
      fail('')
    } catch (e) { fail(e.message) }
    finally { wait(false) }
  }
  useEffect(()=>{
    if (!file) return
    let active = true
    node.current.textContent = '正在读取…'
    request({action:'patch',ref:git.compare,version:git.version,base:git.base,path:file.path}).then(result=>{
      if (!active) return
      node.current.replaceChildren(patch(result.text,info.cwd))
      if (result.truncated) node.current.append('仅显示部分改动')
    },e=>{ if (active) node.current.textContent=e.message })
    return ()=>{ active=false }
  },[git,file])
  return <>
    <div className="dt-line">
      <Dropdown aria-label="对比基准" value={git.compare} disabled={loading} onChange={e=>compare(e.target.value)}>
        <option value="HEAD">工作区 · 对比 HEAD</option>
        {git.refs.map(ref=><option key={ref} value={ref}>对比 {ref}</option>)}
      </Dropdown>
      <span className="truncate">{git.count} 个文件{git.partial?'（部分统计）':''}</span><Counts item={git}/>
    </div>
    {error && <div role="alert">{error}</div>}
    <div className="dt-diff">
      <div>{git.files.map(f=><button key={f.path} title={f.path} aria-pressed={file===f} onClick={()=>select(f)}>
        <span className="truncate">{f.path}</span><Counts item={f}/>
      </button>)}</div>
      <div>{file ? <>
        <button className="dt-line" title="在侧栏中打开文件" disabled={!window.webkit?.messageHandlers?.workFiles}
          onClick={()=>{ dismiss(); window.openWorkPreview?.(fileHref(info.cwd+'/'+file.path)) }}>
          <FileCode/><span className="truncate">{file.path}</span><FolderOpen/>
        </button>
        <div ref={node} className="dt-patch" onClick={e=>{ if (e.target.closest('a')) dismiss() }}/>
      </> : <p>没有改动</p>}</div>
    </div>
  </>
}

function Script({modal,execute,busy}) {
  const [script,update] = useState(modal.script || {name:'',command:'',icon:'play',async:true})
  function prop(key,checkbox=false) {
    return {[checkbox?'checked':'value']:checkbox ? !!script[key] : script[key] || '',
      onChange:e=>update({...script,[key]:checkbox ? e.target.checked : e.target.value})}
  }
  const check = (key,label)=><label className="dt-check"><input type="checkbox" {...prop(key,true)}/>{label}</label>
  return <>
    {modal.imports && <label>选择要导入的脚本<Dropdown aria-label="选择要导入的脚本" value={script.name} onChange={e=>update(modal.imports.find(s=>s.name===e.target.value))}>
      {modal.imports.map(s=><option key={s.name}>{s.name}</option>)}</Dropdown></label>}
    <div className="dt-line">
      <Dropdown aria-label="脚本图标" {...prop('icon')}>
        {Object.entries({play:'运行',test:'测试',lint:'检查',configure:'配置',build:'构建',debug:'调试'}).map(([k,v])=><option value={k} key={k}>{v}</option>)}
      </Dropdown>
      <input placeholder="脚本名称" maxLength={__DETAILS__.maxLabelChars} {...prop('name')}/>
    </div>
    <label>命令<textarea rows={3} maxLength={__DETAILS__.maxCommandChars} placeholder="输入要执行的命令" {...prop('command')}/></label>
    <label>快捷键<input placeholder="cmd+shift+r" {...prop('shortcut')}/></label>
    <label>预览地址<input placeholder="http://localhost:3000" {...prop('previewUrl')}/></label>
    {script.previewUrl && check('autoOpenPreview','运行后自动打开预览')}
    {check('runOnWorktreeCreate','创建工作树时运行')}
    {script.runOnWorktreeCreate && check('async','在后台运行，无需等待完成')}
    {check('stopOnSettle','会话收尾时停止')}
    {check('runOnSettle','工作树会话收尾时运行')}
    <small>命令在当前工作目录中使用本机账号运行。保存前请检查命令和自动执行条件。</small>
    <footer><button className="dt-primary" disabled={busy || !script.name.trim() || !script.command.trim()}
      onClick={()=>execute({action:'saveScript',script})}>保存脚本</button></footer>
  </>
}

function Terminal({job,execute,busy}) {
  const output = useRef()
  const [line,set] = useState('')
  useEffect(()=>{ if (output.current) output.current.scrollTop=output.current.scrollHeight },[job?.log])
  if (!job) return <p>正在获取输出…</p>
  return <>
    <pre className="dt-terminal" ref={output}>{job.log}</pre>
    {job.finished ? <small>退出码 {job.code}</small> : <div className="dt-line">
      <input value={line} placeholder="发送到脚本的标准输入" onChange={e=>set(e.target.value)}
        onKeyDown={e=>{ if (e.key==='Enter' && !e.nativeEvent.isComposing) {
          execute({action:'stdin',id:job.id,text:line},true)
          set('')
        } }}/>
      <button disabled={busy} title="发送" onClick={()=>{execute({action:'stdin',id:job.id,text:line},true); set('')}}><ArrowUp/></button>
      <button disabled={busy} onClick={()=>execute({action:'stopJob',id:job.id},true)}><Square/>停止</button>
    </div>}
  </>
}

export function DetailsDialog(props) {
  const {modal,info,dismiss,execute,busy,error,runtime} = props
  const ref = useRef()
  useLayoutEffect(()=>{
    const dialog = ref.current
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  useLayoutEffect(() => dismissOnBackdrop(ref.current, () => {
    if (!busy) dismiss()
  }), [busy, dismiss])
  const {type,op,script,id,name} = modal
  const titles = {git:actions[op]?.[0],changes:'改动',script:script?.id?'编辑项目脚本':'添加项目脚本',
    delete:'删除项目脚本',terminal:name}
  return createPortal(<dialog ref={ref} className={'dt-dialog dt-'+type} aria-label={titles[type]}
    onCancel={e=>{e.preventDefault();if(!busy)dismiss()}}>
    <header><strong className="truncate">{titles[type]}</strong><button disabled={busy} aria-label="关闭" onClick={dismiss}><X/></button></header>
    {type==='git' && <Commit {...props}/>}
    {type==='changes' && <Changes {...props}/>}
    {type==='script' && <Script {...props}/>}
    {type==='delete' && <><p>从项目中删除「{script.name}」？</p><footer><button disabled={busy}
      onClick={()=>execute({action:'deleteScript',id:script.id})}>删除</button></footer></>}
    {type==='terminal' && <Terminal {...props} job={runtime.jobs.find(j=>j.id===id)}/>}
    {error && <div role="alert">{error}</div>}
  </dialog>,document.body)
}
