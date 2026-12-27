import { scene } from './scene.js'
const $ = id => document.getElementById(id)
const fmt = n => n.toLocaleString('en-US',{maximumFractionDigits:2})
const taka = n => '৳'+fmt(n/100)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let base, current, data, saved, pinned, timer, frame=0, runId=0, caseId=0, caseTime, observation=0
const routes = {Rangpur:120000, Rajshahi:90000, Chattogram:110000, Barishal:75000, Sylhet:85000}
const fields = [
  ['Demand', ['peakIntents','First wave · passengers'],['selected','Your position in the sale'],['retryPct','Extra attempts per 100'],['statusPct','Status reads per 100'],['historyPct','History reads per 100']],
  ['Processing', ['apiUnitsPerSec','API units per second'],['postingUnitsPerSec','Posting units per second'],['queueLimit','Queue limit · 0 means unlimited'],['historyCost','Units per history read'],['postingCost','Units per posting']],
  ['Deadlines in milliseconds', ['ackMs','Acknowledgment'],['completionMs','Financial completion'],['statusMs','Status'],['historyMs','History']],
  ['Authority outage', ['outageStartSec','Disconnection at second'],['outageSec','Seconds offline'],['policy','Admission and posting rules']],
  ['National comparison', ['sectorMonth','Bangladesh Bank month'],['sharePct','Sector share (%)']],
  ['Storage', ['paymentBytes','Bytes per payment'],['entryBytes','Bytes per posting row'],['indexBytesPerRow','Index bytes per row'],['copies','Total copies'],['entryDays','Posting retention in days']]
]
const labels = {safe:'Stop financial writes',ackBeforeSave:'Unsafe · confirm before saving',writeWithoutAuthority:'Unsafe · bypass authority'}
const keys = fields.flatMap(([, ...group])=>group.map(([k])=>k))
const selected = () => $('route').value
const passenger = () => $('person').value.trim() || 'Guest passenger'
function list(obj){
  return '<dl>'+Object.entries(obj).map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')+'</dl>'
}
function showError(e){
  $('error').textContent=e.message
  $('error').hidden=false
  $('error').scrollIntoView({block:'nearest'})
}
async function api(path,body){
  const r=await fetch('/api/'+path,body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  if(!r.ok) throw Error((await r.json()).error+' · Check the inputs and try again.')
  return r.json()
}
function stop(){
  clearInterval(timer)
  timer=null
  $('play').textContent=frame===3?'Replay':'Play'
  $('animate').textContent='Play sale'
  $('follow').textContent='Replay clocks'
}
function navigate(){
  stop()
  const target=['capacity','design','investigate'].includes(location.hash.slice(1))?location.hash.slice(1):'journey'
  for(const section of document.querySelectorAll('section')) section.hidden=section.id!==target
  for(const a of document.querySelectorAll('nav a')){
    if(a.hash==='#'+target) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  $(target).querySelector('h1').focus({preventScroll:true})
  scrollTo(0,0)
  if(target==='investigate') openCase(caseId)
}
function story(i){
  frame=i
  $('art').dataset.frame=i
  $('beat').value=i
  if((i===0 && document.activeElement===$('back')) || (i===3 && document.activeElement===$('next'))) $('play').focus()
  $('back').disabled=i===0
  $('next').disabled=i===3
  const titles=['Before the shutter rises','The first reply','One queue becomes two','The crowd in numbers']
  const p=data.series[current.peakSec-1]
  const words=[
    'Mina and another passenger want the last seat. Both have enough money. What will the counter see when they press Pay?',
    'The clerk opens the window. Mina’s phone says the service accepted her request. Can the clerk already see the money?',
    'One person can tap twice or check their history. Count the people first, then the requests.',
    'Second '+p.second+' · '+fmt(p.offered)+' offered, '+fmt(p.completed)+' completed and '+fmt(p.pending)+' waiting to post. Choose your journey to follow one passenger.'
  ]
  $('story').innerHTML='<h2>'+titles[i]+'</h2><p>'+words[i]+'</p>'
  $('art').setAttribute('aria-label',titles[i]+'. '+words[i])
  if(i===3) stop()
  else if(!timer) $('play').textContent='Play'
}
function openingChart(){
  const s=data.series.slice(0,current.peakSec)
  const n=Math.min(24,s.length)
  const max=Math.max(1,s.at(-1).offered)
  $('bars').innerHTML='<text x="45" y="65" fill="#fff2d5" font-size="30">Cumulative payments · first '+s.length+' s</text>'+
    Array.from({length:n},(_,i)=>{
      const p=s[Math.ceil((i+1)*s.length/n)-1]
      return ['offered','completed'].map((key,k)=>{
        const h=p[key]/max*235
        return `<rect x="${45+i*730/n}" y="${336-h}" width="${620/n}" height="${h}" fill="${k?'#67d5c1':'#ffb566'}"/>`
      }).join('')
    }).join('')+'<text x="45" y="388" font-size="28" fill="#ffb566">Offered</text><text x="225" y="388" font-size="28" fill="#67d5c1">Completed</text>'
}
function clocks(){
  const t=data.trace
  const slider=$('clockTime')
  slider.max=(t.committedMs??t.declinedMs??t.refusedMs??data.endMs)-t.submittedMs
  slider.value=slider.max
  $('retryNote').textContent=''
  tickClocks()
}
function tickClocks(){
  const t=data.trace
  const elapsed=+$('clockTime').value
  const now=t.submittedMs+elapsed
  const last=elapsed===+$('clockTime').max
  const seen=ms=>ms!==null && ms<=now
  const time=ms=>fmt(ms-t.submittedMs)+' ms'
  $('elapsed').textContent=fmt(elapsed)+' ms'
  $('ack').textContent=seen(t.acknowledgedMs)?time(t.acknowledgedMs):seen(t.refusedMs)?'Refused':last?'No reply':fmt(elapsed)+' ms · waiting'
  $('commit').textContent=seen(t.committedMs)?time(t.committedMs):seen(t.declinedMs)?'Declined':last?(seen(t.acceptedMs)?'Pending':'No posting'):fmt(elapsed)+' ms · waiting'
  $('trace').textContent=t.reference+' · '+passenger()+' to '+selected()+'. '+
    (seen(t.committedMs)?'The transfer took '+fmt(t.committedMs-t.acceptedMs)+' ms after acceptance. The app reply only confirmed that the request was saved.':
      seen(t.declinedMs)?'The payment was declined. Neither balance changed.':
      seen(t.refusedMs)?'The request was never accepted.':
      seen(t.acceptedMs)?'The service accepted this request. No money has moved yet.':'The customer has no confirmation yet.')
}
function identity(){
  $('holder').textContent=passenger()
  $('identity').textContent=passenger()+' · '+selected()+' · '+data.trace.reference
  $('ref').textContent=data.trace.reference
  $('fare').textContent=taka(current.fare)
}
function snapshot(){
  const i=Number($('time').value)
  const p=data.series[i-1]
  $('second').textContent=i+' of '+data.series.length
  $('cursor').setAttribute('x1',40+640*i/data.series.length)
  $('cursor').setAttribute('x2',40+640*i/data.series.length)
  $('reading').textContent='By second '+i+', '+fmt(p.offered)+' passengers had tried to pay. '+fmt(p.completed)+' payments had finished. '+fmt(p.pending)+' accepted payments were still waiting.'+
    (p.apiWaiting?' Another '+fmt(p.apiWaiting)+' were waiting for an initial reply.':'')+
    (p.refused?' The service refused '+fmt(p.refused)+'.':'')
  $('snapshot').innerHTML=list({'Passengers who tried to pay':fmt(p.offered),'Attempts including retries':fmt(p.attempts),
    'Awaiting first reply':fmt(p.apiWaiting),'Refused':fmt(p.refused),'Accepted':fmt(p.accepted),
    'Completed':fmt(p.completed),'In the payment queue':fmt(p.pending),'Longest current wait':fmt(p.oldestMs/1000)+' s',
    ...(p.failed?{'Confirmed decline':p.failed}:{}),...(p.offered-p.apiWaiting-p.refused-p.accepted?{'Lost before acceptance':p.offered-p.apiWaiting-p.refused-p.accepted}:{})})
}
function plot(){
  const xs=data.series
  const points=key=>'40,242 '+xs.map(p=>(40+640*p.second/xs.length)+','+(242-187*p[key]/current.intents)).join(' ')
  $('plot').innerHTML=`<svg viewBox="0 0 720 300" role="img" aria-label="Cumulative passengers and completions, with current posting queue. Inspect any second below.">
  <path d="M40 55H680M40 149H680M40 242H680" stroke="#69848a"/>
  <g font-size="22" fill="#fff3da"><text x="36" y="36">${fmt(current.intents)} passengers</text><text x="38" y="278">0 s</text><text x="680" text-anchor="end" y="278">${xs.length} s</text></g>
  ${['offered','completed','pending'].map((key,i)=>`<polyline fill="none" stroke="${['#fff3da','#67d5c1','#ff9c75'][i]}" stroke-width="${i?4:8}" points="${points(key)}"/>`).join('')}
  <line id="cursor" y1="45" y2="246" stroke="#f9c85c" stroke-width="3"/></svg>`
  const steady=Math.round(current.intents*current.peakSec/current.durationSec)
  $('quiet').setAttribute('aria-pressed',current.peakIntents===steady)
  $('rush').setAttribute('aria-pressed',current.peakIntents===Math.round(current.intents/2))
  $('burstResult').innerHTML='Peak queue: <b>'+fmt(data.highWater)+'</b>. '+fmt(data.counts.refused)+' refused.'+
    (data.counts.apiWaiting?' '+fmt(data.counts.apiWaiting)+' still at the API.':'')
  $('peak').textContent='At '+current.peakSec+' s'
  $('time').max=xs.length
  $('time').value=current.peakSec
  snapshot()
}
const metrics=d=>({'Payment attempts':fmt(d.counts.attempts),'Peak queue':fmt(d.highWater),'Accepted':fmt(100*d.admissionFraction)+'%',
  'Completed':fmt(d.counts.completed),'Late or missing completion':fmt(d.targets.completion.missed),
  'Refused':fmt(d.counts.refused),'Still pending':fmt(d.counts.pending),'Awaiting first reply':fmt(d.counts.apiWaiting)})
const fieldLabels=Object.fromEntries(fields.flatMap(([, ...group])=>group))
const labelFor=k=>fieldLabels[k] || k.replace(/[A-Z]/g,c=>' '+c.toLowerCase()).replace(/^./,c=>c.toUpperCase())
const display=v=>typeof v==='number'?fmt(v):labels[v]||v
function comparison(){
  if(!pinned){$('compare').replaceChildren();return}
  const a=metrics(pinned.report), b=metrics(data)
  const changed=Object.keys(current).filter(k=>current[k]!==pinned.scenario[k])
  $('compare').innerHTML=changed.length?
    '<h3>Earlier run → current run</h3>'+list(Object.fromEntries(changed.map(k=>[labelFor(k),display(pinned.scenario[k])+' → '+display(current[k])])) )+
    list(Object.fromEntries(Object.keys(a).map(k=>[k,a[k]+' → '+b[k]]))):
    '<p>Run saved. Change arrival times or a setting to compare the results here.</p>'
}
function report(){
  const e=data.estimate
  const results={}
  for(const [k,v] of Object.entries(data.targets)){
    results[k==='acknowledgment'?'Reply':k[0].toUpperCase()+k.slice(1)]=v.total?
      fmt(v.onTime)+' / '+fmt(v.total)+' · '+(v.met===null?'Open':v.met?'Met':'Missed'):'No requests'
  }
  const target=data.targets.completion
  const verdict=target.total?fmt(target.onTime*100/target.total)+'% of accepted payments finished within '+fmt(current.completionMs)+' ms. The goal was 99%.':'No payments were accepted, so there is no completion rate.'
  const deadlines={acknowledgment:current.ackMs,completion:current.completionMs,status:current.statusMs,history:current.historyMs}
  const goals=list(Object.fromEntries(Object.entries(data.targets).map(([k,v])=>[k==='acknowledgment'?'App reply':k[0].toUpperCase()+k.slice(1),v.targetPct+'% within '+fmt(deadlines[k])+' ms'])))
  $('scores').innerHTML='<p>Across the full run, '+verdict.charAt(0).toLowerCase()+verdict.slice(1)+'</p>'+list(results)+'<details><summary>What counts as on time?</summary>'+goals+'<p>Each row shows how many finished on time out of all eligible requests. An open result still has time left.</p></details>'
  $('explain').textContent='The service accepted '+fmt(100*data.admissionFraction)+'% of passengers. '+(data.recoveryMs?'The queue cleared '+fmt(data.recoveryMs/1000)+' s after the rush. ':'')+
    (target.met===false && data.targets.acknowledgment.met?'The app replied on time, but too many payments missed the deadline.':'')
  comparison()
  $('report').innerHTML='<h2>Demand and outcomes</h2>'+list(metrics(data))+'<h3>Promises</h3>'+list(results)+
    '<h3>Service design</h3><p>One authority accepts a payment. A worker posts the debit and credit together. Repeated requests use the same payment identity.</p><p>Policy: '+labels[current.policy]+'. '+data.warnings.join('. ')+'</p>'+
    '<h3>Storage and traffic</h3>'+list({'Posting rows':fmt(e.rows.entry),'Data bytes':fmt(e.dataBytes),'Index bytes':fmt(e.indexBytes),
      'Sale bytes with copies':fmt(e.saleBytesWithCopies),'Retained bytes at one sale/day':fmt(e.retainedBytesAtOneSalePerDay),
      'Offered bytes':fmt(e.offeredRequestBytes),'Reply budget in bytes':fmt(e.responseBudgetBytes)})+
    '<h3>Bangladesh Bank · '+current.sectorMonth+'</h3><p>National MFS average '+fmt(e.sectorPerSec)+'/s. Your '+current.sharePct+'% share implies '+fmt(e.sharePerSec)+'/s. The fictional ticket sale uses its own arrival schedule.</p>'+
    '<details><summary>All assumptions and units</summary>'+list(Object.fromEntries(Object.entries(current).map(([k,v])=>[labelFor(k),display(v)])))+'</details>'
}
function syncFields(){
  for(const k of keys) $(k).value=current[k]
  $('burst').max=current.intents
  $('burst').value=current.peakIntents
  $('peakIntents').max=current.intents
  $('selected').max=current.intents
  describeBurst()
  $('change').textContent=''
  $('context').textContent=''
}
function describeBurst(){
  $('burstLabel').textContent=fmt(+$('peakIntents').value)+' of '+fmt(current.intents)+' in the first '+current.peakSec+' s'
}
const hints=[
  'A retry adds another request for the same payment.',
  'The API receives requests. Posting moves money. Divide posting units per second by units per posting to find the maximum transfers per second.',
  'The target is 99% for completed transfers and 95% for each type of reply. 1,000 ms equals one second.',
  'Try losing the connection at second 30 for 10 seconds. The safe rule pauses transfers until the database returns.',
  'This changes the national estimate only. Your fictional ticket sale keeps the same crowd.',
  'The storage estimate assumes one sale per day. Copies include the original.'
]
function controls(){
  $('fields').innerHTML=fields.map(([title,...group],i)=>`<details><summary>${title}</summary><p>${hints[i]}</p>${group.map(([k,label])=>{
    const range=base.ranges[k]
    return '<label>'+label+(range?`<input type="number" id="${k}" min="${range[0]}" max="${range[1]}" required>`:
      `<select id="${k}">${base.choices[k].map(v=>'<option value="'+v+'">'+(labels[v]||v)+'</option>').join('')}</select>`)+'</label>'
  }).join('')}</details>`).join('')
  $('fields').oninput=()=>{
    $('burst').value=$('peakIntents').value
    describeBurst()
    $('change').textContent='Run changes to update the results.'
  }
  $('burst').oninput=()=>{
    $('peakIntents').value=$('burst').value
    $('fields').oninput()
  }
  $('burst').onchange=()=>choose(+$('burst').value)
}
async function run(s){
  const id=++runId
  stop()
  $('notice').textContent='Computing the sale…'
  $('error').hidden=true
  try{
    const [result,doc]=await Promise.all([api('simulate',s),api('design',s)])
    if(id!==runId)return false
    data=result
    saved=doc
    current=s
    const route=Object.keys(routes).find(key=>routes[key]===s.fare)
    $('route').value=route||'Custom fare'
    syncFields()
    identity()
    clocks()
    plot()
    report()
    openingChart()
    story(frame)
    return true
  }catch(e){if(id===runId)showError(e);return false}
  finally{if(id===runId)$('notice').textContent=''}
}
async function apply(){
  const s={...current}
  for(const k of keys){
    if(!$(k).checkValidity()){
      $(k).closest('details').open=true
      $(k).reportValidity()
      return
    }
    s[k]=base.ranges[k]?Number($(k).value):$(k).value
  }
  if(await run(s)){
    $('change').textContent='Run updated. Peak queue: '+fmt(data.highWater)+'. Refused: '+fmt(data.counts.refused)+'. '+data.warnings.map(w=>w.charAt(0).toUpperCase()+w.slice(1)+'.').join(' ')
    $('context').textContent='National share estimate: '+fmt(data.estimate.sharePerSec)+' transactions/s.'
  }
}
function choose(n){
  $('peakIntents').value=n
  $('burst').value=n
  apply()
}
function caseScenario(){
  return {...base.scenario,fare:current.fare,loss:caseId===0?'beforeAcceptance':'afterCommit',
    outageStartSec:caseId===2?51:0,outageSec:caseId===2?10:0}
}
async function observe(view){
  const id=++observation
  try{
    const v=await api('observe',{scenario:caseScenario(),view,atMs:caseTime})
    if(id!==observation)return
    if(view==='screen'){
      $('caseRef').textContent=v.reference+' · '+caseTime/1000+' s'
      $('screen').textContent=v.state==='timeout'?'No reply received':v.state
      return
    }
    $('restore').hidden=!(v.stale||v.state==='unknown')
    $('evidence').textContent=(view==='history'?'Account history':'Payment record')+' · '+({
      posted:'Money moved',unknown:'Unavailable','no accepted record':'No payment found','no visible entry':'No entry found',pending:'Still waiting'
    }[v.state]||v.state)+'. '+
      (v.stale?'Copy as of '+v.asOfMs/1000+' s. Check again after recovery.':
        v.state==='unknown'?'The database is offline. Restore the connection before deciding whether to pay again.':
        v.state==='posted'?'The recipient received '+taka(v.recipientPoisha)+'. Seat ownership remains separate.':
        view==='history'?'An empty history cannot prove failure. Check the payment record.':'The service never accepted this request. No money moved in this case.')
  }catch(e){showError(e)}
}
function openCase(i){
  caseId=i
  caseTime=52000
  $('restore').hidden=true
  $('screen').textContent='Checking…'
  $('timeline').replaceChildren()
  $('evidence').textContent=''
  for(const b of $('cases').children)b.setAttribute('aria-pressed',String(Number(b.dataset.case)===i))
  observe('screen')
}
function download(json){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([json?JSON.stringify(saved,null,2):saved.summary+'\n\n'+JSON.stringify(current,null,2)],{type:json?'application/json':'text/plain'}))
  a.download='gabtoli-design.'+(json?'json':'txt')
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
async function boot(){
  base=await api('baseline')
  $('route').innerHTML=Object.keys(routes).map(r=>'<option>'+r+'</option>').join('')+'<option disabled>Custom fare</option>'
  $('art').innerHTML=scene()
  controls()
  if(!await run(base.scenario))return
  $('person').oninput=()=>{identity();tickClocks()}
  $('follow').onclick=()=>{
    if(timer)return stop()
    const slider=$('clockTime')
    if(slider.value===slider.max)slider.value=0
    tickClocks()
    $('follow').textContent='Pause clocks'
    timer=setInterval(()=>{
      const steps=slider.value==='0'?1:Math.max(1,Math.ceil(+slider.max/1000))
      slider.stepUp(steps)
      tickClocks()
      if(slider.value===slider.max)stop()
    },reduced.matches?150:60)
  }
  $('clockTime').oninput=()=>{stop();tickClocks()}
  $('reply').onclick=()=>{
    stop()
    $('clockTime').value=(data.trace.acknowledgedMs??data.trace.refusedMs??data.trace.submittedMs)-data.trace.submittedMs
    tickClocks()
  }
  $('finish').onclick=()=>{stop();$('clockTime').value=$('clockTime').max;tickClocks()}
  $('retry').onclick=async()=>{
    stop()
    const before=data.counts
    pinned=saved
    if(await run({...current,retryPct:100})){
      $('retryNote').textContent='Attempts: '+fmt(before.attempts)+' → '+fmt(data.counts.attempts)+'. Completed transfers: '+fmt(before.completed)+' → '+fmt(data.counts.completed)+'. Each retry keeps its original reference.'
    }
  }
  $('locate').onclick=e=>{
    e.preventDefault()
    window.addEventListener('hashchange',()=>$('find').click(),{once:true})
    location.hash='journey'
  }
  $('route').onchange=()=>run({...current,fare:routes[selected()]})
  $('find').onclick=()=>{
    stop()
    $('clocks').hidden=false
    $('clockTitle').focus()
    $('clocks').scrollIntoView({block:'center'})
  }
  $('play').onclick=()=>{
    if(timer)return stop()
    if(frame===3)story(0)
    $('play').textContent='Pause'
    timer=setInterval(()=>story(frame+1),3900)
  }
  $('next').onclick=()=>{stop();story(frame+1)}
  $('back').onclick=()=>{stop();story(frame-1)}
  $('skip').onclick=()=>{stop();story(3)}
  $('beat').oninput=e=>{stop();story(+e.target.value)}
  $('edit').onclick=()=>{$('rules').focus();$('rules').scrollIntoView({block:'start'})}
  $('see').onclick=()=>{$('plot').focus();$('plot').scrollIntoView({block:'start'})}
  $('quiet').onclick=()=>choose(Math.round(current.intents*current.peakSec/current.durationSec))
  $('rush').onclick=()=>choose(Math.round(current.intents/2))
  $('apply').onclick=apply
  $('time').oninput=()=>{stop();snapshot()}
  $('animate').onclick=()=>{
    if(timer)return stop()
    if(+$('time').value===data.series.length)$('time').value=1
    $('animate').textContent='Pause sale'
    timer=setInterval(()=>{
      $('time').stepUp()
      snapshot()
      if(+$('time').value===data.series.length)stop()
    },reduced.matches?500:100)
  }
  $('peak').onclick=()=>{stop();$('time').value=current.peakSec;snapshot()}
  $('end').onclick=()=>{stop();$('time').value=data.endMs/1000;snapshot()}
  $('pin').onclick=()=>{pinned=saved;comparison()}
  for(const b of $('cases').children)b.onclick=()=>openCase(+b.dataset.case)
  $('lookup').onclick=()=>observe('inquiry')
  $('history').onclick=()=>observe('history')
  $('restore').onclick=()=>{
    caseTime=62000
    $('caseRef').textContent='PAY-30000 · 62 s'
    $('lookup').focus()
    observe('inquiry')
  }
  $('watch').onclick=async()=>{
    const id=caseId
    try{
      const {trace:t}=await api('simulate',caseScenario())
      if(id===caseId)$('timeline').innerHTML=list({'Submission':t.submittedMs+' ms','Acceptance':t.acceptedMs===null?'Never':t.acceptedMs+' ms',
        'Posting':t.committedMs===null?'None':t.committedMs+' ms','Reply':'Lost'})+
        '<p>'+(id===2?'The financial record was unavailable between seconds 51 and 61.':'The screen alone cannot establish the outcome.')+'</p>'
    }catch(e){showError(e)}
  }
  $('json').onclick=()=>download(true)
  $('text').onclick=()=>download(false)
  $('file').onchange=async e=>{
    const f=e.target.files[0]
    if(!f)return
    e.target.value=''
    $('imported').textContent=''
    try{
      if(f.size>16384)throw Error('Use a design under 16 KiB.')
      const d=await api('design',JSON.parse(await f.text()))
      if(await run(d.scenario))$('imported').textContent='Saved assumptions replayed. Results recomputed.'
    }catch(e){$('imported').textContent='Could not replay this design. '+e.message}
  }
  $('reset').onclick=async()=>{
    for(const [i,d] of [...$('fields').children].entries())d.open=false
    pinned=null
    frame=caseId=0
    $('person').value=''
    $('clocks').hidden=true
    $('imported').textContent=''
    if(await run(base.scenario)){
      if(location.hash==='#journey')navigate()
      else location.hash='journey'
    }
  }
  window.onhashchange=navigate
  navigate()
}
function theme(dark){
  document.documentElement.classList.toggle('dark',dark)
  $('theme').textContent=dark?'Light':'Dark'
}
theme(matchMedia('(prefers-color-scheme:dark)').matches)
$('theme').onclick=()=>theme(!document.documentElement.classList.contains('dark'))
boot().catch(e=>{$('notice').textContent='';showError(Error('The service is unavailable. Start the lab service, then reload. '+e.message))})
