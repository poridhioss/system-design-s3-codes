import {story} from './story.js'
import {industry} from './industry.js'

const $=id=>document.getElementById(id)
const view=$('view')
const money=n=>'৳'+(n/100).toLocaleString('en-US',{minimumFractionDigits:n%100?2:0})
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
const pages={
 story:['Story','The missing confirmation',story,'Gabtoli  /  Dhaka to Rangpur'],
 slips:['Receipts','Receipt inspector',slips,'Light table  /  Illustrated cases'],
 lab:['Payments','Payment laboratory',lab,'PostgreSQL  /  Your ticket'],
 race:['Concurrency','Concurrent requests',race,'PostgreSQL  /  Independent experiment'],
 time:['Time machine','Time machine',time,'PostgreSQL  /  Your ticket'],
 compare:['Industry','Industry playground',industry,'Simulation  /  No provider calls']
}
document.querySelector('nav').innerHTML=Object.entries(pages).map(([id,[name]])=>`<a href="#${id}">${name}</a>`).join('')
const dark=matchMedia('(prefers-color-scheme: dark)')
function theme(isDark){
 document.documentElement.classList.toggle('dark',isDark)
 $('theme').textContent=isDark?'Light':'Dark'
}
theme(localStorage.theme?localStorage.theme==='dark':dark.matches)
$('theme').onclick=()=>{
 const isDark=!document.documentElement.classList.contains('dark')
 localStorage.theme=isDark?'dark':'light'
 theme(isDark)
}
let cleanup, revision=0, busy=false
let ticket=JSON.parse(sessionStorage.getItem('fare')||'null')
function save(next){
 ticket=next
 if(ticket)sessionStorage.fare=JSON.stringify(next)
 else sessionStorage.removeItem('fare')
}
function render(){
 cleanup?.()
 revision++
 const id=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):'story'
 for(const a of document.querySelectorAll('nav a')){
   if(a.hash==='#'+id)a.setAttribute('aria-current','page')
   else a.removeAttribute('aria-current')
 }
 const [,title,build,tag]=pages[id]
 document.title=title+' | Fare desk'
 $('type').textContent=tag
 $('error').textContent=''
 const h=document.querySelector('h1')
 h.textContent=title
 cleanup=build(view,ticket)
 h.focus({preventScroll:true})
 window.scrollTo(0,0)
}
window.onhashchange=render
$('reset').onclick=()=>{
 if(busy)return
 if(ticket&&!confirm('Start fresh? The database keeps the old records. This tab will forget the ticket and key.'))return
 save(null)
 render()
}
function action(id,fn){
 const el=$(id), rev=revision
 el.onclick=async()=>{
   if(busy)return
   busy=true
   $('reset').disabled=true
   el.setAttribute('aria-busy','true')
   const text=el.textContent
   el.textContent='Working…'
   $('error').textContent=''
   try { await fn() }
   catch(err){
     if(rev===revision){
       $('error').textContent=err.message
       $('error').scrollIntoView({block:'nearest'})
     }
   } finally {
     busy=false
     el.removeAttribute('aria-busy')
     $('reset').disabled=false
     if(el.textContent==='Working…')el.textContent=text
   }
 }
}
async function api(path,body,t=ticket){
 const res=await fetch('/api/'+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(16000),
   headers:{'Content-Type':'application/json',...(t?{'X-Run':t.run,'Idempotency-Key':t.key}:{})},
   body:body?JSON.stringify(body):undefined})
 const data=await res.json()
 if(!res.ok && res.status!==410)throw Error(data.error||'Check the service and try again.')
 return data
}
function slips(){
 const cases=[
 ['One tap, two slips','01','501','Printer reprint. One attempt, one payment. Mina has ৳1,800.'],
 ['A missing reply','02','501','Two attempts recovered the same payment. Mina has ৳1,800.'],
 ['One ticket, two charges','02','502','Two payments each moved ৳1,200. Mina has ৳600.']
 ]
 view.innerHTML=`<p>The printer jammed and two slips came out. Did Mina pay twice? Drag the right slip over the left or use Align.</p>
 <div class="row"><label>Case<select id="case">${cases.map(([name],i)=>`<option value="${i}">${name}</option>`).join('')}</select></label>
 <button class="primary" id="align">Align</button><button id="light" aria-pressed="false">Light on</button></div>
 <div class="desk"><div class="slips"><div class="slip"></div><div class="slip" id="second"></div></div></div>
 <div class="controls"><button id="inspect">Check the ledger</button><a href="#lab">Try a payment →</a></div>
 <output id="result"></output>`
 const paper=(attempt,pay)=>`Rangpur Express<hr>Ticket T-827<br>Fare ৳1,200<br>Attempt ${attempt}<br><b>Payment P${pay}</b>`
 const second=$('second'), desk=view.querySelector('.desk')
 view.querySelector('.slip').innerHTML=paper('01','501')
 const pair=document.createElement('div')
 pair.id='pair'
 second.parentNode.append(pair)
 let aligned=false
 function light(on){
   desk.classList.toggle('lit',on)
   $('light').setAttribute('aria-pressed',on)
   $('light').textContent=on?'Light off':'Light on'
 }
 function align(on){
   aligned=on
   second.style.left=on?'1%':'53%'
   $('align').textContent=on?'Separate':'Align'
   light(on)
   const [,attempt,pay]=cases[$('case').value]
   pair.hidden=!on
   pair.innerHTML=`Attempts<strong>01 / ${attempt}</strong>Payments<strong>P501 / P${pay}</strong>${pay==='501'?'Same payment':'Different payments'}`
   $('result').textContent=on?(pay!=='501'?'Payment references differ.':attempt==='02'?'Same payment, different attempts.':'Every reference matches.')+' Check the ledger to count debits.':''
 }
 $('case').onchange=()=>{
   const [,attempt,pay]=cases[$('case').value]
   second.innerHTML=paper(attempt,pay)
   second.classList.toggle('different',pay!=='501')
   align(false)
 }
 $('case').onchange()
 $('align').onclick=()=>align(!aligned)
 $('light').onclick=()=>light(!desk.classList.contains('lit'))
 second.onpointerdown=e=>second.setPointerCapture(e.pointerId)
 second.onpointermove=e=>{
   if(!second.hasPointerCapture(e.pointerId))return
   const box=second.parentNode.getBoundingClientRect()
   second.style.left=Math.max(1,Math.min(53,(e.clientX-box.x)*100/box.width-23))+'%'
 }
 second.onpointerup=second.onpointercancel=()=>align(parseFloat(second.style.left)<27)
 $('inspect').onclick=()=>{
   const [, ,pay,answer]=cases[$('case').value]
   $('result').innerHTML=`<b>${answer}</b><br>J901 · P501 · Debit ৳1,200${pay==='502'?'<br>J902 · P502 · Debit ৳1,200':''}`
 }
}
function summary(t){
 return `<p><b>${escape(t.name)}</b> · Rangpur Express · ${t.recipient} · ${money(t.amount)}</p>
 <details><summary>Order and request key</summary><div class="wrap">Order ${t.order}<br>Key ${escape(t.key)}<br>The server uses Mina’s fictional account.</div></details>`
}
function stats(data){
 const balance=data.accounts.find(a=>a.id==='MINA').balance
 return `<div class="stats">${Object.entries({'Mina has':money(balance),'Requests seen':data.attempts,Receipts:data.receipts,'Fare journals':data.fares,'Saved replies':data.bodies}).map(([k,v])=>`<div>${k}<b>${v}</b></div>`).join('')}</div>`
}
async function evidence(t,el,message){
 el.textContent=message
 const [data,history]=await Promise.all([api('evidence',null,t),api('history/MINA',null,t)])
 el.innerHTML=`<b>${message}</b>${stats(data)}<small>Requests count arrivals at the service. One click can reach the service more than once.</small><details><summary>Check both merchants and Mina’s history</summary>
 ${data.accounts.filter(a=>a.id.startsWith('OP')).map(a=>a.id+' · '+money(a.balance)).join('<br>')}<hr>
 ${history.page.map(row=>`${row.payment} · ${row.side==='D'?'Debit':'Credit'} ${money(row.amount)}<br><small class="wrap">Journal ${row.journal}</small>`).join('')}</details>`
}
function key(){
 const bytes=crypto.getRandomValues(new Uint8Array(16))
 return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')
}
function lab(){
 if(!ticket){
   view.innerHTML=`<p>Start with ৳3,000 in Mina’s account. Choose a fare and save the ticket before you pay.</p>
   <div class="panel"><div class="row">
   <label>Passenger<input id="name" maxlength="32" value="Mina"></label>
   <label>Fare in taka<input inputmode="decimal" id="amount" value="1200"></label>
   <label>Rangpur Express<select id="merchant"><option>OP-1042</option><option>OP-1402</option></select></label></div>
   <label>Request key<input id="key" maxlength="64" value="${key()}"></label>
   <p class="muted">Keep this key for every attempt at the same payment.</p>
   <button class="primary" id="prepare">Save ticket</button></div>`
   action('prepare',async()=>{
     const raw=$('amount').value.trim(), name=$('name').value.trim(), key=$('key').value.trim(), recipient=$('merchant').value
     if(!/^\d{1,4}(\.\d{1,2})?$/.test(raw))throw Error('Enter taka with up to two decimal places.')
     const [whole,part='']=raw.split('.'),amount=Number(whole)*100+Number(part.padEnd(2,'0'))
     if(amount<1||amount>300000||!name||!/^[\w-]{1,64}$/.test(key))throw Error('Check the name, fare (৳0.01 to ৳3,000) and key (letters, digits, underscore or hyphen).')
     const t={...await api('runs',{}),key,name,recipient,amount}
     if(amount!==120000||recipient!=='OP-1042')Object.assign(t,await api('orders',{amount,recipient,currency:'BDT'},t))
     save(t)
     if(location.hash==='#lab')render()
   })
   return
 }
 const t=ticket
 view.innerHTML=summary(t)+`<p>Pay once or drop the first reply. Try the same key again and count the fare journals.</p>
 <div class="controls"><button class="primary" id="submit">${t.sent?'Retry payment':'Pay '+money(t.amount)}</button>
 <button id="drop">Pay and lose reply</button><button id="check">Check receipt</button></div>
 <output id="result"></output>
 <details><summary>Change the terms or use a new key</summary>
 <p>The other account has the same merchant name. A new key can charge the original order again.</p>
 <div class="controls"><button id="swap">Try other merchant</button><button id="change">Change fare by ৳0.01</button>
 <button id="newKey">Try a second key</button></div></details>
 <div class="controls"><a href="#race">Race two attempts →</a><a href="#time">Age the receipt →</a></div>`
 const out=$('result')
 for(const id of ['submit','drop','check','swap','change','newKey'])action(id,async()=>{
   const changed=['swap','change'].includes(id)
   if((changed||id==='newKey') && !t.sent)throw Error('Pay the original fare first.')
   let order=t.order
   if(changed||id==='newKey'){
     const prior=await api('receipt',null,t)
     if(!prior.payment&&!prior.receipt)throw Error('Check the original receipt first.')
   }
   if(changed)({order}=await api('orders',{amount:t.amount+(id==='change'?(t.amount===300000?-1:1):0),
     recipient:id==='swap'?(t.recipient==='OP-1042'?'OP-1402':'OP-1042'):t.recipient,currency:'BDT'},t))
   if(id==='newKey'){
     if(!confirm('This can charge the ticket again. Send the second key?'))return
     t.extra ||= key()
     save(t)
   }
   const target=id==='newKey'?{...t,key:t.extra}:t
   const read=id==='check'
   if(!read){
     t.sent=true
     save(t)
     if(out.isConnected) $('submit').textContent='Retry payment'
   }
   let message
   try{
     const data=await api(read?'receipt':id==='drop'?'experiments/lost-reply':'payments',
       read?null:{order,confirm:true},target)
     message=data.receipt?`${data.receipt.payment} · ${read?'Found':data.state==='created'?'Paid':'Original receipt returned'} · ${money(data.receipt.amount)} · ${data.receipt.recipient}`:
       'Reply expired. Payment '+data.payment+' is still recorded.'
   }catch(err){
     if(err instanceof TypeError||err.name==='TimeoutError'){
       out.textContent='No reply reached you. Check the original receipt before trying again.'
       return
     }
     message=err.message
   }
   await evidence(t,out,escape(message))
   if(out.isConnected){
     if(target.extra && id==='newKey'){
       const note=document.createElement('small')
       note.textContent='Second key: '+target.extra+'. Check receipt always checks your original key.'
       note.className='wrap'
       out.append(note)
     }
     out.scrollIntoView({block:'nearest'})
   }
 })
}
function race(){
 view.innerHTML=`<p>Two attempts use the same key. A claims it first. Choose how the race ends, then check whether PostgreSQL saw B waiting.</p>
 <div class="row"><label>Experiment<select id="ending"><option value="commit">A commits</option><option value="rollback">A rolls back</option><option value="changed">B changes merchant</option><option value="timeout">B stops waiting</option></select></label>
 <button class="primary" id="run">Run race</button></div>
 <div class="split"><article><h2>Request A</h2><div id="a">Claims the key</div></article>
 <article><h2>Request B</h2><div id="b">Tries the same key</div></article></div>
 <p class="muted">Each run starts a separate ৳1,200 experiment. Your saved ticket stays untouched.</p>
 <output id="result"></output><button hidden id="replay">Replay trace</button>`
 const out=$('result'),a=$('a'),b=$('b'),again=$('replay'),select=$('ending')
 let timer
 action('run',async()=>{
   clearTimeout(timer)
   again.hidden=true
   const label=select.selectedOptions[0].text
   a.textContent=b.textContent='Running…'
   out.textContent=''
   let data
   try { data=await api('race',{ending:select.value}) }
   catch(err){ a.textContent=b.textContent='No verified result';throw err }
   if(!out.isConnected)return
   function end(){
     const answer=item=>item.error||item.receipt.payment+' · '+item.state
     a.textContent=answer(data.results[0])
     b.textContent=answer(data.results[1])
     out.innerHTML=`<b>${label}. ${data.trace[1]}.</b><br>Session A ${data.writer} · Session B ${data.waiter}${stats(data.evidence)}`
     again.hidden=false
   }
   end()
   again.onclick=()=>{
     clearTimeout(timer)
     a.textContent=data.trace[0]
     b.textContent=data.trace[1]
     out.textContent='Recorded trace. No new payment is being sent.'
     timer=setTimeout(end,1800)
   }
 })
 return ()=>clearTimeout(timer)
}
function time(){
 if(!ticket?.sent){
   view.innerHTML='<p>Pay a fare in the laboratory first. Then you can advance the clock and test the same key.</p><a href="#lab">Open the payment laboratory →</a>'
   return
 }
 const t=ticket
 view.innerHTML=summary(t)+`<p>The lab keeps the full reply for 24 exercise hours. Advance the clock, then check which records survive. Time only moves forward.</p>
 <div class="row"><label>Hours to add<input id="hours" type="number" min="0" max="1440" value="23"></label>
 <button id="advance" class="primary">Advance clock</button><button id="read">Check now</button></div>
 <output id="result"></output><a href="#lab">Retry the same payment →</a>
 <details><summary>What if all key records disappeared?</summary><p>Simulation only. Suppose one payment succeeded and the service later forgot the key. The original journal survives.</p>
 <button id="forget">Simulate a late retry</button><output id="forgotten"></output></details>`
 $('forget').onclick=()=>{
   const balance=300000-t.amount
   $('forgotten').textContent='No key match. '+(balance>=t.amount
    ? 'A second payment could leave Mina with '+money(balance-t.amount)+' instead of '+money(balance)+'.'
    : 'Mina has '+money(balance)+'. The balance check would refuse another '+money(t.amount)+' debit.')+
     ' The real exercise still remembers the key. No records changed.'
 }
 const out=$('result'),hours=$('hours')
 for(const id of ['advance','read'])action(id,async()=>{
   await api('receipt',null,t)
   if(id==='advance'){
     await api('clock',{hours:hours.valueAsNumber},t)
     hours.value=1
   }
   const result=await api('receipt',null,t), data=await api('evidence',null,t)
   out.innerHTML=`<b>Hour ${data.hours} · ${result.receipt?'Full receipt available':'Reply expired. The key still points to '+result.payment+'.'}</b>
   <progress aria-label="Hours toward expiry" max="24" value="${Math.min(24,data.hours)}"></progress>${stats(data)}`
 })
}
render()
