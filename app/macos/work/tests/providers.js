(async () => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const channel = new MessageChannel()
  async function flush() {
    for (let i = 0; i < 12; i++) await new Promise(r => { channel.port1.onmessage = r; channel.port2.postMessage(null) })
  }
  const find = selector => document.querySelector(selector)
  const rows = ['codex','agy','dsh','grok','cursor'].map(driver => ({
    driver, id: driver, enabled: true, available: true, authenticated: true, email: 'test@example.org', plan: '账号',
    name: '', color: '', version: '1.2.3', plugin: true, checkedAt: Date.now(), overrides: {},
    environment: [], hidden: [], modelOrder: [], favorites: [], customModels: [], binaryPath: '', homePath: '', launchArgs: '', authMethod: 'oauth-personal',
  }))
  const state = { revision: 0, noticeEnabled: true, noticeLevel: 'off', followUpMode: 'steer', providerSettings: true, textGeneration:{cleanup:false}, deviceName: '我的 Mac',
    projects: [{ id: 'p', name: '项目', path: '/tmp/p' }],
    threads: [{ id: 't', projectId: 'p', provider: 'codex', draft: '', title: '测试', status: 'idle', messages: [] }] }
  function snapshot() {
    state.revision++
    state.providers = Object.fromEntries(rows.map(row => [row.id, {
      enabled: row.enabled, driver: row.driver, overrides: row.overrides, name: row.name, available: true,
      modelsStatus: 'ready', models: [{ id: 'basic', name: '示例模型', favorite: row.favorites.includes('basic') }],
    }]))
    return structuredClone(state)
  }
  async function respond(action, change) {
    await flush()
    const index = window.calls.findIndex(item=>item.input?.action === action)
    const req = index < 0 ? null : window.calls.splice(index,1)[0]
    check(req?.type === 'providerSettings' && req.input.action === action, 'expected ' + action + ': ' + JSON.stringify(req))
    if (change) change(req.input)
    window.receiveWork({ requestId: req.requestId, ok: true, data: structuredClone(rows), ...(change && { state: snapshot() }) })
    await flush()
  }
  window.receiveWork({ requestId: window.calls.shift().requestId, ok: true, state: snapshot() })
  find('#settings').click()
  check(!window.calls.length && !find('[data-setting=providers]').hidden, 'provider settings entry missing or probed eagerly')
  const dropdown = name => {
    const control = find('.cf-dropdown-trigger[aria-label="' + name + '"]')
    check(control?.offsetWidth > 0 && control.parentNode.querySelector('select.cf-select-native[aria-hidden=true]'), 'missing custom dropdown ' + name)
    return control
  }
  const popup = button => document.getElementById(button.getAttribute('aria-controls'))
  const press = (node, key) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  function settingsChange(type) {
    const req = window.calls.shift()
    check(req?.type === type, 'expected ' + type + ': ' + JSON.stringify(req))
    if (req.mode) state.followUpMode = req.mode
    if (req.level) state.noticeLevel = req.level
    window.receiveWork({ requestId: req.requestId, ok: true, state: snapshot() })
  }
  await flush()
  const notice = dropdown('鱼鱼提醒')
  check(!notice.disabled, 'disabled notice')
  notice.click()
  check(popup(notice).closest('dialog:modal') && popup(notice).querySelectorAll('[role=option]').length === 3, 'notice popup behind dialog')
  popup(notice).querySelectorAll('[role=option]')[1].click()
  settingsChange('setNotice')
  check(state.noticeLevel === 'attention' && notice.textContent === '仅待我处理', 'wrong notification level')
  find('[data-setting=chat]').click()
  const mode = dropdown('运行中按 Enter 的行为')
  mode.focus()
  press(mode, 'ArrowDown')
  press(mode, 'Escape')
  check(find('#workSettings').open && mode.getAttribute('aria-expanded') === 'false' && !window.calls.length, 'Escape closed settings or submitted')
  press(mode, 'Enter')
  press(mode, 'End')
  press(mode, 'Enter')
  settingsChange('setFollowUpMode')
  check(state.followUpMode === 'queue' && mode.textContent === '排到下一轮', 'keyboard mode change lost')
  find('[data-setting=providers]').click()
  await respond('read')
  const data = {generators:[],selections:{title:null,git:null,speech:null},cleanup:false}
  async function generators(op,change) {
    await flush()
    const item = window.calls.shift()
    check(item?.input?.action === 'textGenerators' && item.input.op === op, 'missing generation request '+op)
    change?.(item.input)
    window.receiveWork({requestId:item.requestId,ok:true,data:structuredClone(data)})
    await flush()
  }
  await generators('read')
  find('.tg .pr-head button').click()
  await flush()
  const apiKey = find('.tg-form input[type=password]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(apiKey,'testkey')
  apiKey.dispatchEvent(new Event('input',{bubbles:true}))
  await flush()
  find('.tg-form').requestSubmit()
  await generators('connect',input=>{
    check(input.kind==='openai' && input.key==='testkey','missing connection fields')
    data.generators.push({id:'g',name:'OpenAI',models:['mini'],endpoint:'https://example.test/v1',hasKey:true})
    data.connected='g'
  })
  check(!find('.tg-form') && !find('.tg').textContent.includes('testkey'),'key exposed after save')
  const generatorPicker = dropdown('文本生成模型')
  generatorPicker.click()
  const model = [...popup(generatorPicker).querySelectorAll('[role=option]')].find(row=>row.textContent.includes('mini'))
  check(model,'missing generator model in desktop dropdown')
  model.click()
  await generators('select',input=>{
    check(input.provider==='g' && input.model==='mini' && input.name==='title','wrong selection')
    data.selections.title={provider:'g',model:'mini'}
  })
  check(generatorPicker.textContent.includes('mini'),'model choice lost')
  find('.tg [role=switch]').click()
  await generators('cleanup',input=>{data.cleanup=input.enabled})
  check(data.cleanup,'dictation not enabled')
  check(document.querySelectorAll('.pr-item').length === rows.length && find('.pr-grid').clientHeight > 140, 'provider grid missing')
  for (const selector of ['.pr-wrap','.pr-grid','.pr-detail','.pr-grid aside']) {
    const el = find(selector)
    check(el.scrollWidth <= el.clientWidth + 1, selector + ' clipped ' + el.scrollWidth + '/' + el.clientWidth)
  }
  check(!find('.pr-account').textContent.includes('@'), 'identity visible on entry')
  find('.pr-email').click()
  await flush()
  check(find('.pr-account').textContent.includes('@'), 'missing account reveal')
  find('[aria-label="收藏 示例模型"]').click()
  await respond('save', ({ config }) => {
    check(!config.email && config.favorites[0] === 'basic', 'saved identity or dropped favorite')
    Object.assign(rows[0], config)
  })
  check(find('[aria-label="取消收藏 示例模型"]'), 'model list did not update')
  find('.pr-scope summary').click()
  find('.pr-scope input').click()
  await flush()
  press(find('.pr-scope input'), 'Escape')
  await flush()
  check(!find('.pr-scope details').open && find('#workSettings').open, 'Escape dismissed settings')
  find('.pr-item .pr-switch').click()
  await respond('scope', ({ projects, enabled }) => {
    check(projects.join() === 'p' && enabled === false, 'wrong override')
    rows[0].overrides.p = enabled
  })
  find('[aria-label="恢复设备设置"]').click()
  await respond('scope', ({ enabled }) => {
    check(enabled === null, 'override not cleared')
    delete rows[0].overrides.p
  })
  const add = [...document.querySelectorAll('.pr-models button')].find(b => b.textContent.includes('添加自定义模型'))
  add.click()
  await flush()
  for (const input of document.querySelectorAll('.pr-models form [type=checkbox]').values()) {
    input.click()
    await flush()
    if (find('.pr-models select')?.options.length === 2) break
  }
  const level = dropdown('默认强度')
  level.click()
  popup(level).querySelectorAll('[role=option]')[1].click()
  await flush()
  check(level.textContent === 'Minimal', 'default reasoning option not selected')
  document.querySelectorAll('.pr-item .pr-select')[1].click()
  await flush()
  const auth = dropdown('登录方式')
  auth.scrollIntoView({ block: 'center' })
  auth.click()
  const choices = popup(auth)
  const rect = choices.getBoundingClientRect()
  check(rect.top >= 0 && rect.bottom <= innerHeight && rect.width > 140 && choices.contains(document.elementFromPoint(rect.left + 26, rect.top + 17)),
    'auth popup clipped or inert ' + JSON.stringify(rect))
  choices.querySelectorAll('[role=option]')[2].click()
  await respond('save', ({ config, id }) => {
    check(id === 'agy' && config.authMethod === 'gemini-api-key', 'auth selection missing')
    Object.assign(rows[1], config)
  })
  check(auth.textContent === 'Gemini API 密钥' && find('[aria-label="API 密钥"]'), 'controlled menu value stale')
  auth.click()
  find('.pr-new').click()
  await flush()
  check(!choices.isConnected, 'provider changed with an orphaned menu')
  await flush()
  find('.pr-add [name=name]').value = '实验室'
  const key = find('.pr-add [name=key]')
  check(key.value.length, 'instance id not suggested')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(key, 'lab')
  key.dispatchEvent(new Event('input', { bubbles: true }))
  find('.pr-add').requestSubmit()
  await respond('add', ({ config, id }) => {
    check(id === 'codex.lab' && config.name === '实验室', 'wrong provider instance')
    rows.push({ ...rows[0], ...config })
  })
  check(find('.pr-detail h2').textContent === '实验室', 'did not select new instance')
  find('#closeSettings').click()
  await flush()
  find('#modelPicker').click()
  check(find('#modelGroups [data-cli="codex.lab"]')?.title === '实验室', 'model group missing')
  const cursor = find('#modelGroups [data-cli="cursor"]')
  check(cursor.querySelector('img')?.src.startsWith('data:image/svg+xml;base64,'), 'missing bundled Cursor logo')
  cursor.click()
  find('#modelList [data-provider="cursor"][data-model="basic"]').click()
  await flush()
  check(find('#modelPicker').dataset.provider === 'cursor' && find('#modelIcon img')?.alt === 'Cursor', 'cannot select Cursor')
  check(!find('#modelMenu').hidden, 'provider switch closed the model picker')
  find('#modelGroups [data-cli="codex.lab"]').click()
  find('#modelList [data-provider="codex.lab"][data-model="basic"]').click()
  await flush()
  check(find('#modelPicker').dataset.provider === 'codex.lab' && find('#modelPicker').dataset.model === 'basic', 'cannot select named model')
  return true
})()
