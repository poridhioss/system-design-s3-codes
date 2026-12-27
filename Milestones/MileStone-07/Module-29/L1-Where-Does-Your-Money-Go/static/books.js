import {api,announce,clearFault,clock,fault,getArt,icon,money,playback} from './atlas.js'

const names = {
  handover:'Change hands', received:'Count the cash', instruction:'Send instruction',
  verified:'Match the order',posting:'Post the change',request:'Request approval',hold:'Reserve ৳500',
  capture:'Capture purchase','payment-recorded':'Record payment', clearing:'Clear instructions',
  'net-settlement':'Settle between banks'
}
let chosen='wallet', progress=0, inputs=[1000,400]
export function open(root,page,data,signal){
  if(page==='banks')return banks(root,signal)
  const routes=data.routes.filter(r=>r.id!=='payroll')
  root.innerHTML=`<div class="pageTitle"><h1>Five ways to pay</h1><a href="#banks">Inside the banks ${icon('arrow')}</a></div>
    <div id="methods" class="row">${routes.map(r=>`<button data-method="${r.id}">${r.id==='cash-in'?'Agent cash-in':r.title}</button>`).join('')}</div>
    <div class="split">
    <section><div class="visual" id="method-art"></div><div id="player"></div></section>
    <section id="books"></section></div>`
  let player, revision=0, active
  async function load(id){
    const version=++revision
    clearFault()
    player?.pause()
    const place=player? player.position()/(active.records.length-1):progress
    root.setAttribute('aria-busy','true')
    try {
      const route=await api('routes/'+id,null,signal)
      if(signal.aborted||version!==revision)return
      chosen=id
      active=route
      player?.destroy()
      for(const b of root.querySelectorAll('[data-method]'))b.setAttribute('aria-pressed',b.dataset.method===id)
      const records=route.records
      const stage=root.querySelector('#method-art')
      stage.innerHTML=`<div class="topline"><b>${id==='cash-in'?'Exchange at the agent':'Phone charger · M42'}</b><span>${money(route.amount)}</span></div>
        <div class="product">${getArt('objectArt',id)}</div>
        <div class="rail">${records.map((r,i)=>`<span class="station" title="${r.owner}">${i+1}</span>`).join('')}<i></i></div>
        <div id="event"></div>`
      function draw(i){
        const r=records[i]
        stage.querySelector('#event').innerHTML=`<strong>${r.owner}</strong><p>${r.note}</p>`
        stage.querySelectorAll('.station').forEach((s,k)=>s.classList.toggle('passed',k<=i))
        const balances=new Map()
        for(const row of records)for(const c of row.changes)if(!balances.has(c.account)) balances.set(c.account,{value:c.before})
        for(const row of records.slice(0,i+1))for(const c of row.changes)
          balances.set(c.account,{value:c.after,old:row===r&&c.delta?c.before:null})
        const books=root.querySelector('#books')
        books.innerHTML=`<span class="where">${clock(r.observedAt)} · Dhaka time</span>
          <h2>${id==='cash-in'?'Cash into a wallet':route.funding}</h2>
          <div class="ledger">${[...balances].map(([key,c])=>`<div><span>${key}</span>
          <strong>${c.old!=null?`<small>${money(c.old)} → </small>`:''}${money(c.value)}</strong></div>`).join('')}</div>
          <h3>Activity so far</h3><ol class="events">${records.slice(0,i+1).map(row=>`<li><small>${clock(row.observedAt)}</small> ${names[row.effect]}</li>`).join('')}</ol>
          <p>${id==='cash-in'?'This exchange funds Mina’s wallet. She still owes the shop for the charger.':'Compare the same price across routes. Switching keeps your relative position in each story.'}</p>`
        announce(r.owner+'. '+r.note)
      }
      player=playback(root.querySelector('#player'),records.map(r=>names[r.effect]),draw,t=>{
        progress=t/(records.length-1)
        stage.querySelector('.rail i').style.left=progress*100+'%'
        stage.querySelector('.product').style.transform=`translateY(${-9*Math.sin(t*Math.PI)**2}px)`
      },place*(records.length-1))
    }catch{
      if(!signal.aborted&&version===revision)fault(()=>load(id))
    }finally{
      if(version===revision)root.removeAttribute('aria-busy')
    }
  }
  root.querySelectorAll('[data-method]').forEach(b=>b.onclick=()=>load(b.dataset.method))
  load(chosen)
  return ()=>player?.destroy()
}

function facade(name,x){
  const pillars=Array.from({length:4},(_,i)=>`<g transform="translate(${18+i*35} 56)">
    <rect width="20" height="64" fill="#ffebb7"/><rect x="14" width="6" height="64" fill="#dd9853"/>
    <path d="M-3 0h26v7H-3zM-3 59h26v7H-3z" fill="#f6c16a"/></g>`).join('')
  return `<g transform="translate(${x} 44)"><rect x="7" y="50" width="146" height="72" fill="#784230"/>
  <path d="M0 50L80 0l80 50v7H0Z" fill="#ffe9b5"/><path d="M17 46L80 8l63 38Z" fill="#a3472c"/>
  <text x="80" y="40" fill="white" font-size="22" text-anchor="middle">${name}</text>
  ${pillars}<path d="M3 122h154v9H3ZM-3 133h166v9H-3Z" fill="#ffdb92"/></g>`
}
function banks(root,signal){
  root.innerHTML=`<div class="pageTitle"><h1>Inside the banks</h1><a href="#investigate">Investigate a receipt ${icon('arrow')}</a></div>
  <div class="split">
    <section>
      <div class="bankScene"><svg viewBox="0 0 600 218" aria-hidden="true">${facade('A',22)}${facade('B',418)}
      <g stroke="#9fdbc3" stroke-width="4" fill="none"><path d="M200 95H400l-12 -10m12 10-12 10"/><path d="M400 150H200l12 -10m-12 10 12 10"/></g>
      <g text-anchor="middle" fill="#fff8da" font-size="24"><text id="ab" x="300" y="80"/><text id="ba" x="300" y="187"/></g></svg>
      <div id="net"></div></div>
      <form id="calculate"><small id="pending" role="status"></small>
      ${['A pays B · payroll','B pays A · transfer'].map((s,i)=>`<label>${s}<span>৳ <input type="number" required step="1" min="0" max="1000000" name="flow${i}" value="${inputs[i]}"></span></label>`).join('')}
      <div class="row"><button class="primary">Calculate settlement</button><button type="button" id="reverse">Swap</button><button type="button" id="reset">Reset</button></div></form>
    </section>
    <section><h2>Who receives what?</h2><div id="totals"></div>
    <details><summary>Follow Mina’s payroll</summary><ol id="payroll" class="events"></ol></details>
    <p>Two banks, one cycle. Try equal amounts. What changes for customers when the banks owe each other nothing?</p>
    </section>
  </div>`
  const form=root.querySelector('form')
  const fields=[...form.querySelectorAll('input')]
  let version=0
  const pending=root.querySelector('#pending')
  form.oninput=()=>{
    version++
    pending.textContent='The books still show the last calculation. Calculate again to apply your edits.'
  }
  function preset(values){
    fields.forEach((field,i)=>field.value=values[i])
    form.requestSubmit()
  }
  root.querySelector('#reverse').onclick=()=>preset(fields.map(e=>e.value).reverse())
  root.querySelector('#reset').onclick=()=>preset([1000,400])
  const output=root.querySelector('#totals')
  form.onsubmit=async e=>{
    e.preventDefault()
    const n=++version
    clearFault()
    const pair=fields.map(f=>f.valueAsNumber)
    try{
      const [res,route]=await Promise.all([
        api('settlement',{currency:'BDT',aToB:pair[0]*100,bToA:pair[1]*100},signal),
        api('routes/payroll',null,signal)])
      if(signal.aborted||n!==version)return
      pending.textContent=''
      root.querySelectorAll('.bankScene svg > g[stroke] > path').forEach((path,i)=>{
        path.style.opacity=pair[i]?'1':'.18';
        (path.getAnimations?.()||[]).forEach(animation=>animation.cancel())
        if(pair[i] && !matchMedia('(prefers-reduced-motion: reduce)').matches)
          path.animate?.([{strokeDasharray:'260',strokeDashoffset:260},{strokeDasharray:'260',strokeDashoffset:0}],{duration:580,delay:i*180,fill:'backwards'})
      })
      inputs=pair
      const {settlement:s,gross}=res
      const result=s?`Bank ${s.from} pays Bank ${s.to} ${money(s.amount)}`:'No interbank payment needed'
      root.querySelector('#ab').textContent=money(pair[0]*100)
      root.querySelector('#ba').textContent=money(pair[1]*100)
      root.querySelector('#net').textContent=result
      const row=(label,n)=>`<div><span>${label}</span><strong>${money(n)}</strong></div>`
      output.innerHTML=`<div class="ledger">${row('Mina at Bank B',pair[0]*100)}${row('Customer at Bank A',pair[1]*100)}
       ${row('Total instructions',gross)}${row('Between banks',s?.amount||0)}</div>
       <p>The banks offset opposing instructions. Each customer still receives the full instructed amount. This example leaves out fees and returns.</p>`
      root.querySelector('#payroll').innerHTML=pair[0]?route.records.map(r=>`<li><strong>${r.owner}</strong><br>${r.effect==='net-settlement'?result:r.note}</li>`).join(''):'<li>No salary instruction in this cycle.</li>'
      announce(result)
    }catch{if(!signal.aborted&&n===version)fault(()=>form.requestSubmit())}
  }
  form.requestSubmit()
}
