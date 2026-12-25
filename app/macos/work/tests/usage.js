(async()=>{
  const check = (ok, description)=>{if(!ok)throw new Error(description)}
  const channel = new MessageChannel()
  const tick = ()=>new Promise(resolve=>{channel.port1.onmessage=resolve;channel.port2.postMessage(null)})
  const find = selector=>document.querySelector(selector)
  const now = new Date(2026,11,14,13).getTime()
  const providers = ['codex','agy','dsh','cursor'].map(id=>({driver:id,id,name:id,plugin:true,access:true}))
  const state = {revision:1,deviceName:'我的 Mac',usage:true,providerSettings:true,projects:[{id:'p',name:'测试',path:'/tmp/p'}],
    threads:[{id:'t',projectId:'p',title:'测试',provider:'codex',draft:'',messages:[],status:'idle'}],
    providers:Object.fromEntries(providers.map(p=>[p.id,{available:true}]))}
  let prefs = null, cursorLimitRequests = 0, forced = 0
  function answer() {
    for (const m of calls.splice(0)) {
      const result = { requestId:m.requestId,ok:true }
      if (m.type==='snapshot') result.state=state
      else if (m.input?.action==='usage') {
        const { mode, days, value } = m.input
        if (mode==='limits') {
          if (m.input.instance==='cursor') cursorLimitRequests++
          if (m.input.refresh) forced++
        }
        if (mode==='preferences') result.data=prefs=value||prefs
        else if (mode==='index') result.data={providers:providers.map(p=>p.id==='cursor'?
          {...p,pending:false,windows:[{label:'',remaining:90,minutes:43200,resetsAt:Date.now()+86400000}]}:p)}
        else if (mode==='limits') result.data={ providers:providers.map(p=>({...p,...(p.id==='dsh'?
          {balances:[{currency:'CNY',remaining:'12.30',paid:'10.00',gift:'2.30'}],available:true}:
          {windows:[{label:'每周',remaining:71,minutes:10080,resetsAt:Date.now()+86400000}]})})) }
        else result.data={providers,now,since:now-(days===1?23:24*(days-1))*3600000,prices:{},
          rows:providers.map((p,i)=>({ id:p.id,model:p.id+'-model',time:now,sessions:[i],requests:1,cost:i+1,
            total:3000,input:1000,cached:1200,output:800,readCost:i+1 })) }
      } else continue
      window.receiveWork(result)
    }
  }
  async function settle() {for(let n=0;n<24;n++){answer();await tick()}}
  const click = async selector=>{check(find(selector),'missing '+selector);find(selector).click();await settle()}
  await settle()
  check(find('#quotaBar .u-strip-item') && !find('#showUsage'),'missing inline usage entry or retired sidebar button remains')
  await click('#quotaBar .u-strip-item')
  check(find('#workUsage').open && find('.u-balance').textContent.includes('¥12.30'),'prepaid balance')
  check(find('.u-window').textContent.includes('71%'),'quota')
  check(cursorLimitRequests===0 && find('[role=meter][aria-valuenow="90"]'),'reuse cached Cursor window')
  check(find('.u-meter i') && find('.u-meter span').textContent.includes('天'),'pace tick or reset missing')
  check([...document.querySelectorAll('.u-quota img')].every(img=>img.src.startsWith('data:image/')),'provider icon')
  check(find('.u-window').clientWidth>find('.u-main').clientWidth*.8,'full-width limit window')
  await click('#workUsage [aria-label="刷新"]')
  check(forced===4,'manual refresh must bypass cache')
  await click('[aria-label="用量类型"] button:first-child')
  await click('[aria-label="时间范围"] button:first-child')
  check(find('.u-big').textContent==='US$10.00','cost aggregation')
  check(find('.u-scroll').scrollWidth<=find('.u-scroll').clientWidth+1,'usage overflow')
  check(!find('.u-chart svg path').getAttribute('d').includes('NaN'),'chart')
  await click('.u-break tbody button')
  check(find('.u-prices') && find('.u-big').textContent==='US$4.00','model drilldown')
  await click('.u-back')
  await click('.u-filter:nth-of-type(2) summary')
  await click('.u-filter:nth-of-type(2) button:nth-child(2)')
  check(find('.u-big').textContent==='US$9.00','provider filter')
  await click('.u-filter:nth-of-type(2) summary')
  await click('[aria-label="用量类型"] button:nth-child(2)')
  check(find('.u-big').textContent==='9K','token aggregation')
  await click('[aria-label="明细维度"] button:last-child')
  check(document.querySelectorAll('.u-break tbody tr').length===1,'hour buckets')
  await click('#workUsage [aria-label="关闭"]')
  check(!find('#workUsage').open && prefs.metric==='tokens' && prefs.days===1,'close and remember')
  function closeOutside(dialog) {
    const point = {clientX: 1, clientY: 2, bubbles: true}
    dialog.dispatchEvent(new PointerEvent('pointerdown', point))
    dialog.dispatchEvent(new MouseEvent('click', point))
    check(!dialog.open, 'backdrop did not dismiss ' + dialog.id)
  }
  await click('#settings')
  const rect = find('#workSettings').getBoundingClientRect()
  check(rect.width > 0 && rect.width <= 1280, 'settings size')
  closeOutside(find('#workSettings'))
  await click('#quotaBar .u-strip-item')
  const usage = find('#workUsage').getBoundingClientRect()
  check(['top','left','width','height'].every(k=>Math.abs(usage[k]-rect[k]) < 1), 'usage and settings geometry')
  closeOutside(find('#workUsage'))
  return true
})()
