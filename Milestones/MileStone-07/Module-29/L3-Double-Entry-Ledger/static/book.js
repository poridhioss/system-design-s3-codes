import {pause} from './story.js'
const $=id=>document.getElementById(id)
const theme=matchMedia('(prefers-color-scheme: dark)')
function paint(){
  const choice=$('theme').value
  document.documentElement.toggleAttribute('data-dark',choice==='Dark'||choice==='System'&&theme.matches)
  try {localStorage.khataTheme=choice} catch {}
}
try {$('theme').value=localStorage.khataTheme||'System'} catch {}
$('theme').onchange=theme.onchange=paint
paint()
const chapters={
  complete:['Complete the entry','Mina’s ticket names OP-1042. Choose that account and enter the missing credit for her ৳1,200 fare.','PAY-30000'],
  investigate:['Would you approve this?','Both merchants trade as Rangpur Express. Compare the proposed credit with Mina’s instruction.','CHECK'],
  split:['Where did the fee go?','Mina agreed to pay ৳1,200 in total, including a ৳20 fee. Divide the credit between the operator and the provider.','SPLIT'],
  transfer:['Your own transfer','Mina starts with ৳2,000 in a fresh case. Choose a fictional merchant, total and optional fee. Nothing posts until you confirm.']
}
const ids=['OP-1042','OP-1402']
for(const select of ['recipient','merchant']){
  if(select==='recipient')$(select).add(new Option('Choose an account',''))
  for(const id of ids)$(select).add(new Option(id,id))
}
const money=n=>'৳'+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
const decimal=n=>Math.floor(n/100)+'.'+String(n%100).padStart(2,'0')
function read(id){
  const value=$(id).value.trim()
  if(!/^\d{1,4}(\.\d{1,2})?$/.test(value))throw Error('Enter taka with up to two decimal places.')
  const [whole,fraction='']=value.split('.')
  return Number(whole)*100+Number(fraction.padEnd(2,'0'))
}
let mode,state,busy=false,epoch=0
const cases={}
try {Object.assign(cases,JSON.parse(sessionStorage.khataCases||'{}'))} catch {}
function save(){
  try {sessionStorage.khataCases=JSON.stringify(cases)} catch {}
}
function message(line){$('feedback').textContent=line}
async function request(path,data){
  const res=await fetch(path,{signal:AbortSignal.timeout(15000),...(data===undefined?{}:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})})
  const result=await res.json()
  if(!res.ok)throw Error(result.error||'Service unavailable')
  return result
}
const base=s=>'/cases/'+encodeURIComponent(s.run)
const instruction=s=>base(s)+'/instructions/'+encodeURIComponent(s.payment)
async function perform(task){
  if(busy)return
  const here=epoch
  busy=true
  $('work').setAttribute('aria-busy','true')
  for(const control of $('work').querySelectorAll('button,select,input'))control.disabled=true
  message('Checking the ledger…')
  try {await task(state,()=>epoch===here)}
  catch(error){
    if(epoch===here){
      if(state.sent&&!state.done)pending()
      message((error.message||'Connection interrupted')+'. '+(state.sent?
        'Check the saved payment before doing anything else.':'Your draft is unchanged. Please try again.'))
      moveTo($('feedback'))
    }
  } finally {
    if(here===epoch){
      busy=false
      $('work').removeAttribute('aria-busy')
      for(const control of $('work').querySelectorAll('button,select,input'))control.disabled=false
      lock()
    }
  }
}
function label(){
  const id=state.payment
  $('mode').textContent=(state.sent?'Payment · ':'Draft · ')+(id?.length>20?'Ref '+id.slice(0,8):id||'New instruction')
}
function lock(){
  label()
  $('inspect').hidden=!!state.sent
  $('penny').hidden=mode!=='split'||!!state.sent
  for(const el of $('desk').querySelectorAll('select,input,button'))el.disabled=Boolean(state.sent)
  $('reset').textContent=state.sent||mode==='transfer'?'New case':'Reset draft'
  $('reset').disabled=false
  if(state.sent)$('task').textContent=state.done?'Check the journal and each account history.':'Check whether the saved instruction posted.'
  else if(mode==='transfer'&&state.payment)$('task').textContent='Compare this draft with the instruction you prepared for Mina.'
  $('another').hidden=mode!=='investigate'||!!state.sent
}
function moveTo(el){
  el.tabIndex=-1
  el.focus({preventScroll:true})
  el.scrollIntoView({block:'nearest'})
}
function summary(){
  try{
    const difference=state.amount-read('amount')-(state.fee?read('income'):0)
    $('diff').textContent=difference===0?'Totals match · ৳0.00 difference':
      money(Math.abs(difference))+(difference>0?' still to allocate':' too much credit')

  }catch{

    $('diff').textContent=$('amount').value?'Check the decimal places':'Credit needed · '+money(state.amount)
  }
}
function edited(){
  if(state.sent)return
  state.draft=[$('recipient').value,$('amount').value,$('income').value]
  save()
  $('evidence').hidden=$('advance').hidden=true
  state.checked=false
  if(!busy)message('')
  summary()
}
function render(){
  const custom=mode==='transfer'
  const [title,task,payment]=chapters[mode]
  state=cases[mode]??={payment,amount:120000,fee:mode==='split'?2000:0}
  $('title').textContent=title
  $('task').textContent=task
  label()
  $('reset').textContent=state.sent||custom?'New case':'Reset draft'
  $('custom').hidden=!custom||!!state.payment
  $('desk').hidden=!state.payment
  $('evidence').hidden=$('result').hidden=$('advance').hidden=true
  $('lookup').hidden=true
  $('history').replaceChildren()
  $('work').removeAttribute('aria-busy')
  for(const el of $('work').querySelectorAll('button,input,select'))el.disabled=false
  $('due').textContent=money(state.amount)
  $('debitNote').textContent='The provider owes Mina less.'
  $('incomeLabel').hidden=!state.fee
  $('penny').hidden=mode!=='split'
  $('recipient').value=state.draft?.[0]??(custom?state.recipient:mode==='complete'?'':mode==='investigate'?ids[1]:ids[0])
  $('amount').value=state.draft?.[1]??(mode==='complete'?'':decimal(state.amount-state.fee))
  $('income').value=state.draft?.[2]??decimal(state.fee)
  message('')
  if(state.sent)pending()
  else edited()
  lock()
}
function navigate(){
  pause()
  epoch++
  busy=false
  mode=location.hash.slice(1)
  if(!Object.hasOwn(chapters,mode))mode='story'
  $('story').hidden=mode!=='story'
  $('work').hidden=!$('story').hidden
  for(const link of document.querySelectorAll('nav a')){
    if(link.hash==='#'+mode)link.setAttribute('aria-current','page')
    else link.removeAttribute('aria-current')
  }
  if(mode!=='story'){
    render()
    $('title').focus({preventScroll:true})
  }
  window.scrollTo(0,0)
}
addEventListener('hashchange',navigate)
navigate()
$('reset').onclick=()=>{
  if(state.sent&&!state.done&&!confirm('The outcome is unknown. Leave this case without retrying? The database keeps any posted entries.'))return
  delete cases[mode]
  save()
  $('custom').reset()
  render()
  moveTo($('title'))
}
$('another').onclick=()=>perform(async(s,active)=>{
  const {run}=await request('/cases',{})
  const recipient=ids[Math.floor(Math.random()*2)]
  const {payment}=await request('/cases/'+run+'/instructions',{recipient,amount:120000,currency:'BDT'})
  if(!active())return
  cases.investigate={run,payment,amount:120000,fee:0,draft:[ids[0],'1200.00','0.00']}
  render()
  message('Fresh proposal. Decide whether this account matches the new instruction.')
  moveTo($('desk'))
})
$('desk').oninput=edited
$('recipient').onchange=edited
$('penny').onclick=()=>{$('amount').value='1179.99';edited()}
$('custom').onsubmit=e=>{
  e.preventDefault()
  perform(async(s,active)=>{
    const amount=read('total'), fee=read('fee'), recipient=$('merchant').value
    if(amount<1||amount>200000||fee>=amount)throw Error('Total must be positive, at most ৳2,000 and greater than the fee')
    const {run}=await request('/cases',{})
    const {payment}=await request('/cases/'+run+'/instructions',{amount,fee,recipient,currency:'BDT'})
    if(!active())return
  Object.assign(s,{run,payment,amount,fee,recipient})
    delete s.draft
    save()
    render()
  moveTo($('desk'))
  })
}
function entries(){
  const account=$('recipient').value
  if(!account)throw Error('Choose a receiving account')
  const rows=[{side:'D',account:'MINA',amount:state.amount},{side:'C',account,amount:read('amount')}]
  if(state.fee)rows.push({side:'C',account:'FEE',amount:read('income')})
  return rows.map(r=>({...r,currency:'BDT'}))
}
$('inspect').onclick=()=>perform(async(s,active)=>{
  // A failed recheck must never leave the previous approval available.
  edited()
  const draft=entries()
  if(!s.run)s.run=(await request('/cases',{})).run
  save()
  const [t,check]=await Promise.all([request(instruction(s)),request(instruction(s)+'/check',{entries:draft,inspect:true})])
  if(!active())return
  s.checked=check.matches
  $('evidence').hidden=false
  $('evidence').classList.toggle('good',check.matches)
  $('outcome').textContent=check.matches?'Ready to post':check.balanced?'Balanced, but the terms differ':'The entries do not balance'
  $('terms').textContent='Mina authorized '+money(t.amount)+' in total. Rangpur Express · '+t.recipient+' should receive '+money(t.amount-t.fee)+'. Fee: '+money(t.fee)+'.'
  $('reason').textContent=check.matches?'All entries agree with the instruction. Confirm to write this transfer to the lab database.':
    draft[1].account!==t.recipient?'You selected '+draft[1].account+'. Compare the account IDs and change the credit.':'Correct the allocation and check again.'
  $('post').hidden=!check.matches
  message('')
  moveTo($('evidence'))
})
function pending(){
  $('evidence').hidden=$('lookup').hidden=false
  $('post').hidden=true
  $('evidence').classList.remove('good')
  $('outcome').textContent=state.done?'Payment recorded':'Check the payment outcome'
  $('terms').textContent=state.payment+' · Case '+state.run
  $('reason').textContent='Look up the original payment without submitting it again.'
  message('')
}
function paragraph(target,text){
  const p=document.createElement('p')
  p.textContent=text
  $(target).append(p)
}
async function showJournal(s,active){
  const rows=await request(base(s)+'/journals/'+encodeURIComponent(s.payment))
  const accounts=await request(base(s)+'/accounts')
  s.done=true
  save()
  if(!active())return
  $('evidence').hidden=true
  $('result').hidden=false
  $('reference').textContent='Payment '+s.payment+' · Journal '+rows[0].journal
  $('funds').textContent='Current balances · '+accounts.filter(a=>rows.some(r=>r.account===a.id)).map(a=>a.id+' '+money(a.balance)).join(' · ')
  $('rows').replaceChildren()
  $('histories').replaceChildren()
  for(const row of rows){
    paragraph('rows',(row.side==='D'?'Debit':'Credit')+' · '+row.account+' · '+money(row.amount))
    const button=document.createElement('button')
    button.textContent=row.account
    button.onclick=()=>perform(async(s,active)=>{
      const {page}=await request(base(s)+'/accounts/'+encodeURIComponent(row.account)+'/history')
      if(!active())return
      $('history').replaceChildren()
      for(const item of page)paragraph('history',row.account+' · '+item.payment+' · '+(item.side==='D'?'Debit':'Credit')+' · '+money(item.amount)+' · '+item.stamp)
      message('')
      moveTo($('history'))
    })
    $('histories').append(button)
  }
  const next={complete:'investigate',investigate:'split',split:'transfer',transfer:'story'}[mode]
  $('advance').href='#'+next
  $('advance').textContent={story:'Return to the shop',investigate:'Investigate a payment',split:'Split the fee',transfer:'Create your own transfer'}[next]
  $('advance').hidden=false
  message('')
  moveTo($('result'))
}
$('post').onclick=()=>perform(async(s,active)=>{
  if(!s.checked||s.sent)return
  s.sent=true
  save()
  label()
  $('post').hidden=true
  await request(instruction(s)+'/post',{confirm:true})
  await showJournal(s,active)
})
$('lookup').onclick=()=>perform(showJournal)
