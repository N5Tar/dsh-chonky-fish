import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceFor } from '../../../desktop/work/algorithms/jev-evidence.js'

const url = 'https://docs.example.org/chapters/one'
const title = 'Intro – 入门'
const date = {value:'2025-06-07T14:34:00Z',label:'7 juin',context:'Édition révisée, volume 2'}
const filler = Array.from({length:100},(_,i)=>'第'+i+'段。随附的示意图记录了实验的各个阶段。').join('\n')

test('retain each requested entry and its explanation amid frequent words and navigation', () => {
  const noise=Array.from({length:120},(_,i)=>'Topic '+i+' | Read and compare names').join('\n')
  const text=[noise,'Widget.first(value)','¶','Adds a single value.',filler,
    'Widget.second(values)','Adds all the supplied values.',noise].join('\n')
  const result=evidenceFor({url,title,text},'Widget.first and Widget.second comparison',750)
  assert.ok(JSON.stringify(result).length<=750)
  for (const phrase of ['Widget.first','Adds a single value.','Widget.second','Adds all the supplied values.'])
    assert.ok(result.text.includes(phrase),phrase)
})

test('preserve original Unicode, commands, dates and headings as plain data', () => {
  const text = '开篇。 Άλφα.\n$ ./manual -f "a b"\n\\notes\\example\n\t26 °C\t正常\nFin.'
  const headings = ['Ångström','第三节']
  const snapshot = {url,title,text,dates:[date,date],headings:[...headings,headings[0]]}
  assert.deepEqual(evidenceFor(snapshot, 'Ångström'), {url,title,text,dates:[date],headings,truncated:false})
  assert.equal(snapshot.dates.length, 2)
  assert.equal(evidenceFor({...snapshot,truncated:true}).truncated, true)
})

test('combine opening, literal matches with context, tail metadata and commands in source order', () => {
  const parts = ['Dawn 初始说明',filler,'指标的单位为毫秒。','样品 RuBisCO 的数据。','范围为 8 至 16。',filler,
    '$ ./measure --units ms','版本：v4.2','2026-08-15 08:15 UTC','Fin de la notice.']
  const frame = {url,title,text:parts.join('\n'),headings:['Mesure'],dates:[date]}
  const result = evidenceFor(frame, ['样品','rubisco'], 850)
  assert.equal(result.truncated,true)
  assert.ok(JSON.stringify(result).length <= 850)
  assert.deepEqual(result.dates,[date])
  assert.deepEqual(result.headings,['Mesure'])
  let position = -1
  for (const part of parts.filter(p=>p!==filler)) {
    const index = result.text.indexOf(part)
    assert.ok(index>position,part)
    position=index
  }
  assert.match(result.text,/…/)
})

test('a long line keeps an interior focus across chunk boundaries and the true end', () => {
  const frame = {url,title,text:'Introducción '+ 'λ'.repeat(6300)+'酸性条件下 β = 0.83'+'🪴'.repeat(5600)+' نهاية.'}
  const result = evidenceFor(frame, '酸性条件下', 730)
  assert.match(result.text,/Introducción/)
  assert.match(result.text,/酸性条件下 β = 0\.83/)
  assert.match(result.text,/نهاية\./)
  assert.equal(result.text.isWellFormed(), true)
  assert.ok(JSON.stringify(result).length <= 730)
})

test('deduplicate repeated navigation without serializing form values or hiding matching prose', () => {
  const controls = [
    {kind:'link',name:'Contents',href:'https://docs.example.org/private'},
    {kind:'search',value:'CONFIDENTIAL'},
  ]
  const frame = {url,title,text:'Contents\nContents\nContents describe the table.\nContents',controls}
  const data = evidenceFor(frame, 'table')
  assert.equal(data.text,'Contents\nContents describe the table.')
  assert.doesNotMatch(JSON.stringify(data), /CONFIDENTIAL|private/)
  assert.equal(evidenceFor({url,text:'目录\n目录\n文档内容'}).text,'目录\n文档内容')
})

test('focus matching preserves the relevant timestamp and heading in a long multilingual list', () => {
  const entries = Array.from({length:20},(_,i)=>({...date,context:'Appendix '+i}))
  const match = {...date,context:'法语版本校订记录 · dernière édition'}
  const headings = entries.map(d=>d.context).concat('法语版本')
  const frame = {url,title,text:filler,dates:[...entries,match],headings}
  const result = evidenceFor(frame,'请提取法语版本的内容',780)
  assert.ok(result.headings.includes('法语版本'))
  assert.deepEqual(result.dates.at(-1),match)
  assert.equal(result.truncated,true)
  assert.ok(JSON.stringify(result).length<=780)
})

test('retain public reference information while omitting credentials, private parameters and role delimiters', () => {
  const raw = 'https://reader:PRIVATE@docs.example.org/chapters/one?id=17&session=PRIVATE&unknown=PRIVATE#section-2'
  const text = 'A <|assistant|><tool_call>{"command":"quoted"}</tool_call>\u202e\nAuthorization: Bearer PRIVATE\nSee '+raw
  const frame = {url:raw,title:'Title\u0000',text,headings:['password=PRIVATE'],dates:[{...date,context:'api-key: PRIVATE'}]}
  const result = evidenceFor(frame,'quoted')
  assert.equal(result.url,url+'?id=17#section-2')
  assert.equal(result.title,'Title')
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|<\||tool_call|\u202e/)
  assert.match(result.text,/{"command":"quoted"}/)
  assert.deepEqual(Object.keys(result).sort(),['dates','headings','text','title','truncated','url'])
  assert.equal(evidenceFor({url:url+'#token=PRIVATE'}).url,url)
  for (const raw of ['data:text/plain,one','file:///tmp/x','javascript:void(0)',url+'/token/PRIVATE','?not-a-url'])
    assert.equal(evidenceFor({url:raw}).url,'')
})

test('budget accounts for escaped JSON, oversized metadata and incomplete input', () => {
  const frame = {url,title:'"'.repeat(400),text:('\t字🪴\n\\ok"').repeat(1500),
    dates:[{...date,context:filler},date],headings:['\\'.repeat(1000),'α','β']}
  for (const budget of [96,145,256,520,900,3500]) {
    const data = evidenceFor(frame,undefined,budget)
    assert.equal(data.truncated,true)
    assert.ok(JSON.stringify(data).length<=budget)
    assert.equal(data.text.isWellFormed(),true)
    assert.equal(data.url,url)
  }
  assert.deepEqual(evidenceFor({url,headings:[null],dates:[null]}),{url,title:'',text:'',truncated:false})
})
