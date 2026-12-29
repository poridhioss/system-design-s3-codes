import {showFrame} from './branch.js'
import {money,step,balance,balances,amounts,receiptRows,journal,facts,memory,reader,recoveryTraces,replicationTraces,rebuild,proof} from './evidence.js'

const $=id=>document.getElementById(id)
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const questions={
  memory:['How does a database remember?','reader','Check the reader'],
  reader:['How does a database reader know?','rebuild','Rebuild the balance'],
  rebuild:['How does a payment system recover its financial state?','proof','Test the evidence'],
  proof:['How do we prove that recovery was successful?','case','Investigate a new case']
}
const cases={mina:'Mina at the branch',rollback:'Before commit','lost-reply':'Missing reply',
  opposite:'Opposite transfers',disjoint:'Two independent writers',fee:'Ticket with a fee'}
const faults={none:'Original evidence',display:'Incorrect display',redirect:'Wrong recipient',
  omit:'Omit both transfers',unknown:'Omit both, hide originals'}
const options=items=>Object.entries(items).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')
$('scenario').innerHTML=options(cases)

function theme(dark) {
  document.documentElement.dataset.theme=dark?'dark':'light'
  $('theme').ariaLabel='Use '+(dark?'light':'dark')+' theme'
  $('theme').innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${dark?
    '<circle cx="12" cy="12" r="5"/><path d="M12 0v4m0 16v4M0 12h4m16 0h4M3 3l3 3m12 12 3 3M3 21l3-3M18 6l3-3"/>':
    '<path d="M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z"/>'}</svg>`
}
let preference
try { preference=localStorage.getItem('reel-theme') } catch {}
theme(preference?preference==='dark':matchMedia('(prefers-color-scheme:dark)').matches)
$('theme').onclick=()=>{
  theme(document.documentElement.dataset.theme!=='dark')
  try {localStorage.setItem('reel-theme',document.documentElement.dataset.theme)} catch {}
}

let cue=0, cinema, winding
function pauseStory() {
  clearInterval(cinema)
  cinema=null
  $('scene').classList.remove('playing')
  $('playStory').textContent=cue===3?'Replay':'Play'
}
function frame(n,manual=true) {
  cue=n
  if (manual || n===3) pauseStory()
  $('sceneStep').value=n
  $('backStory').disabled=!n
  $('nextStory').disabled=n===3
  showFrame(n)
}
$('playStory').onclick=()=>{
  if (cinema) return pauseStory()
  if (cue===3) frame(0)
  $('scene').classList.add('playing')
  $('playStory').textContent='Pause'
  cinema=setInterval(()=>frame(cue+1,false),4200)
}
$('backStory').onclick=()=>frame(cue-1)
$('nextStory').onclick=()=>frame(cue+1)
$('sceneStep').oninput=e=>frame(+e.target.value)
document.addEventListener('visibilitychange',()=>{if(document.hidden){pauseStory();pause()}})
reduced.onchange=()=>{if(reduced.matches){pauseStory();pause()}}

let view, catalog, record, ticket, at, seen, base, fault, loading, auditID=0
const endpoint=id=>'/api/runs/'+id
async function request(url,body,signal) {
  const response=await fetch(url,{signal:AbortSignal.any([signal??new AbortController().signal,AbortSignal.timeout(65000)]),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  if (!response.ok) throw Error((await response.json()).error || 'The server could not return the records.')
  return response.json()
}
function problem(message,retry) {
  $('error').hidden=false
  $('error').querySelector('span').textContent=message
  $('retry').hidden=!retry
  $('retry').onclick=retry||null
}
function busy(yes) {
  $('fresh').disabled=yes||!record
  $('reset').disabled=yes||!record
  $('scenario').disabled=yes
  $('cancel').hidden=!yes || view==='case'
  $('network').textContent=yes?'Loading evidence…':''
  $('investigation').hidden=yes || !record
  $('export').hidden=yes || !record
  $('saved').disabled=yes
}
function cancel() {
  if (!loading) return
  loading.abort()
  loading=null
  $('scenario').value=record?.scenario||'mina'
  busy(false)
}
$('cancel').onclick=()=>{
  cancel()
  if(record) {
    render()
    $('network').textContent='Request cancelled. A live run may already have committed. Your previous history is still selected.'
    $('scenario').focus()
  } else problem('Loading cancelled.',()=>load())
}
async function load(scenario='mina',live=false) {
  pause()
  cancel()
  auditID++
  const controller=loading=new AbortController()
  const signal=controller.signal
  $('error').hidden=true
  busy(true)
  try {
    const index=catalog||await request('/api/cases',null,signal)
    signal.throwIfAborted()
    catalog=index
    const id=live?(await request('/api/runs',{scenario},signal)).run:index.saved[scenario]
    signal.throwIfAborted()
    const result=await request(endpoint(id)+'/export',null,signal)
    signal.throwIfAborted()
    loading=null
    if (view==='case') {
      ticket=result
      busy(false)
      challenge()
      return
    }
    record=result
    busy(false)
    $('scenario').value=scenario
    $('export').href=endpoint(id)+'/export'
    $('export').download=scenario+'-'+id+'.json'
    $('saved').hidden=!live
    $('notice').textContent=live?'Live PostgreSQL · Export before switching histories, eviction or restart. Reset keeps this run.':
      'A new live run writes a separate test history to PostgreSQL. Replay and reset only change your view.'
    reset()
    $('question').focus({preventScroll:true})
  } catch (e) {
    if (controller!==loading) return
    cancel()
    if(record && view!=='case') render()
    // Never automatically retry a write when the response might have been lost.
    problem(e.message+(live?' The database may have committed. A new run always uses a separate history.':''),live?null:()=>load(scenario))
  }
}
$('fresh').onclick=()=>load($('scenario').value,true)
$('saved').onclick=()=>load(record.scenario)
$('scenario').onchange=e=>load(e.target.value)
$('reset').onclick=()=>{reset(true);$('network').textContent='View reset to opening. The history is unchanged.'}
function reset(start=false) {
  pause()
  const list=record.observations
  at=start?0:list.length-1
  seen=base=start?0:list.length-2
  // The lost reply case includes a final expiry observation after the payment.
  if(record.scenario==='lost-reply'&&!start) seen=base=1
  fault='none'
  $('facts').open=false
  $('cutoff').max=list.length-1
  $('positions').innerHTML=list.map((o,i)=>`<button data-position="${i}">${step(o)}</button>`).join('')
  mount()
}

function pause() {
  clearInterval(winding)
  winding=null
  $('play').textContent='Play'
}
function seek(n,manual=true) {
  if (manual || n===record.observations.length-1) pause()
  at=n
  fault='none'
  $('network').textContent=''
  render()
}
$('play').onclick=()=>{
  if(winding) return pause()
  if(at===record.observations.length-1) seek(0)
  $('play').textContent='Pause'
  winding=setInterval(()=>seek(at+1,false),3200)
}
$('positions').onclick=e=>{if(e.target.matches('button')) seek(+e.target.dataset.position)}
$('prev').onclick=()=>seek(at-1)
$('next').onclick=()=>seek(at+1)
$('cutoff').oninput=e=>seek(+e.target.value)

function mount() {
  const [title,next,action]=questions[view]
  $('question').textContent=title
  $('dimension').textContent='Dimension '+(Object.keys(questions).indexOf(view)+1)+' of 4'
  $('forward').href='#'+next
  $('forward').textContent=action+' →'
  $('tools').innerHTML={
    memory:'<button id="before">Compare a rollback</button>',
    reader:'<label>Simulated reader <select id="readerPosition"></select></label><button id="catch">Catch up</button>',
    rebuild:'<label>Trusted base <select id="base"></select></label><button id="again">Rebuild again</button>',
    proof:'<label>Simulated copy <select id="fault"></select></label><button id="separate"></button>'
  }[view]
  const runs=catalog.recordings.runs
  if(view==='memory') {
    const back=record.scenario!=='mina'
    $('before').textContent=back?'Open saved Mina case':'Open saved rollback case'
    $('before').onclick=()=>load(back?'mina':'rollback')
    $('extra').innerHTML=recoveryTraces(runs)
  } else if(view==='reader') {
    $('readerPosition').onchange=e=>{pause();seen=+e.target.value;render()}
    $('catch').onclick=()=>{pause();seen=at;render()}
    $('extra').innerHTML=replicationTraces(runs)
  } else if(view==='rebuild') {
    $('base').onchange=e=>{pause();base=+e.target.value;render()}
    $('again').onclick=()=>{pause();render(true)}
    $('extra').innerHTML='<p>The trusted base holds balances and the journal IDs already counted. A database checkpoint serves a different purpose. It tells PostgreSQL where to start recovery.</p>'
  } else {
    $('fault').onchange=e=>{pause();fault=e.target.value;render()}
    const opposite=record.scenario!=='opposite'
    $('separate').textContent=opposite?'Open saved opposite transfers':'Open saved Mina case'
    $('separate').onclick=()=>load(opposite?'opposite':'mina')
    $('extra').innerHTML='<p id="hint"></p>'
  }
  mountExercises()
  render()
}
function render(repeat=false) {
  const seq=++auditID
  $('error').hidden=true
  const r=record,list=r.observations,o=list[at]
  $('origin').textContent=r.source
  $('run').textContent=r.run.slice(0,8)
  $('instrumentLabel').textContent='Mina at cutoff'
  $('amount').textContent=money(balance(o))
  $('reading').textContent='Sister '+money(balance(o,'SISTER'))
  $('stepName').textContent=step(o)
  $('counter').textContent=(at+1)+' / '+list.length
  $('cutoff').value=at
  $('cutoff').setAttribute('aria-valuetext',step(o))
  $('prev').disabled=!at
  $('next').disabled=at===list.length-1
  document.querySelector('.deck').style.setProperty('--turn',at*159+'deg')
  Array.from($('positions').children).forEach((item,i)=>item.setAttribute('aria-pressed',i===at))
  $('source').innerHTML=facts(o,r.details)
  // Show only possible stops while rewinding. Restore the chosen positions on return.
  const checkpoint=list[Math.min(base,at)]
  const cursor=Math.min(seen,at)
  const choices=options(list.slice(0,at+1).map(step))
  if(view==='memory') {
    const guess=$('guess').selectedIndex
    $('result').innerHTML=memory(r,o,guess)
  } else if(view==='reader') {
    $('readerPosition').innerHTML=choices
    $('readerPosition').value=cursor
    $('result').innerHTML=reader(r,o,list[cursor])
  } else {
    let test='none'
    if(view==='rebuild') {
      $('base').innerHTML=choices
      $('base').value=Math.min(base,at)
    } else {
      const eligible=['posted','expired'].includes(o.step)?['display','redirect']:
        o.fixture==='opposite'&&o.step==='both'?['omit','unknown']:[]
      $('fault').innerHTML=options(Object.fromEntries(['none',...eligible].map(k=>[k,faults[k]])))
      $('fault').value=fault
      $('fault').disabled=!eligible.length
      $('hint').textContent=eligible.length?'The simulation changes an inspection copy only. The reel always shows the original source.':
        'Choose Transfer in Mina’s case or Both payments in the opposite case to change the inspection copy.'
      test=fault
    }
    $('result').textContent='Checking the selected evidence…'
    request(endpoint(r.run)+'/audit',{base:checkpoint.step,target:o.step,fault:test}).then(a=>{
      if(seq!==auditID) return
      $('result').innerHTML=view==='rebuild'?rebuild(r,o,checkpoint,a,repeat):proof(o,a)
    }).catch(e=>{
      if(seq!==auditID) return
      pause()
      $('result').textContent='No conclusion available. '+e.message
      problem(e.message,()=>render())
    })
  }
}


const clues=new Set()
function challenge(){
  document.querySelectorAll('[data-clue],#judge').forEach(b=>b.disabled=!ticket)
  if(!ticket) return
  const [opening,final]=ticket.observations
  const t=final.orders[0]
  const evidence={
    balances:'<h2>Account balances</h2>'+amounts({Before:balances(opening),After:balances(final)}),
    book:'<h2>Payment journal</h2>'+final.journals.filter(j=>j.payment!=='OPEN').map(j=>journal(final,j)).join(''),
    slips:`<h2>Original records</h2><p>Order ${t.order_id} authorized ${money(t.amount)} including a ${money(t.fee)} fee.</p>`+receiptRows(final)
  }
  document.querySelectorAll('[data-clue]').forEach(b=>{
    b.setAttribute('aria-pressed',clues.has(b.dataset.clue))
    b.onclick=()=>{
      const key=b.dataset.clue
      if(clues.has(key)) clues.delete(key)
      else clues.add(key)
      $('feedback').textContent=''
      challenge()
    }
  })
  $('clues').innerHTML=[...clues].map(k=>evidence[k]).join('')
}
$('verdict').onchange=()=>{$('feedback').textContent=''}
$('judge').onclick=()=>{
  const verdict=$('verdict').value
  $('feedback').textContent=!verdict?'Choose a finding first.':
    !clues.has('book')||!clues.has('slips')?'The evidence you opened cannot yet establish both the agreed terms and where the money went.':
    verdict==='covered'?'The journal credits ৳695 to Ticket and ৳5 to Fee. The order authorized that split. The receipt identifies the same payment. Mina owes nothing more.':
    'Compare the two credits with the terms Mina approved. Which amount was the ticket counter meant to receive?'
}
$('clear').onclick=()=>{
  clues.clear()
  $('verdict').value=''
  $('feedback').textContent=''
  challenge()
}
function navigate(initial=false) {
  const hash=location.hash.slice(1)
  const target=Object.hasOwn(questions,hash)||hash==='case'?hash:'story'
  cancel()
  pause()
  pauseStory()
  auditID++
  view=target
  document.querySelectorAll('nav a').forEach(a=>{
    if(a.hash==='#'+view) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  })
  $('story').hidden=view!=='story'
  $('desk').hidden=!Object.hasOwn(questions,view)
  $('challenge').hidden=view!=='case'
  $('network').textContent=''
  $('error').hidden=true
  const status=view==='case'?$('caseStatus'):$('loadStatus')
  status.append($('network'),$('error'))
  if(view==='story') {
    frame(0)
    if(initial&&!reduced.matches) $('playStory').click()
  } else if(view==='case') {
    challenge()
    if(!ticket) load('fee')
  } else if(!record) load()
  else mount()
  if(!initial) {
    const heading=view==='case'?document.querySelector('#challenge h1'):view==='story'?document.querySelector('.opening h1'):$('question')
    heading.tabIndex=-1
    heading.focus({preventScroll:true})
  }
  window.scrollTo(0,0)
}
window.addEventListener('hashchange',()=>navigate())


// These exercises use independent assumptions. No record or API call enters the model.
function mountExercises(){
  if(view==='memory') return
  const panel=document.createElement('div')
  panel.className='models'
  panel.innerHTML='<p class="place">Hypothetical workload</p><small>Change the assumptions here. Your selected history stays intact.</small>'
  $('extra').append(panel)
  function exercise(id,title,body,draw){
    const box=document.createElement('details')
    box.id=id
    box.innerHTML=`<summary>${title}</summary><form>${body}
      <div class="estimate" role="status"></div><button type="reset">Reset exercise</button></form>`
    panel.append(box)
    const form=box.querySelector('form')
    const update=()=>{
      for(const input of form.querySelectorAll('input[type=range]')){
        input.previousElementSibling.textContent=num(input.value)
      }
      draw(Object.fromEntries(new FormData(form)),form.querySelector('.estimate'),form)
    }
    form.oninput=update
    form.onreset=()=>setTimeout(update,0)
    form.onsubmit=e=>e.preventDefault()
    box.ontoggle=()=>{if(box.open) pause()}
    update()
  }
  const num=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:1})
  const range=(name,label,value,max,step=1,min=0)=>`<label>${label}<b></b>
    <input type="range" name="${name}" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${value}"></label>`
  const meter=(title,value,max,unit)=>`<div class="row">${title}<b>${num(value)} ${unit}</b></div>
    <div class="track" aria-hidden="true"><i style="width:${100*value/max}%"></i></div>`
  const duration=(work,rate)=>rate>0?num(Math.ceil(work/rate))+' s':'Cannot catch up'
  if(view==='reader'){
    exercise('backlog','Can the standby catch up?',
      `<p>The standby receives WAL as fast as the primary generates it. Try 60 MiB/s of replay. How much time would stopping writes save?</p>`+
      range('initial','Starting backlog (MiB)',4800,9600,100)+
      range('incoming','WAL arriving (MiB/s)',40,100)+range('speed','Replay capacity (MiB/s)',32,100)+
      `<label><input type="checkbox" name="stop"> Pause new writes</label>
      <div class="scope"></div>`+range('time','Seconds elapsed',60,600,5)+
      '<small>Move time to inspect the queue. Each rate applies from the start. Equal amounts of WAL take equal work here.</small>',
      ({initial,speed,stop,time},out,form)=>{
        const rate=stop?0:+form.elements.incoming.value, spare=speed-rate
        const waiting=Math.max(0,initial-spare*time)
        form.elements.incoming.disabled=!!stop
        form.elements.time.setAttribute('aria-valuetext',time+' seconds, '+num(waiting)+' MiB waiting')
        const start=+initial
        const peak=Math.max(1,start,start-spare*600)
        const x=10+time*.5, y=w=>90-78*w/peak
        const end=spare>0?Math.min(600,start/spare):600
        form.querySelector('.scope').innerHTML=`<div class="row">WAL waiting at ${time} s<b>${num(waiting)} MiB</b></div>
          <svg aria-hidden="true" viewBox="0 0 320 112">
          <path d="M10 12H310M10 51H310M10 90H310" stroke="currentColor" opacity=".25"/>
          <path d="M10 ${y(start)} L${10+end*.5} ${y(Math.max(0,start-end*spare))} H310" fill="none" stroke="#ffcb69" stroke-width="3"/>
          <path d="M${x} 6V94" stroke="currentColor" stroke-dasharray="3 3"/>
          <circle cx="${x}" cy="${y(waiting)}" r="5" fill="currentColor"/>
          <text x="10" y="106">0 s</text><text x="310" y="106" text-anchor="end">600 s</text></svg>`
        out.innerHTML=`<strong>${spare<0?'Queue grows by '+(-spare)+' MiB/s':!start?'Already caught up':!spare?'Cannot catch up':duration(start,spare)+' to clear the starting queue'}</strong>
          <p>${spare>0?`New WAL uses ${rate} MiB/s. That leaves ${spare} MiB/s for older records.`:
            spare===0?'New WAL uses all the replay capacity. The queue stays the same size.':
            `The standby receives ${rate} MiB each second. It can apply only ${speed} MiB.`} A receipt can appear before the entire queue clears.</p>`
      })
    exercise('fallback','Can the primary take the extra reads?',
      '<p>The standby cannot yet show recent payments. How many inquiries can you move without using capacity reserved for checkout?</p>'+
      range('reads','Inquiries per second',10000,30000,500)+range('share','Need fresh data (%)',15,100)+
      range('room','Spare reads per second',1000,5000,100)+
      '<div class="scope"></div><small>Assume similar query costs and a fixed budget for extra reads.</small>',
      ({reads,share,room},out,form)=>{
        const need=reads*share/100, excess=Math.max(0,need-room), max=Math.max(1,need,+room)
        form.querySelector('.scope').innerHTML=meter('Fresh inquiries',need,max,'/s')+meter('Spare capacity',room,max,'/s')
        out.innerHTML=`<strong>${num(excess)} inquiries/s beyond budget</strong><p>${excess?
          `Route at most ${num(room)} extra reads each second. Leave the rest unresolved until a fresh view is available. A new payment request with a different reference could send money twice.`:
          'The fresh inquiries fit. Check payment latency as traffic changes.'} Older statements can use a clearly marked cutoff.</p>`
      })
  }
  if(view==='rebuild'){
    exercise('budget','Can the display reopen in three minutes?',
      `<p>A worker can fetch just the entries after a verified checkpoint. The lab audit also checks earlier history. Its benchmark cannot supply this rate.</p>
      <label>Checkpoint<select name="work"><option value="2400000">Opening · 2,400,000 left</option>
      <option value="1200000" selected>Midday · 1,200,000 left</option><option value="300000">Latest · 300,000 left</option></select></label>`+
      range('capacity','Entries processed per second',20000,50000,1000,1000)+range('arrivals','New entries per second',15000,40000,1000)+
      '<div class="scope"></div><small>Loading and checks use 30 seconds. The count starts after loading. Both estimates round up to whole seconds.</small>',
      ({work,capacity,arrivals},out,form)=>{
        const net=capacity-arrivals, target=Math.ceil(work/150)+Number(arrivals)
        form.querySelector('.scope').innerHTML=`<div class="row">Processing budget<b>150 s</b></div>
          <div class="row">Fixed statement<b>${duration(work,capacity)}</b></div>
          <div class="row">Live display<b>${duration(work,net)}</b></div>`
        out.innerHTML=`<strong>${capacity>=target?'Both fit':capacity*150>=work?'Only the statement fits':'Neither fits'}</strong>
          <p>The statement stops at its cutoff. The display must also apply ${num(arrivals)} new entries each second. It needs ${num(target)} entries/s in total. Keep tracking writes during final checks.</p>`
      })
  }
  if(view==='proof') reopening(exercise)
}

function reopening(exercise){
  const decisions=[
    ['Historical statement','Show a verified, dated balance','Call the old balance current',
      'A verified past cutoff answers a historical question. It cannot establish the current balance.'],
    ['Recent receipt','Read a fresh standby snapshot','Limit fresh primary reads',
      'Receipt checks need a view that includes the commit.'],
    ['New payment','Authorize from the report','Check funds inside the write',
      'Protect the balance from competing writers until the debit commits. A report cannot reserve funds.'],
    ['Heavy reporting','Defer the next large report','Start another full scan now',
      'Keep spare capacity for recovery. Check for replay conflicts before blaming the existing report.'],
    ['Writer','Promote the standby now','Keep the healthy primary',
      'The writer is healthy. Promotion would require isolating it and verifying the replacement history.']
  ]
  exercise('reopen','Which services can stay open?',
    `<p>The primary accepts payments and has room for a few receipt checks. The only standby has received the commit on the same history. A long report still shows the old balance.</p>
    <label>Standby evidence<select name="stage"><option value="behind">Replay is behind the commit</option>
    <option value="ready">Replay reached the commit</option></select></label>
    <p>Protect payment capacity. Use the standby for current reads as soon as it can answer them. Change the evidence after your first review.</p>`+
    decisions.map(([label,a,b],i)=>`<label>${label}<select name="choice${i}"><option value="">Choose an action</option>
      <option value="a">${a}</option><option value="b">${b}</option></select></label><p class="advice" hidden></p>`).join('')+
    '<button class="primary" type="submit">Review decisions</button>',
    (values,out,form)=>{
      const notes=form.querySelectorAll('.advice')
      notes.forEach(n=>n.hidden=true)
      out.textContent=''
      form.onsubmit=e=>{
        e.preventDefault()
        const ready=values.stage==='ready'
        const choices=['a',ready?'a':'b','b','a','b']
        let count=0
        notes.forEach((note,i)=>{
          const chosen=values['choice'+i]
          const ok=chosen===choices[i]
          if(ok) count++
          note.hidden=false
          note.textContent=!chosen?'Choose an action.':(ok?'Fits. ':'Reconsider. ')+(i!==1?decisions[i][3]:
            ready?'A fresh standby snapshot can now see the commit. The running report can keep its earlier snapshot. A primary read would still work but uses scarce capacity.':
            'The standby still needs to apply the commit. Limit primary queries and leave excess requests unresolved.')
        })
        out.textContent=`${count} of 5 choices fit this policy. `+(ready?'Which decision depended on replay?':'Change the standby evidence and review the same choices again.')
      }
    })
}
navigate(true)
