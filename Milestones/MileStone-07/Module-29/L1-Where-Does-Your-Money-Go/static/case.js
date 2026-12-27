import {api,announce,clearFault,clock,fault,getArt,icon,money,playback} from './atlas.js'

const saved = new Map()
const labels = {
  receipt:'Selected receipt',open:'Order open',fulfilled:'Already handed over',debited:'Customer debited',
  'lookup-unavailable':'History unavailable',credited:'Credit confirmed',unresolved:'Still unresolved',
  'confirmed-failure':'Failure confirmed','return-posted':'Return posted','no-return-observed':'No return observed',
  'bank-funded':'Bank deposit used','sent-to-bank':'Sent to the bank','under-review':'Under review',available:'Funds available'
}
const actions={release:'Hand over',check:'Check further',withhold:'Withhold', 'charge-again':'Charge again',
  available:'Yes, available','send-again':'Send again'}
const clean = caseId=>({caseId,step:0,evidence:[]})
const example = [
  ['Receipt','A shopper shows a ৳320 receipt for earphones. The receipt says K28. What should Sami check?'],
  ['Order','The open order is E15 for ৳320. Its expected payment reference is K28. Equal amounts alone would not prove a match.'],
  ['Merchant history','Sami finds a confirmed credit for ৳320 to his shop under K28, tied to E15. The handover log is empty.'],
  ['Decision','Sami hands over the earphones once and marks E15 fulfilled. A second copy of K28 cannot buy another pair.']
]
function renderRecord(r){
  const pair=(key,value)=>`<div><span>${key}</span><strong>${value}</strong></div>`
  return `<div class="sheet">
    <div class="row"><small>${r.view}</small><small>${clock(r.observedAt)}</small></div>
    <h3>${labels[r.effect]}</h3><p>${r.owner}</p>
    <div class="ledger">
    ${pair(r.amountBasis||'Amount',money(r.amount))}
    ${pair('Reference',r.reference)}
    ${r.originalReference?pair('Original debit',r.originalReference):''}
    ${r.orderId?pair('Order',r.orderId):''}
    ${r.recipient?pair('Recipient',r.recipient):''}
    ${r.issuedAt?pair('Issued',r.issuedAt.slice(0,10)):''}
    ${r.before!=null?pair('Balance',money(r.before)+' → '+money(r.after)):''}
    ${r.reversal?pair('Reversal','Expected'):''}
    ${r.funding?pair('Source',r.funding):''}
    ${r.display?pair('Sender sees',r.display):''}
    </div>
    ${r.earlier?`<small>Earlier sale · ${r.earlier.orderId} / ${r.earlier.reference} fulfilled</small>`:''}
    ${r.reversal?'<small>Customer debit confirmed. Merchant did not receive funds.</small>':''}
    </div>`
}

export function open(root,page,data,signal){
  const shop=page==='investigate'
  const cases=data.cases.filter(c=>c.kind===(shop?'shop':'remittance'))
  let state=saved.get(page)||clean(cases[0].caseId)
  let response,version=0,player,active,showing=false
  root.innerHTML=`<div class="pageTitle"><h1>${shop?'A receipt for ৳500':'A transfer home'}</h1>
   <a href="#${shop?'transfer':'table'}">${shop?'Try the final case':'Return to the table'} ${icon('arrow')}</a></div>
   <div class="caseHead"><p>${cases[0].prompt}</p>
   <div class="row">${shop?`<button id="watch">${icon('play')} Watch an example</button>
   <label><select aria-label="Shop case" id="selectcase">${cases.map((c,i)=>`<option value="${c.caseId}">Case ${i+1} · ${c.caseId}</option>`).join('')}</select></label>`:''}
   <button id="reset">${icon('replay')} Reset</button></div></div>
   <section id="example" hidden></section>
   <div class="split investigation">
    <section><div class="row"><h2>Inspect the records</h2><button id="hint">Hint</button></div>
      <div id="clue" hidden></div>
      <div class="times row">${['Start','+30 sec','+90 sec'].map((s,i)=>`<button data-step="${i}">${s}</button>`).join('')}</div>
      <small>Simulated time · 25 Dec, 09:00 in Dhaka</small>
      <div id="sources"></div>
      <div id="match" hidden></div>
      <div id="latest"></div>
      <details id="timeline"><summary>Evidence timeline</summary><div id="entries"></div></details>
    </section>
    <section><h2>${shop?'What should Sami do?':'Can they spend it?'}</h2>
      <div id="decision" class="row">${cases[0].choices.map(k=>`<button data-choice="${k}">${actions[k]}</button>`).join('')}</div>
      <button class="explain" id="explain">Explain without guessing</button>
      <div id="feedback"></div>
      ${shop?'':`<div class="teach"><h3>Explain it to the recipient</h3>
      <p>In two sentences, say what finished and what still needs checking.</p>
      <textarea aria-label="Your explanation" placeholder="Optional · stays on this page"></textarea>
      <details><summary>Check your explanation</summary>
        <p>Did you name the funding source, distinguish the sender’s message from the bank’s record, and say which reference and balance you would check?</p>
      </details></div>`}
      <div class="caseArt">${getArt('objectArt',shop?'receipt':'letter')}</div>
      <small>${shop?'Illustrative Bangla QR merchant payment. One full payment per order.':'A fictional remittance with the provider names hidden.'}</small>
    </section>
   </div>`
  const q=s=>root.querySelector(s)
  function watch(){
    showing=!showing
    q('#example').hidden=!showing
    q('.investigation').hidden=showing
    q('#watch').textContent=showing?'Return to the case':'Watch an example'
    q('#selectcase').disabled=q('#reset').disabled=showing
    if(!showing){player?.destroy();return}
    q('#example').innerHTML=`<div class="split"><div><div class="film">${getArt('shopArt')}</div><div id="player"></div></div><div id="exampleCopy"></div></div>`
    player=playback(q('#player'),example.map(x=>x[0]),i=>{
      q('#exampleCopy').innerHTML=`<p class="where">Separate example · Earphones</p><h2>${example[i][0]}</h2>
        <p>${example[i][1]}</p><div class="slip">DHAKA MOBILE · K28 · ৳320</div>`
      announce(example[i][1])
    },t=>{
      if(q('#signal'))q('#signal').style.opacity=t>=2?1:0
      if(q('#samiCheck'))q('#samiCheck').style.opacity=t===1?1:0
      q('#cycle')?.setAttribute('transform',`translate(${-230+70*t} 0)`)
    },0,false)
  }
  if(shop){
    q('#watch').onclick=watch
    q('#selectcase').value=state.caseId
    q('#selectcase').onchange=e=>request(clean(e.target.value),{},null,true)
  }
  function nearby(element){
    const bounds=element.getBoundingClientRect()
    if(bounds.top>innerHeight-130||bounds.bottom>innerHeight+100)
      element.scrollIntoView({block:'nearest'})
  }
  function showRecord(id){
    const r=response.records.find(row=>row.id===id)
    active=r?.id
    q('#latest').innerHTML=r?renderRecord(r):'<p>Choose a record to see what it proves. You can revisit it at any time.</p>'
    for(const b of root.querySelectorAll('[data-id]'))b.setAttribute('aria-pressed',b.dataset.id===active)
    if(r)nearby(q('#latest'))
    if(r)announce(r.owner+'. '+labels[r.effect]+'. '+r.reference)
  }
  function update(){
    const order=response.records.find(r=>r.id.endsWith('/order'))
    const receipt=response.records.find(r=>r.effect==='receipt')
    const match=q('#match')
    match.hidden=!(order&&receipt)
    match.textContent=match.hidden?'':`Order ${order.orderId} expects ${order.reference}. Mina’s receipt shows ${receipt.orderId} / ${receipt.reference}.`
    const list=q('#sources')
    const focused=document.activeElement?.dataset.id
    list.innerHTML=response.options.map(o=>`<button data-id="${o.id}">
      <span>${o.label}</span><small>${state.evidence.includes(o.id)?'Opened · ':''}${o.view}</small></button>`).join('')
    if(focused)list.querySelector(`[data-id="${focused}"]`)?.focus({preventScroll:true})
    for(const b of list.children)b.onclick=()=>{
      const id=b.dataset.id
      if(state.evidence.includes(id))showRecord(id)
      else request({...state,evidence:[...state.evidence,id]}, {}, id)
    }
    q('#entries').innerHTML=response.records.length?[...response.records].sort((a,b)=>a.observedAt.localeCompare(b.observedAt))
      .map(r=>`<details><summary>${clock(r.observedAt)} · ${labels[r.effect]} · ${r.reference}</summary>${renderRecord(r)}</details>`).join(''):'<p>No records opened yet.</p>'
    q('#timeline summary').textContent='Evidence timeline ('+response.records.length+')'
    for(const b of root.querySelectorAll('[data-step]'))b.setAttribute('aria-pressed',+b.dataset.step===state.step)
    if(shop)q('#selectcase').value=state.caseId
  }
  async function request(next,extra={},selected=active,reset=false){
    const id=++version
    clearFault()
    root.setAttribute('aria-busy','true')
    try{
      // Moving backward only keeps records available at the chosen instant.
      if(next.caseId===state.caseId&&next.step<state.step&&next.evidence.length){
        const earlier=await api('investigate',{...next,evidence:[]},signal)
        next={...next,evidence:next.evidence.filter(k=>earlier.options.some(o=>o.id===k))}
      }
      const res=await api('investigate',{...next,...extra},signal)
      if(signal.aborted||id!==version)return
      state=next
      response=res
      saved.set(page,state)
      if(reset){
        q('#timeline').open=false
        if(!shop){q('textarea').value='';q('.teach details').open=false}
      }
      if(!extra.hint&&!extra.explain&&!extra.choice){
        update()
        showRecord(state.evidence.includes(selected)?selected:state.evidence.at(-1))
      }
      q('#clue').hidden=!res.hint
      q('#clue').textContent=res.hint||''
      q('#hint').textContent=extra.hint===1?'Another hint':'Hint'
      if(res.hint)announce(res.hint)
      const f=res.feedback
      q('#feedback').innerHTML=f?`<div class="verdict"><h3>${actions[f.action]}</h3><p>${f.consequence}</p><p>${f.reason}</p><strong>${f.next}</strong></div>`:''
      for(const b of q('#decision').children)b.setAttribute('aria-pressed',b.dataset.choice===extra.choice)
      if(f)nearby(q('#feedback'))
      if(f)announce(actions[f.action]+'. '+f.reason+' '+f.next)
    }catch{
      if(!signal.aborted&&id===version){
        if(shop)q('#selectcase').value=state.caseId
        fault(()=>request(next,extra,selected,reset))
      }
    }finally{if(id===version)root.removeAttribute('aria-busy')}
  }
  q('#reset').onclick=()=>request(clean(state.caseId),{},null,true)
  q('#hint').onclick=()=>request(state,{hint:q('#hint').textContent==='Hint'?1:2})
  q('#explain').onclick=()=>request(state,{explain:true})
  for(const b of root.querySelectorAll('[data-choice]'))b.onclick=()=>request(state,{choice:b.dataset.choice})
  for(const b of root.querySelectorAll('[data-step]'))b.onclick=()=>request({...state,step:+b.dataset.step})
  request(state)
  return ()=>player?.destroy()
}
