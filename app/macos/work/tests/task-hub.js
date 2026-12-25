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
  const state = {
    revision: 0,
    taskRevision: 0,
    tasksEnabled: false,
    projects: [{ id: 'p', name: 'Docs', path: '/tmp/docs' }, { id: 'p2', name: 'API', path: '/tmp/api' }],
    threads: [],
    providers: {
      codex: {
        available: true, enabled: true, driver: 'codex', name: 'Codex',
        models: [
          { id: 'gpt-5-codex', name: 'GPT-5 Codex', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
          { id: 'o4-mini', name: 'o4-mini' },
        ],
      },
      agy: {
        available: true, enabled: true, driver: 'agy', name: 'Antigravity',
        models: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }],
      },
      grok: { available: false, enabled: true, driver: 'grok', name: 'Grok', models: [] },
    },
    supportsSettlement: true,
  }
  const projectRow = { projectId:'p',name:'Docs',path:'/tmp/docs',adapter:'',remoteHost:'github.com',remoteRef:'',assignee:'',authenticatedUser:'',autoDispatch:false,initialized:false,config:null }
  const secondProjectRow = { projectId:'p2',name:'API',path:'/tmp/api',adapter:'',remoteHost:'github.com',remoteRef:'',assignee:'',authenticatedUser:'',autoDispatch:false,initialized:false,config:null }
  let taskRows = []
  const listed = () => ({projects:[structuredClone(projectRow),structuredClone(secondProjectRow)],tasks:structuredClone(taskRows)})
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
  const connectingBtn = [...queryAll('.task-content button')].find(item => item.textContent.includes('连接中'))
  check(connectingBtn && connectingBtn.disabled && connectingBtn.querySelector('.task-btn-spinner'),
    'connecting must disable submit button and show a spinner label')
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
  const creatingBtn = [...queryAll('.task-content button')].find(item => item.textContent.includes('创建中'))
  check(creatingBtn && creatingBtn.disabled && creatingBtn.querySelector('.task-btn-spinner'),
    'creating must disable submit button and show a spinner label')
  check(query('.task-content input:not([type=checkbox])')?.disabled && query('.task-content textarea')?.disabled,
    'creating must disable form inputs while submitting')
  check(create.input.projectId === 'p' && create.input.title === 'Add migration notes' && create.input.body.includes('first-time'),
    'task creation lost the draft or project')
  check(!('provider' in create.input) && !('model' in create.input) && !('effort' in create.input),
    'default task creation must omit single-run execution override fields')
  const task = {id:'task-1',projectId:'p',adapter:'github',number:'42',title:create.input.title,body:create.input.body,status:'inbox',remoteState:'open',threadId:null,branch:'',prUrl:''}
  taskRows = [task]
  await ack(create,{task})
  await maybeList()
  const read = next('read')
  check(read.input.projectId === 'p' && read.input.taskId === 'task-1','created task did not open in its work sheet')
  check(query('.task-detail-loading') && !query('.task-empty-state'),
    'loading newly created task must show skeleton instead of flashing empty state')
  check(document.documentElement.scrollWidth <= innerWidth, 'loading skeleton must not overflow horizontally')
  await ack(read,{task,comments:[],delivery:{available:true,commits:[]}})
  check(query('.task-work-sheet') && query('.task-work-sheet h1')?.textContent === task.title,'task details are missing from the canvas')
  check(query('.task-preparing-banner')?.textContent.includes('正在准备工作区并派发给智能体'),
    'auto-dispatched inbox task must display the preparing workspace banner')
  check(query('.task-list-row')?.textContent.includes('Add migration notes'),'created task is missing from the project sidebar')
  check(document.documentElement.scrollWidth <= innerWidth, 'task sheet with preparing banner must not overflow horizontally')

  // Auto-dispatched preparing task must lock re-dispatch and model selection while exposing cancel.
  const preparingBar = query('[data-task-model-bar="dispatch"]')
  check(preparingBar && query('.task-work-sheet h1').nextElementSibling === preparingBar,
    'inbox task sheet must render the execution model bar right below the title')
  const preparingPicker = preparingBar.querySelector('[data-task-model-picker="dispatch"]')
  check(preparingPicker.querySelector('[data-field="provider"]').disabled,
    'execution model selector must be disabled while auto-dispatch is preparing')
  const preparingDispatchBtn = [...queryAll('.task-sheet-head button')].find(item => item.textContent.includes('派发中'))
  check(preparingDispatchBtn && preparingDispatchBtn.disabled && preparingDispatchBtn.querySelector('.task-btn-spinner'),
    'auto-dispatch preparing state must disable duplicate dispatch and show spinner')
  const preparingCancelBtn = [...queryAll('.task-sheet-head button')].find(item => item.textContent.trim() === '取消')
  check(preparingCancelBtn && !preparingCancelBtn.disabled,
    'auto-dispatch preparing state must expose an enabled cancel button')
  preparingCancelBtn.click(); await settle()
  const cancelPreparing = next('cancel')
  check(cancelPreparing.input.taskId === task.id, 'cancel during preparing targeted wrong task')
  check(!window.calls.some(item => item.type === 'tasks' && item.input.action === 'dispatch'),
    'preparing state must not allow emitting a duplicate dispatch')
  await ack(cancelPreparing, { task: { ...task, status: 'inbox', queued: false } })
  async function drainRefreshes(readTask = () => taskRows[0] || task) {
    for (let i = 0; i < 12; i++) {
      await settle()
      const command = window.calls[0]
      if (command?.type !== 'tasks' || !['list', 'read'].includes(command.input.action)) return
      window.calls.shift()
      if (command.input.action === 'list') await ack(command, listed())
      else {
        const current = readTask(command.input.taskId)
        await ack(command, { task: structuredClone(current), comments: [], delivery: { available: true, commits: [] } })
      }
    }
    check(false, 'task refreshes did not settle')
  }
  await drainRefreshes()
  check(!query('.task-preparing-banner'), 'cancelling preparing task must clear the preparing banner')
  check(![...queryAll('.task-sheet-head button')].some(item => item.textContent.trim() === '取消'),
    'idle inbox task must hide the preparing cancel button')

  // Inbox execution model bar: default omits overrides; explicit selection passes override.
  const dispatchBar = query('[data-task-model-bar="dispatch"]')
  check(dispatchBar && query('.task-work-sheet h1').nextElementSibling === dispatchBar,
    'inbox task sheet must render the execution model bar right below the title')
  const dispatchPicker = dispatchBar.querySelector('[data-task-model-picker="dispatch"]')
  const dProvider = dispatchPicker.querySelector('[data-field="provider"]')
  const dModel = dispatchPicker.querySelector('[data-field="model"]')
  const dEffort = dispatchPicker.querySelector('[data-field="effort"]')
  check(!dProvider.disabled, 'idle inbox task must re-enable execution model selector')
  check(dProvider.options[0].value === '' && dProvider.options[0].textContent === '跟随项目默认',
    'dispatch picker must start with follow project default')
  check([...dProvider.options].every(opt => opt.value !== 'grok'),
    'unavailable provider must not appear in dispatch override picker')
  check(dModel.closest('.task-model-slot').hidden && dEffort.closest('.task-model-slot').hidden,
    'model and effort selects must stay hidden until needed')
  dProvider.value = 'codex'; dProvider.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(!dModel.closest('.task-model-slot').hidden && dEffort.closest('.task-model-slot').hidden,
    'selecting codex must reveal model picker while keeping effort hidden until a model is picked')
  dModel.value = 'o4-mini'; dModel.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(!dEffort.closest('.task-model-slot').hidden && [...dEffort.options].some(opt => opt.value === 'xhigh'),
    'codex model without declared efforts must fall back to default effort levels')
  dEffort.value = 'xhigh'; dEffort.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(document.documentElement.scrollWidth === innerWidth && query('.task-sheet-body').scrollWidth === query('.task-sheet-body').clientWidth,
    'inbox execution model bar must not overflow horizontally')
  await clickText('.task-sheet-head button', '派发给 Agent')
  const dispatchOverride = next('dispatch')
  const dispatchingBtn = [...queryAll('.task-sheet-head button')].find(item => item.textContent.includes('派发中'))
  check(dispatchingBtn && dispatchingBtn.disabled && dispatchingBtn.querySelector('.task-btn-spinner'),
    'dispatching must disable button and show spinner label')
  check(dispatchOverride.input.provider === 'codex' && dispatchOverride.input.model === 'o4-mini' && dispatchOverride.input.effort === 'xhigh',
    'dispatch must forward selected provider, model, and effort override')
  taskRows = [{ ...task, status: 'running' }]
  await ack(dispatchOverride, { task: { ...task, status: 'running' } })
  await drainRefreshes()
  check(!query('[data-task-model-bar="dispatch"]') && !query('.task-preparing-banner'),
    'execution model bar and preparing banner must hide once the task leaves inbox')

  // Return a clean inbox task and dispatch with default settings (no override keys).
  taskRows = [{ ...task, status: 'inbox' }]
  state.taskRevision++
  await push()
  await drainRefreshes()
  check(query('[data-task-model-bar="dispatch"]'), 'execution model bar should appear for inbox task')
  await clickText('.task-sheet-head button', '派发给 Agent')
  const dispatchDefault = next('dispatch')
  check(!('provider' in dispatchDefault.input) && !('model' in dispatchDefault.input) && !('effort' in dispatchDefault.input),
    'default dispatch must omit override fields')
  taskRows = [{ ...task, status: 'running' }]
  await ack(dispatchDefault, { task: { ...task, status: 'running' } })
  await drainRefreshes()

  // Project connection advanced execution model configuration, backfill, unavailable saved provider, clear, and project switch.
  const docsGear = queryAll('.task-project-row .task-row-action')[1]
  docsGear.click(); await settle()
  await ack(next('detect'), { detections: [{ adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs' }] })
  const cfgAdvanced = query('.task-connection-advanced')
  cfgAdvanced.open = true
  const cfgPicker = cfgAdvanced.querySelector('[data-task-model-picker="config"]')
  const cProvider = cfgPicker.querySelector('[data-field="provider"]')
  const cModel = cfgPicker.querySelector('[data-field="model"]')
  const cEffort = cfgPicker.querySelector('[data-field="effort"]')
  check(cProvider.options[0].value === '' && cProvider.options[0].textContent === '跟随最近使用的会话',
    'project config executor must default to follow recent session')
  cProvider.value = 'codex'; cProvider.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  cModel.value = 'gpt-5-codex'; cModel.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(!cEffort.closest('.task-model-slot').hidden && [...cEffort.options].map(o => o.value).join(',') === ',low,medium,high,xhigh',
    'config effort picker must use the selected codex model declared efforts')
  cEffort.value = 'high'; cEffort.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(query('.task-form-body').scrollWidth === query('.task-form-body').clientWidth,
    'advanced execution model grid must not overflow horizontally')
  await clickText('.task-content button', '保存更改')
  const saveCodex = next('configure')
  check(saveCodex.input.config.defaultProvider === 'codex' && saveCodex.input.config.defaultModel === 'gpt-5-codex' && saveCodex.input.config.defaultEffort === 'high',
    'configure must submit defaultProvider, defaultModel, and defaultEffort')
  projectRow.config = { ...savedConfig, projectId: 'p', defaultProvider: 'codex', defaultModel: 'gpt-5-codex', defaultEffort: 'high' }
  await ack(saveCodex, { config: projectRow.config })
  await drainRefreshes()
  await clickText('.task-content button', '取消')

  // Reopen Docs config -> verify backfill, then switch to agy (effort hidden), then save.
  queryAll('.task-project-row .task-row-action')[1].click(); await settle()
  await ack(next('detect'), { detections: [{ adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs' }] })
  const reopened = query('[data-task-model-picker="config"]')
  check(reopened.querySelector('[data-field="provider"]').value === 'codex' &&
    reopened.querySelector('[data-field="model"]').value === 'gpt-5-codex' &&
    reopened.querySelector('[data-field="effort"]').value === 'high',
    'reopening project config must backfill saved execution model settings')
  const rProvider = reopened.querySelector('[data-field="provider"]')
  rProvider.value = 'agy'; rProvider.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  const rModel = reopened.querySelector('[data-field="model"]')
  const rEffort = reopened.querySelector('[data-field="effort"]')
  check(rEffort.closest('.task-model-slot').hidden, 'non-codex executor must hide effort selector')
  rModel.value = 'gemini-2.5-pro'; rModel.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  await clickText('.task-content button', '保存更改')
  const saveAgy = next('configure')
  check(saveAgy.input.config.defaultProvider === 'agy' && saveAgy.input.config.defaultModel === 'gemini-2.5-pro' && saveAgy.input.config.defaultEffort === '',
    'non-codex configure must clear defaultEffort')
  projectRow.config = { ...savedConfig, projectId: 'p', defaultProvider: 'agy', defaultModel: 'gemini-2.5-pro', defaultEffort: '' }
  await ack(saveAgy, { config: projectRow.config })
  await drainRefreshes()

  // Switch to second project p2 -> must reset back to empty defaults; back to Docs with unavailable provider -> keeps option.
  const apiGear = queryAll('.task-project-row .task-row-action')[3]
  apiGear.click(); await settle()
  await ack(next('detect'), { detections: [{ adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/api' }] })
  check(query('[data-task-model-picker="config"] [data-field="provider"]').value === '',
    'switching project must reset execution model config to the target project')
  projectRow.config = { ...savedConfig, projectId: 'p', defaultProvider: 'grok', defaultModel: '', defaultEffort: '' }
  state.taskRevision++
  await push()
  await drainRefreshes()
  await clickText('.task-content button', '取消')
  queryAll('.task-project-row .task-row-action')[1].click(); await settle()
  await ack(next('detect'), { detections: [{ adapter: 'github', remoteHost: 'github.com', remoteRef: 'acme/docs' }] })
  const unavailSelect = query('[data-task-model-picker="config"] [data-field="provider"]')
  check(unavailSelect.value === 'grok' && unavailSelect.selectedOptions[0].textContent.includes('不可用'),
    'saved unavailable provider must remain visible and be marked unavailable')
  unavailSelect.value = ''; unavailSelect.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  await clickText('.task-content button', '保存更改')
  const clearExec = next('configure')
  check(clearExec.input.config.defaultProvider === '' && clearExec.input.config.defaultModel === '' && clearExec.input.config.defaultEffort === '',
    'selecting follow recent session must explicitly send empty defaultProvider, defaultModel, and defaultEffort')
  projectRow.config = { ...savedConfig, projectId: 'p', defaultProvider: 'codex', defaultModel: 'gpt-5-codex', defaultEffort: 'high' }
  await ack(clearExec, { config: projectRow.config })
  await drainRefreshes()

  // New task page: hint shows configured default, hides when dispatch unchecked, forwards overrides properly.
  queryAll('.task-project-row .task-row-action')[0].click(); await settle()
  const newModelBar = query('[data-task-model-bar="new"]')
  const newCheck = query('.task-check input[type="checkbox"]')
  check(newModelBar && !newModelBar.hidden && newModelBar.textContent.includes('Codex'),
    'new task page must show execution model bar and configured project default hint when dispatch is checked')
  newCheck.checked = false; newCheck.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(newModelBar.hidden, 'unchecking dispatch must hide the new task execution model bar')
  newCheck.checked = true; newCheck.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  check(!newModelBar.hidden, 'rechecking dispatch must restore the execution model bar')
  const nTitle = query('.task-content input:not([type=checkbox])')
  const nProvider = newModelBar.querySelector('[data-field="provider"]')
  const nModel = newModelBar.querySelector('[data-field="model"]')
  nTitle.value = 'Override with agy'; nTitle.dispatchEvent(new Event('input', { bubbles: true }))
  nProvider.value = 'agy'; nProvider.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  nModel.value = 'gemini-2.5-pro'; nModel.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  await clickText('.task-content button', '创建')
  const createAgy = next('create')
  check(createAgy.input.dispatch === true && createAgy.input.provider === 'agy' && createAgy.input.model === 'gemini-2.5-pro' && !('effort' in createAgy.input),
    'new task create with non-codex override must forward provider and model without effort')
  const agyTask = { ...task, id: 'task-2', title: 'Override with agy' }
  taskRows = [agyTask]
  await ack(createAgy, { task: agyTask })
  await drainRefreshes(() => agyTask)

  // Create with codex + model + effort override.
  queryAll('.task-project-row .task-row-action')[0].click(); await settle()
  check(query('.task-content input:not([type=checkbox])')?.value === '' && query('.task-content textarea')?.value === '',
    'successful creation must clear title and body drafts')
  check(query('[data-task-model-picker="new"] [data-field="provider"]')?.value === '',
    'successful creation must reset single-run execution model override')
  const cTitle = query('.task-content input:not([type=checkbox])')
  const ncPicker = query('[data-task-model-picker="new"]')
  const ncProvider = ncPicker.querySelector('[data-field="provider"]')
  const ncModel = ncPicker.querySelector('[data-field="model"]')
  const ncEffort = ncPicker.querySelector('[data-field="effort"]')
  cTitle.value = 'Override with codex'; cTitle.dispatchEvent(new Event('input', { bubbles: true }))
  ncProvider.value = 'codex'; ncProvider.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  ncModel.value = 'gpt-5-codex'; ncModel.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  ncEffort.value = 'high'; ncEffort.dispatchEvent(new Event('change', { bubbles: true })); await settle()
  await clickText('.task-content button', '创建')
  const createCodex = next('create')
  check(createCodex.input.provider === 'codex' && createCodex.input.model === 'gpt-5-codex' && createCodex.input.effort === 'high',
    'new task create with codex override must forward provider, model, and effort')
  const codexTask = { ...task, id: 'task-3', title: 'Override with codex' }
  taskRows = [codexTask]
  await ack(createCodex, { task: codexTask })
  await drainRefreshes(() => codexTask)

  await click('#sessionsNav')
  check(query('#taskSidebar').hidden && query('#tasksPage').hidden && !query('#projects').hidden,'sessions switch did not restore the original sidebar')
  check(query('#taskLinkBar').hidden, 'unlinked session must keep #taskLinkBar hidden')

  // Verify Git PR guard (missing branch hides close button) and lastError visibility, plus non-Git close compatibility.
  await click('#tasksNav')
  await maybeList()
  const reviewNoBranch = {
    ...codexTask, id: 'task-review-git', number: '88', title: 'Git review without branch',
    status: 'in_review', branch: '', prUrl: '', threadId: 'linked-thread', lastError: '远端评论回写失败',
  }
  const reviewNonGit = {
    ...codexTask, id: 'task-review-nongit', number: '89', title: 'Non-git review task',
    status: 'in_review', branch: '', prUrl: '', threadId: null, lastError: '',
  }
  const reviewWithBranch = {
    ...codexTask, id: 'task-review-branch', number: '90', title: 'Ready to create PR',
    status: 'in_review', branch: 'issue-90-pr', prUrl: '', threadId: 'linked-thread-pr', lastError: '',
  }
  taskRows = [reviewNoBranch, reviewNonGit, reviewWithBranch]
  state.threads = [
    { id: 'normal-thread', projectId: 'p', provider: 'codex', title: 'Normal chat', status: 'completed', messages: [] },
    { id: 'linked-thread', projectId: 'p', provider: 'codex', title: 'Linked chat', status: 'completed', messages: [] },
    { id: 'linked-thread-pr', projectId: 'p', provider: 'codex', title: 'PR chat', status: 'completed', messages: [] },
  ]
  state.taskRevision++
  await push()
  await drainRefreshes(id => taskRows.find(item => item.id === id) || reviewNoBranch)
  const toastAfterReview = query('#taskToast')
  check(toastAfterReview && !toastAfterReview.hidden && toastAfterReview.textContent.includes('90'),
    'status transition into in_review must show #taskToast')
  const closeToastBtn = toastAfterReview.querySelector('.task-toast-close')
  check(closeToastBtn, '#taskToast must provide a dismiss button')
  closeToastBtn.click(); await settle()
  check(toastAfterReview.hidden, 'dismissing #taskToast must hide it immediately')

  const rowGit = queryAll('.task-list-row').find(item => item.textContent.includes('Git review without branch'))
  check(rowGit, 'missing git review task row')
  rowGit.click(); await settle()
  await ack(next('read'), { task: reviewNoBranch, comments: [], delivery: { isGit: true, available: false, commits: [] } })
  check(query('.task-last-error')?.textContent.includes('远端评论回写失败'), 'task lastError must be visibly rendered')
  check(query('.task-notice.is-warn')?.textContent.includes('Git'), 'git task missing branch must warn user before PR approval')
  check(!queryAll('.task-sheet-head button').some(btn => btn.textContent.includes('验收关闭')),
    'git task missing branch must not render misleading close button')
  check(document.documentElement.scrollWidth <= innerWidth, 'git PR guard sheet must not overflow horizontally')

  const rowNonGit = queryAll('.task-list-row').find(item => item.textContent.includes('Non-git review task'))
  check(rowNonGit, 'missing non-git review task row')
  rowNonGit.click(); await settle()
  await ack(next('read'), { task: reviewNonGit, comments: [], delivery: { isGit: false, available: true, commits: [] } })
  check(queryAll('.task-sheet-head button').some(btn => btn.textContent.includes('验收关闭')),
    'non-git task without branch must preserve the close task button')

  // Verify #taskLinkBar in linked session vs unlinked session and jump-back / review navigation.
  await click('#sessionsNav')
  const linkedRow = [...document.querySelectorAll('.thread-item, #projects button')].find(el => el.textContent.includes('Linked chat'))
  check(linkedRow, 'linked thread not found in sidebar')
  linkedRow.click(); await settle()
  const linkBar = query('#taskLinkBar')
  check(linkBar && !linkBar.hidden && linkBar.textContent.includes('#88') && linkBar.textContent.includes('Git review without branch'),
    '#taskLinkBar must appear for linked sessions with number and title')
  check(document.documentElement.scrollWidth <= innerWidth, '#taskLinkBar must not overflow horizontally')
  const viewTaskBtn = linkBar.querySelector('[data-action="open-task"]')
  check(viewTaskBtn, '#taskLinkBar must include view task button')
  viewTaskBtn.click(); await settle()
  await drainRefreshes(id => taskRows.find(item => item.id === id) || reviewNoBranch)
  check(!query('#tasksPage').hidden && query('.task-work-sheet h1')?.textContent === reviewNoBranch.title,
    'clicking view task in #taskLinkBar must open the linked task work sheet')

  // Switch to PR-ready linked session and click Review -> opens inline PR confirm bar.
  await click('#sessionsNav')
  const prRow = [...document.querySelectorAll('.thread-item, #projects button')].find(el => el.textContent.includes('PR chat'))
  check(prRow, 'PR thread not found in sidebar')
  prRow.click(); await settle()
  const reviewBtn = query('#taskLinkBar [data-action="review-task"]')
  check(reviewBtn, 'in_review linked session must show Review primary action in #taskLinkBar')
  reviewBtn.click(); await settle()
  await drainRefreshes(id => taskRows.find(item => item.id === id) || reviewWithBranch)
  check(query('.task-confirm'), 'clicking Review in #taskLinkBar on a branched in_review task must expand approve confirm bar')
  check(document.documentElement.scrollWidth <= innerWidth, 'PR confirm bar must not overflow horizontally')
  await clickText('.task-confirm button', '确认')
  const approveReq = next('approve')
  const approvingBtn = [...queryAll('.task-confirm button')].find(item => item.textContent.includes('创建 PR 中'))
  check(approvingBtn && approvingBtn.disabled && approvingBtn.querySelector('.task-btn-spinner'),
    'approving PR must disable confirm button and show spinner label')
  taskRows = taskRows.map(item => item.id === reviewWithBranch.id ? { ...item, status: 'done', prUrl: 'https://github.com/acme/docs/pull/90' } : item)
  await ack(approveReq, { task: taskRows.find(item => item.id === reviewWithBranch.id), pr: { number: '90', url: 'https://github.com/acme/docs/pull/90' } })
  await drainRefreshes(id => taskRows.find(item => item.id === id) || reviewWithBranch)
  check(!query('.task-confirm'), 'approve success must collapse the inline PR confirm bar')

  // Switch to normal session -> #taskLinkBar must hide again.
  await click('#sessionsNav')
  const normalRow = [...document.querySelectorAll('.thread-item, #projects button')].find(el => el.textContent.includes('Normal chat'))
  check(normalRow, 'normal thread not found in sidebar')
  normalRow.click(); await settle()
  check(query('#taskLinkBar').hidden, 'switching to a normal session must hide #taskLinkBar')

  await click('#tasksNav')
  await maybeList()
  check(!query('#taskSidebar').hidden && !query('#tasksPage').hidden,'task view did not reopen')
  return true

  function queryAll(selector) { return [...document.querySelectorAll(selector)] }
})()
