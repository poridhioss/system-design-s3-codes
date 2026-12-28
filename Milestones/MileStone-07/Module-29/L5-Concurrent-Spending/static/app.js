import { labels,names,money,timeline } from './timeline.js'
import { street,cutaway } from './scene.js'

const $ = id=>document.getElementById(id)
const views = ['street','db','sql']
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let library=[], trace, frames=[], index=0, view=0, live=false
let timer, motion=[], request
const escape = v => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const opt=(select,value,label)=>select.add(new Option(label,value))
const cost=id=>money(trace.cost?.[id]??trace.terms.find(r=>r.order_id===id).amount)
const combo=t=>t.mode+' '+t.fixture
const setTheme=dark=>{
  document.documentElement.dataset.theme=dark?'dark':'light'
  $('theme').textContent=dark?'Light':'Dark'
}
setTheme(matchMedia('(prefers-color-scheme:dark)').matches)
$('theme').onclick=()=>setTheme(document.documentElement.dataset.theme!=='dark')

function records(report) {
  if (!report) return ''
  const entries=report.effects.filter(e=>e.receipt)
  return '<h3>Committed payments</h3>'+report.attempts.length+' attempts · '+report.claims.length+' retained keys'+
    entries.filter(e=>e.side==='D').map(d=>{
      const credit=entries.find(c=>c.journal===d.journal&&c.side==='C')
      return `<article><b>${escape(d.order_id)} · ${escape(d.account_id)} pays ${escape(credit.account_id)} ${money(d.amount)}</b>
      <details><summary>Match both entries and receipt</summary>
      Debit ${money(d.amount)} · Credit ${money(credit.amount)}<br>Key ${escape(d.request_key)}
      <pre>Payment ${escape(d.payment)}
Journal ${escape(d.journal)}
Receipt ${escape(d.receipt)}</pre></details></article>`
    }).join('')+'<p>'+Object.entries(report.balances).map(([k,v])=>escape(k)+' '+money(v)).join(' · ')+'</p>'
}

function render(move=false) {
  const frame=frames[index], t=trace, people=names(t.fixture)
  const following=$('follow').value
  const lanes=['A','B'].map(id=>`<div class="${following===id?'tracked':''}"><b>${id} · ${people[id]}</b><br>${frame.states[id]} · ${cost(id)}</div>`).join('')
  const block=frame.wait?t.wait:null
  const proof=block?`Waiting backend ${Object.values(t.pids).find(pid=>!block.blockers.includes(pid))}
Blocker ${block.blockers.join(', ')} · Observer ${block.observer}
${block.wait_event_type} / ${block.wait_event}
${block.at}`:''
  const observation=frame.outside?'Reader sampled '+money(frame.outside.balance)+' · '+frame.outside.at.slice(11,23)+' UTC':'No outside balance sampled here'
  const previous=$(views[view])
  motion.forEach(a=>a.cancel())
  motion=[]
  $('street').innerHTML=street(people,{A:cost('A'),B:cost('B')},frame.states,following,frame.caption,index)
  $('db').innerHTML=`<div class="lanes">${lanes}</div>
    ${cutaway(frame,t,money)}
    <p>${frame.caption}</p>
    ${block?'<small class="waiting">'+escape(block.wait_event)+' wait · blocker '+block.blockers.join(', ')+'</small><br>':''}
    <small>${observation} · Illustrated view</small>`
  $('sql').innerHTML=`<b>${frame.caption}</b><pre>${escape(frame.detail)}</pre>
    ${block?'<pre>'+escape(proof)+(frame.detail===block.query?'':'\n'+escape(block.query))+'</pre>':''}
    ${frame.outside?'<p>'+observation+'</p>':''}${records(frame.report)}
    <small>Run ${escape(t.run)} · ${escape(t.isolation)} · SQL amounts in poisha</small>`
  $('sql').scrollTop=0
  views.forEach((id,i)=>$(id).hidden=view!==i)
  document.querySelectorAll('[data-view]').forEach((el,i)=>el.setAttribute('aria-pressed',view===i))
  $('seek').value=index
  $('seek').setAttribute('aria-valuetext',frame.title)
  $('number').textContent=(index+1)+' / '+frames.length
  $('event').textContent=frame.title
  $('copy').innerHTML=frame.copy
  $('origin').textContent=(live?'Fresh result':'Recording')+' · PostgreSQL '+t.database.version.split(' ')[0]
  const last=index===frames.length-1
  $('advance').textContent=last?'Replay this case':frames[index+1].title.includes('finishes with')?'Reveal final balance':'Next event'
  $('prev').setAttribute('aria-disabled',index===0)
  $('next').setAttribute('aria-disabled',last)
  for (const [i,button] of [...$('chapters').children].entries()) {
    if (i===index) button.setAttribute('aria-current','step')
    else button.removeAttribute('aria-current')
  }
  const prediction=$('guess').value
  const personal={Waiting:'You are waiting. No decision yet.',Pending:'Your change can still roll back.',Paid:'Your recipient has a matching credit.',declined:'You have no success receipt.',Read:'You saw the original balance.'}
  $('response').textContent=following+' · '+people[following]+' · '+(personal[frame.states[following]]||frame.states[following])
  if (last&&prediction) {
    const actual=t.mode==='overwrite'&&!t.rollback?'lost':t.report?
      ['A','B'].filter(id=>t.report.effects.some(e=>e.order_id===id)).join(''):
      ['A','B'].filter(id=>t.outcomes[id].count).join('')
    $('response').textContent+=' · '+(actual===prediction?'Your prediction matches.':'Compare your prediction with the records.')
  }
  if (move&&!reduced.matches&&previous.animate) {
    const animate=(el,steps)=>motion.push(el.animate(steps,{duration:700/Number($('speed').value),easing:'ease-out'}))
    if (view===0 && index<frames.length-1) {
      const who=index<=2?t.order[0]:t.order[1]
      const token=previous.querySelectorAll('.parcel')[who==='A'?0:1]
      const x=who==='A'?268:452
      const direction=who==='A'?-1:1
      animate(token,[{transform:'translate('+(x+direction*90)+'px,173px)',opacity:0},
        {transform:'translate('+x+'px,173px)',opacity:1}])
    }
    const plate=previous.querySelector('.floating')
    if(plate) animate(plate,[{transform:'translate(320px,80px)',opacity:.4},{transform:'translate(320px,44px)',opacity:1}])
    const target=previous.querySelector('.balance,pre')
    if(target) animate(target,[{opacity:.4,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}])
  }
}
function pause() {
  clearInterval(timer)
  timer=null
  $('play').textContent='Play'
  motion.forEach(a=>{if(a.playState==='running')a.pause()})
}
function go(i,move=false) {
  pause()
  index=Math.max(0,Math.min(frames.length-1,i))
  render(move)
}
function play() {
  if (timer) return pause()
  if (index===frames.length-1) go(0)
  motion.forEach(a=>{if(a.playState==='paused')a.play()})
  $('play').textContent='Pause'
  timer=setInterval(()=>{
    if(index===frames.length-1) return pause()
    index++
    render(true)
  },4200/Number($('speed').value))
}
$('play').onclick=play
$('speed').onchange=()=>{if(timer){pause();play()}}
$('prev').onclick=()=>go(index-1)
$('next').onclick=()=>go(index+1,true)
$('advance').onclick=()=>go((index+1)%frames.length,true)
$('seek').oninput=()=>go(Number($('seek').value))
$('follow').onchange=$('guess').onchange=()=>go(index)
document.querySelectorAll('[data-view]').forEach((button,i)=>button.onclick=()=>{view=i;go(index)})
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
reduced.onchange=()=>go(index)

function load(t,fresh=false) {
  trace=t
  live=fresh
  frames=timeline(t)
  $('seek').max=frames.length-1
  $('chapters').replaceChildren(...frames.map((frame,i)=>{
    const button=document.createElement('button')
    button.textContent=i+1
    button.title='Event '+(i+1)
    button.onclick=()=>go(i)
    return button
  }))
  const follow=$('follow').value
  $('follow').replaceChildren()
  for (const [id,name] of Object.entries(names(t.fixture))) opt($('follow'),id,id+' · '+name)
  $('follow').value=follow||'A'
  $('guess').replaceChildren()
  opt($('guess'),'','Who spends? (optional)')
  for(const [id,label] of Object.entries({A:'A only',B:'B only',AB:'Both',lost:'A deduction disappears'})) opt($('guess'),id,label)
  $('help').textContent=(t.sql?'This disposable wallet has no recipient ledger. UPDATE 1 can still hide an overwritten deduction. ':'Open SQL & records at the final event for both sides of each committed payment. ')+
    'Amounts shown in taka use 100 poisha per taka. Change the first writer or ending to load a different recording. A fresh run issues real queries only in the practice database. Start over returns to the opening recording and preserves committed records.'
  go(0)
}
function choose(reset=false) {
  const options=library.filter(t=>combo(t)===$('case').value)
  if(reset) { $('first').value='A'; $('end').value='commit' }
  $('first').disabled=options.every(t=>t.order[0]==='A')
  const canRollback=options.some(t=>t.rollback)
  $('end').disabled=!canRollback
  $('end').options[0].text=canRollback?'Commit':'Preset outcome'
  $('compare').hidden=!canRollback
  $('compare').textContent=$('end').value==='commit'?'Try a rollback':'Try a commit'
  $('message').textContent=''
  load(options.find(t=>t.order[0]===$('first').value&&t.rollback===($('end').value==='rollback')))
}
$('first').onchange=$('end').onchange=()=>choose()
$('case').onchange=()=>{view=0;choose(true)}
$('compare').onclick=()=>{
  $('end').value=trace.rollback?'commit':'rollback'
  choose()
  go(Math.max(0,frames.findIndex(f=>f.outside)))
  $('advance').focus()
}
function cancel() {
  request?.abort()
  request=null
  busy(false)
}
function busy(value) {
  $('case').disabled=value
  $('fresh').textContent=value?'Cancel run':'Run PostgreSQL'
  if (value) $('first').disabled=$('end').disabled=$('compare').disabled=true
  else {
    $('first').disabled=trace.mode==='retry'
    $('end').disabled=$('compare').hidden
    $('compare').disabled=false
  }
}
$('fresh').onclick=async()=>{
  if(request) {cancel();$('message').textContent='Stopped waiting. Allow the server to finish cleanup before retrying.';return}
  pause()
  const controller=request=new AbortController()
  busy(true)
  $('message').textContent='Running a new case. The previous trace stays available below.'
  const timeout=setTimeout(()=>controller.abort(),35000)
  try {
    const {mode,fixture,order,rollback}=trace
    const result=await fetch('/api/run',{method:'POST',signal:controller.signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,fixture,first:order[0],rollback})})
    const data=await result.json()
    if (controller!==request) return
    if(!result.ok) throw new Error(data.error)
    load(data,true)
    $('message').textContent='Run complete. Play the new trace or jump to a numbered event.'
  } catch(error) {
    if(controller===request) $('message').textContent='Run incomplete. '+error.message+'. Check PostgreSQL and retry. The previous trace is unchanged.'
  } finally {
    clearTimeout(timeout)
    if(controller===request){request=null;busy(false)}
  }
}

function settings(open) {
  $('desk').classList.toggle('settingsOpen',open)
  $('configure').setAttribute('aria-expanded',open)
  $('configure').textContent=open?'Hide settings':'Change case or run PostgreSQL'
}
$('configure').onclick=()=>settings(!$('desk').classList.contains('settingsOpen'))
function hideChallenge() {
  $('desk').hidden=false
  $('challenge').hidden=true
  $('mystery').focus()
}
$('back').onclick=hideChallenge
$('reset').onclick=()=>{
  if(!trace) return location.reload()
  cancel()
  hideChallenge()
  $('case').selectedIndex=0
  $('follow').value='A'
  $('speed').value='1'
  $('notes').open=false
  view=0
  choose(true)
  settings(false)
  $($('configure').offsetWidth?'configure':'case').focus()
}
$('mystery').onclick=()=>{
  pause()
  $('desk').hidden=true
  $('challenge').hidden=false
  const choices=['A','B','lost']
  const deck=choices.map(id=>library.find(t=>t.fixture==='counters'&&
    t.mode===(id==='lost'?'overwrite':'ledger')&&!t.rollback&&t.order[0]===(id==='B'?'B':'A')))
  for(let i=2;i>0;i--){const j=Math.floor(Math.random()*(i+1));[deck[i],deck[j]]=[deck[j],deck[i]]}
  $('files').replaceChildren(...deck.map((t,i)=>{
    const box=document.createElement('article')
    const answer=t.sql?'lost':t.order[0]
    box.innerHTML=`<h2>Wallet ${i+1}</h2><b>৳300 left</b>
      <details><summary>Inspect recording</summary>${t.sql?'<pre>'+escape(t.sql)+'</pre>A and B each wrote ৳300. Both committed. No recipient ledger.':records(t.report)}</details>
      <label>What happened?<select><option value="">Choose a history</option><option value="A">Ticket only</option><option value="B">Medicine only</option><option value="lost">Lost deduction</option></select></label>
      <button>Check history</button><p role="status"></p>`
    box.querySelector('button').onclick=()=>{
      box.querySelector('[role=status]').textContent=box.querySelector('select').value===answer?
        answer==='lost'?'Correct. Two writes replaced the same value.':'Correct. Only '+answer+' has a receipt.':
        'Inspect the evidence. Which payment has a matching credit?'
    }
    return box
  }))
  $('mTitle').focus()
}

try {
  library=await (await fetch('./runs.json')).json()
  for (const [key,label] of Object.entries(labels)) opt($('case'),key,label)
  choose(true)
} catch {
  settings(true)
  $('message').textContent='Could not open the recordings. Check runs.json and choose Start over.'
  document.querySelectorAll('button:not(#reset,#theme),input,select').forEach(el=>el.disabled=true)
}
