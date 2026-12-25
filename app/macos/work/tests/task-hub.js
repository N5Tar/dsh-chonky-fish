(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const query = selector => document.querySelector(selector)
  const channel = new MessageChannel()
  const tick = () => new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(null) })
  const settle = async () => { for (let i = 0; i < 8; i++) await tick() }
  const next = action => {
    const command = window.calls.shift()
    check(command?.type === 'tasks' && command.input.action === action, 'Expected task action ' + action + ', got ' + JSON.stringify(command))
    return command
  }
  const click = async selector => {
    const control = query(selector)
    check(control && !control.disabled, 'Missing control ' + selector)
    control.click(); await settle()
  }
  const clickText = async (selector, text) => {
    const control = [...document.querySelectorAll(selector)].find(item => item.textContent.includes(text))
    check(control, 'Missing button with text ' + text)
    control.click(); await settle()
  }
  const state = { revision:0,tasksEnabled:false,projects:[{id:'p',name:'Docs',path:'/tmp/docs'}],threads:[],providers:{codex:{available:true}},supportsSettlement:true }
  const projectRow = { projectId:'p',name:'Docs',path:'/tmp/docs',adapter:'',remoteHost:'github.com',remoteRef:'',assignee:'',authenticatedUser:'',autoDispatch:false,initialized:false,config:null }
  let taskRows = []
  const listed = () => ({projects:[structuredClone(projectRow)],tasks:structuredClone(taskRows)})
  async function ack(request,data) {
    state.revision++
    window.receiveWork({requestId:request.requestId,ok:true,state:structuredClone(state),data})
    await settle()
  }
  async function push() { state.revision++; window.receiveWork({type:'update',state:structuredClone(state)}); await settle() }
  async function maybeList() {
    await settle()
    while (window.calls[0]?.type === 'tasks' && window.calls[0]?.input.action === 'list') await ack(window.calls.shift(),listed())
  }

  const startup = window.calls.shift()
  check(startup, 'missing initial workspace request')
  await ack(startup,{})
  check(query('#tasksNav').hidden && query('#taskSidebar').hidden && query('#tasksPage').hidden,'task entry must stay gated before grant')

  state.tasksEnabled = true
  await push()
  await maybeList()
  await maybeList()
  check(!query('#tasksNav').hidden,'grant did not reveal task navigation')
  await click('#tasksNav')
  await maybeList()
  check(!query('#taskSidebar').hidden && !query('#tasksPage').hidden && query('#projects').hidden,'task view did not replace the sessions sidebar')
  check(query('.task-project-row strong')?.textContent === 'Docs' && query('.task-empty-small'),'empty projects should remain configurable')

  const gear = query('.task-project-row .task-row-action:last-child')
  check(gear,'empty project has no task connection control')
  gear.click(); await settle()
  const detect = next('detect')
  check(detect.input.projectId === 'p','project detection targeted the wrong project')
  await ack(detect,{detections:[{adapter:'github',remoteHost:'github.com',remoteRef:'acme/docs'}]})
  check(query('.task-content') && query('.task-connection-card'),'config canvas did not open')
  const platform = query('.task-content select')
  check(platform && platform.options.length === 2 && platform.options[1].value === 'github',
    'platform picker must offer only the detected real platform')
  const repoInput = query('.task-repository-url')
  check(!repoInput && query('.task-repository-summary')?.textContent.includes('https://github.com/acme/docs'),
    'detected project origin must appear as the repository connection summary')
  check(queryAll('.task-content input').every(input => input.type === 'checkbox' || input.closest('details')),
    'raw host, login and branch fields must stay inside advanced settings')
  const formBody = query('.task-form-body'), connectButton = [...queryAll('.task-content button')].find(item => item.textContent.trim() === '连接')
  check(formBody && connectButton && connectButton.closest('.task-form-body') === formBody,
    'the one connection action must live in the form scroll container')
  check(document.documentElement.scrollWidth === innerWidth && formBody.scrollWidth === formBody.clientWidth,
    'connection form must not overflow horizontally')
  connectButton.scrollIntoView({block:'end'}); await settle()
  const buttonBox = connectButton.getBoundingClientRect(), bodyBox = formBody.getBoundingClientRect()
  check(buttonBox.bottom <= bodyBox.bottom + 1 && buttonBox.top >= bodyBox.top - 1,
    'connection action must remain reachable within the page scroll container')
  connectButton.click(); await settle()
  const configure = next('configure')
  check(configure.input.config.adapter === 'github' && configure.input.config.repositoryUrl === 'https://github.com/acme/docs',
    'single connection action must submit the detected repository URL')
  check(!('remoteHost' in configure.input.config) && !('remoteRef' in configure.input.config) && !('assignee' in configure.input.config) && !('defaultBranch' in configure.input.config),
    'basic connection must not require expert fields')
  const savedConfig = {adapter:'github',remoteHost:'github.com',remoteRef:'acme/docs',assignee:'owner',authenticatedUser:'owner',defaultBranch:'main',autoDispatch:false,initialized:false}
  await ack(configure,{config:savedConfig})
  await maybeList()
  check(query('.task-content')?.textContent.includes('owner') && query('.task-content')?.textContent.includes('main'),
    'verified account and remote default branch must be shown after connecting')
  projectRow.config = {...savedConfig,projectId:'p'}
  await clickText('.task-content button','更换仓库')
  const changedUrl = query('.task-repository-url')
  check(changedUrl && !query('.task-content')?.textContent.includes('已连接账号'), 'change repository must reveal the URL and hide the previous connection identity')
  changedUrl.value = 'https://github.enterprise.test/octo/project'
  changedUrl.dispatchEvent(new Event('input',{bubbles:true})); await settle()
  await clickText('.task-content button','连接')
  const failed = next('configure')
  check(failed.input.config.repositoryUrl === 'https://github.enterprise.test/octo/project','enterprise URL was not submitted intact')
  state.revision++
  window.receiveWork({requestId:failed.requestId,ok:false,error:'GitHub authentication required',code:'AUTH_REQUIRED',state:structuredClone(state)})
  await settle()
  check(query('.task-error')?.textContent && query('.task-repository-url')?.value === 'https://github.enterprise.test/octo/project',
    'connection error must be clear while preserving the editable repository URL')
  const advanced = query('.task-connection-advanced'), assignee = advanced?.querySelector('input[autocomplete="username"]')
  check(advanced && assignee,'advanced GitHub assignee field is missing')
  advanced.open = true
  assignee.value = 'person@example.com'; assignee.dispatchEvent(new Event('input',{bubbles:true})); await settle()
  const loginButton = [...queryAll('.task-content button')].find(item => item.textContent.trim() === '登录 GitHub')
  check(loginButton && !loginButton.disabled, 'AUTH_REQUIRED must offer an actionable GitHub login button')
  loginButton.click(); await settle()
  const login = next('login')
  check(login.input.projectId === 'p' && login.input.adapter === 'github' && login.input.repositoryUrl === 'https://github.enterprise.test/octo/project',
    'GitHub login must target this project and the selected GitHub Enterprise host')
  state.revision++
  window.receiveWork({requestId:login.requestId,ok:false,error:'GitHub CLI 未安装，请先安装 gh 后重试。',code:'GH_NOT_INSTALLED',state:structuredClone(state)})
  await settle()
  check(query('.task-error')?.textContent.includes('gh') && query('.task-repository-url')?.value === 'https://github.enterprise.test/octo/project' && assignee.value === 'person@example.com' && advanced.open,
    'unavailable GitHub CLI must explain the problem and preserve connection drafts')
  await clickText('.task-content button','连接')
  const invalidAssignee = next('configure')
  check(invalidAssignee.input.config.assignee === 'person@example.com','advanced assignee value was not submitted')
  state.revision++
  window.receiveWork({requestId:invalidAssignee.requestId,ok:false,error:'GitHub 用户名格式无效，请填写 GitHub login（不能填写邮箱）。',code:'INVALID_ASSIGNEE',state:structuredClone(state)})
  await settle()
  const invalidField = query('.task-connection-advanced .task-assignee-input[aria-invalid="true"]')
  check(query('.task-connection-advanced')?.open && invalidField && document.activeElement === invalidField,
    'invalid assignee must reopen advanced settings and return focus to the username field')
  check(query('.task-error')?.textContent && query('.task-repository-url')?.value === 'https://github.enterprise.test/octo/project',
    'invalid assignee must retain the repository URL and show a correction message')
  await clickText('.task-content button','取消')
  gear.click(); await settle()
  const reopenDetect = next('detect')
  await ack(reopenDetect,{detections:[{adapter:'github',remoteHost:'github.com',remoteRef:'acme/docs'}]})
  check(query('.task-repository-summary')?.textContent.includes('https://github.com/acme/docs'),
    'reopening configuration must show the saved project connection')
  await clickText('.task-content button','取消')
  projectRow.config = savedConfig
  await maybeList()
  const plus = queryAll('.task-project-row .task-row-action')[0]
  check(plus,'configured project has no new task button')
  plus.click(); await settle()
  const inputs = queryAll('.task-content input')
  const title = inputs.find(input => input.type !== 'checkbox')
  const body = query('.task-content textarea')
  check(title && body,'create form did not open')
  title.value = 'Add migration notes'; title.dispatchEvent(new Event('input',{bubbles:true}))
  body.value = 'Document the first-time task sync behavior.'; body.dispatchEvent(new Event('input',{bubbles:true}))
  await settle()
  state.revision++
  await push()
  await maybeList()
  check(query('.task-content input:not([type=checkbox])')?.value === 'Add migration notes' && query('.task-content textarea')?.value.includes('first-time'),
    'unrelated workspace snapshot cleared the task draft')
  await clickText('.task-content button','创建')
  const create = next('create')
  check(create.input.projectId === 'p' && create.input.title === 'Add migration notes' && create.input.body.includes('first-time'),
    'task creation lost the draft or project')
  const task = {id:'task-1',projectId:'p',adapter:'github',number:'42',title:create.input.title,body:create.input.body,status:'inbox',remoteState:'open',threadId:null,branch:'',prUrl:''}
  taskRows = [task]
  await ack(create,{task})
  await maybeList()
  const read = next('read')
  check(read.input.projectId === 'p' && read.input.taskId === 'task-1','created task did not open in its work sheet')
  await ack(read,{task,comments:[],delivery:{available:true,commits:[]}})
  check(query('.task-work-sheet') && query('.task-work-sheet h1')?.textContent === task.title,'task details are missing from the canvas')
  check(query('.task-list-row')?.textContent.includes('Add migration notes'),'created task is missing from the project sidebar')

  await click('#sessionsNav')
  check(query('#taskSidebar').hidden && query('#tasksPage').hidden && !query('#projects').hidden,'sessions switch did not restore the original sidebar')
  await click('#tasksNav')
  await maybeList()
  check(!query('#taskSidebar').hidden && !query('#tasksPage').hidden,'task view did not reopen')
  return true

  function queryAll(selector) { return [...document.querySelectorAll(selector)] }
})()
