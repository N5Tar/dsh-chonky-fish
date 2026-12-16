(async () => {
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const select = id => document.querySelector('.thread[data-thread-id="' + id + '"]').click()
  const panel = document.getElementById('approvals')
  const questions = [
    { title:'选择方式', type:'choice', required:true, options:[{label:'直接'}, {label:'分步'}], other:true },
    { title:'输出格式', type:'multi', required:true, min:1, max:2, options:[{label:'JSON'}, {label:'CSV'}] },
    { title:'补充', type:'text', required:false, options:[] },
  ]
  const a = { id:'a', turnId:'one', title:'待答', provider:'agy', projectId:'p', status:'waiting', draft:'', messages:[],
    approvals:[{ id:'approval1', questions, options:[] }] }
  const b = { id:'b', turnId:'two', title:'其他会话', provider:'codex', status:'completed', projectId:'p', messages:[], draft:'' }
  const state = { revision:1, threads:[a,b], projects:[{ id:'p', name:'项目', path:'/tmp/test' }],
    providers:{ codex:{ available:true }, agy:{ available:true } } }
  const respond = request => window.receiveWork({ requestId:request.requestId, ok:true, state:structuredClone(state) })
  respond(window.calls.shift())
  const submit = () => panel.querySelector('.is-primary').click()
  const sent = () => window.calls.filter(c => c.type === 'answerQuestions')
  check(panel.querySelectorAll('legend').length === 3, 'missing question fields')
  submit()
  check(panel.querySelector('[role=status]').textContent && !sent().length, 'no invalid answers')
  panel.querySelector('input[type=radio]').click()
  const other = panel.querySelector('.question-answer')
  other.value = '手动填写'
  other.dispatchEvent(new Event('input', { bubbles:true }))
  check(!panel.querySelector('input[type=radio]').checked, 'custom answer')
  panel.querySelectorAll('input[type=checkbox]')[1].click()
  select('b')
  check(!panel.children.length, 'questions isolated by thread')
  select('a')
  check(panel.querySelector('.question-answer').value === '手动填写' && !sent().length, 'unsent answer retained')
  submit()
  const [request] = sent()
  check(request?.threadId === 'a' && request?.turnId === 'one' && request?.approvalId === 'approval1' &&
    JSON.stringify(request.answers) === JSON.stringify(['手动填写', [1], null]), 'answer payload')
  state.revision++
  a.approvals[0].id = 'approval2'
  respond(request)
  check(!panel.querySelector('.question-answer').value, 'new question does not inherit answers')
  panel.querySelector('.is-ghost').click()
  check(sent().length === 2 && sent()[1].answers.length === 0, 'explicit cancel')
  return true
})()
