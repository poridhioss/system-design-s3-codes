const $ = s => document.querySelector(s)
const main = $('#main')
const icons = {
  world:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2C6 7 6 17 12 22 18 17 18 7 12 2',
  table:'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
  compare:'M2 6h17l-4-4M22 18H5l4 4M19 6l-4 4M5 18l4-4',
  banks:'M2 9l10-6 10 6z M5 12v6m5-6v6m4-6v6m5-6v6M2 21h20',
  investigate:'M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l6 6',
  transfer:'M2 5h20v14H2z M2 6l10 8L22 6',
  play:'M6 3v18l15-9z', pause:'M7 4h3v16H7zM15 4h3v16h-3z',
  back:'M19 4l-10 8 10 8M4 4v16',next:'M5 4l10 8-10 8M20 4v16',
  replay:'M4 10a8 8 0 1 1 1 7 M4 4v6h6', arrow:'M4 12h16m-7-7 7 7-7 7',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2',
  pin:'M12 22Q4 13 4 9a8 8 0 1 1 16 0q0 4-8 13M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  add:'M12 5v14M5 12h14'
}
export const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}" fill="${['play','pause'].includes(name)?'currentColor':'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`
export const money = n => '৳' + (n/100).toLocaleString('en-US',{maximumFractionDigits:2})
export const clock = iso => new Date(iso).toLocaleTimeString('en-GB',{timeZone:'Asia/Dhaka'})
export const announce = text => { $('#status').textContent = text }
export const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const pages = {table:'Table',world:'World',compare:'Compare',banks:'Banks',investigate:'Investigate',transfer:'Transfer'}
$('nav').innerHTML = Object.entries(pages).map(([k,v])=>`<a href="#${k}">${icon(k)}${v}</a>`).join('')
$('#theme').insertAdjacentHTML('afterbegin',icon('sun'))
const theme = $('#theme select')
try { theme.value = localStorage.atlasTheme || 'system' } catch {}
function applyTheme(){
  document.documentElement.dataset.theme = theme.value
  try { localStorage.atlasTheme = theme.value } catch {}
}
theme.onchange=applyTheme
applyTheme()

let art, catalog, page, scope, cleanup, player, retry, attempt
export const getArt = (key,...args) => art?.[key]?.(...args) || '<p class="fallback">Illustration unavailable. The records and controls still work.</p>'
export async function api(path,body,signal){
  const response = await fetch('/api/'+path, {
    signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
    ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  })
  if (!response.ok) throw Error('Request failed')
  return response.json()
}
export function fault(fn){
  retry=fn
  $('#error').hidden=false
  $('#error').innerHTML='The explorer could not load this view. This tells us nothing about payment status. <button>Retry</button>'
  $('#error').scrollIntoView({block:'nearest'})
  $('#error button').onclick=()=>{ clearFault(); retry() }
}
export function clearFault(){ $('#error').hidden=true }
const story = [
  ['The charger','Mina needs a new phone charger. Sami quotes ৳500 at his shop in Puran Dhaka.'],
  ['A tap','Mina scans the merchant QR code. Her phone shows a successful payment.'],
  ['A quiet phone','Sami has no payment alert. Is that enough to ask Mina to pay again?'],
  ['A record to check','Sami opens his merchant history. Help him match the receipt to today’s order before handing over the charger.']
]
function home(){
  main.innerHTML=`<div class="home">
  <section class="intro">
  <div class="where">${icon('pin')} Puran Dhaka <span>·</span> 9:00 AM</div>
  <h1>Where does <br>your <em>money</em> <br>go?</h1>
  <p>Mina paid ৳500 for a phone charger. Her screen says success. The shopkeeper’s phone is silent.</p>
  <div class="actions"><a class="primary" href="#story" data-play>${icon('play')} Play story</a>
  <a href="#world">${icon('world')} Explore the world ${icon('arrow')}</a></div>
  </section>
  <figure class="still"><div class="desk">
  ${getArt('tableArt')}
  ${[['compare','Compare payments',22,62],['investigate','Shop receipt',49,39],['banks','Payroll',81,21],['transfer','Remittance',79,78]].map(([key,str,x,y])=>`<a href="#${key}" style="left:${x}%;top:${y}%">${icon('add')}${str}</a>`).join('')}
  </div><figcaption><strong>Mina’s breakfast table</strong> <span>Choose an object to follow its payment.</span></figcaption></figure>
  </div>`
}
let auto=false
function showStory(){
  main.innerHTML=`<div class="pageTitle"><h1>The missing alert</h1><a href="#investigate">Skip to investigation ${icon('arrow')}</a></div>
    <div class="split"><section><div class="film" role="img" aria-label="Mina and Sami stand across a mobile shop counter. A rickshaw passes outside.">${getArt('shopArt')}<span id="speech" aria-hidden="true"></span></div><div id="player"></div></section>
    <section class="narrate"><div id="narrative"></div><a class="primary" href="#investigate">Check the receipt ${icon('arrow')}</a></section></div>`
  const speech = [['ভাই, টাকা তো কেটে নিয়েছে।','Bhai, the money has already been deducted.'],['আপা, আমার এখানে তো এখনো আসে নাই।','Apa, I haven’t received it yet.']]
  const autoplay=auto && !reduced.matches
  auto=false
  player=playback($('#player'),story.map(x=>x[0]),(i)=>{
    $('#narrative').innerHTML=`<p class="where">Puran Dhaka · ${i+1} / 4</p><h2>${story[i][0]}</h2>
      ${[1,2].includes(i)?`<blockquote><b>${i===1?'Mina':'Sami'}</b><div lang="bn">${speech[i-1][0]}</div><small>“${speech[i-1][1]}”</small></blockquote>`:''}<p>${story[i][1]}</p>`
    const bubble=$('#speech')
    bubble.hidden=![1,2].includes(i)
    bubble.className=i===1?'mina':'sami'
    bubble.innerHTML=bubble.hidden?'':`<span lang="bn">${speech[i-1][0]}</span><small>“${speech[i-1][1]}”</small>`
    announce(story[i].join('. '))
  },t=>{
    if(!$('#cycle'))return
    $('#cycle').setAttribute('transform',`translate(${-215+274*Math.min(1,t)} 0)`)
    $('#samiCheck').style.opacity=Math.max(0,Math.min(1,3-Math.abs(2.3-t)*4))
    $('#signal').style.opacity=Math.min(1,Math.max(0,(t-.65)*4))
    $('.film svg').style.transform=`scale(${1+.07*Math.sin(Math.PI*t/3)}) translateX(${-1.8*Math.sin(Math.PI*t/3)}%)`
  },0,autoplay)
}
export function playback(root,labels,onStep,onMove=()=>{},initial=0,start=false){
  const last=labels.length-1
  const btn=(key,name)=>`<button data-p="${key}" title="${name}" aria-label="${name}">${icon(key)}</button>`
  root.innerHTML=`<div class="player"><div class="moments"><select aria-label="Named moment">${labels.map((s,i)=>`<option value="${i}">${i+1}. ${s}</option>`).join('')}</select><small>Playback</small></div>
    <input type="range" aria-label="Seek story" min="0" max="${last}" step=".01">
    <div class="bar">${btn('back','Previous moment')}${btn('play','Play')}${btn('next','Next moment')}${btn('replay','Replay')}
    <select aria-label="Playback speed">${[.5,1,1.5,2].map(n=>`<option value="${n}" ${n===1?'selected':''}>${n}×</option>`).join('')}</select></div></div>`
  const [moments,speed]=root.querySelectorAll('select')
  const [prev,play,next,replay]=root.querySelectorAll('button')
  const slider=root.querySelector('input')
  let running=false,t=initial,seen=-1,frame,previous
  function paint(){
    const i=Math.floor(t)
    slider.value=t
    if(i!==seen){
      seen=i
      moments.value=i
      slider.setAttribute('aria-valuetext',labels[i])
      prev.disabled=t===0
      next.disabled=i===last
      onStep(i)
    }
    prev.disabled=t===0
    onMove(reduced.matches?i:t)
  }
  function tick(now){
    t=Math.min(last,t+(previous?Math.min(100,now-previous):0)*Number(speed.value)/3600)
    previous=now
    paint()
    if(t===last) toggle(false)
    else frame=requestAnimationFrame(tick)
  }
  function toggle(yes){
    cancelAnimationFrame(frame)
    running=yes
    play.innerHTML=icon(yes?'pause':'play')
    play.title=yes?'Pause':'Play'
    play.setAttribute('aria-label',play.title)
    if(yes){
      if(t===last)t=0
      previous=0
      frame=requestAnimationFrame(tick)
    }
  }
  function seek(value){toggle(false); t=Math.max(0,Math.min(last,value));paint()}
  play.onclick=()=>toggle(!running)
  prev.onclick=()=>seek(Math.ceil(t)-1)
  next.onclick=()=>seek(Math.floor(t)+1)
  replay.onclick=()=>{seek(0);toggle(true)}
  slider.oninput=()=>seek(Number(slider.value))
  moments.onchange=()=>seek(Number(moments.value))
  const pause=()=>toggle(false)
  document.addEventListener('visibilitychange',pause)
  reduced.addEventListener('change',pause)
  paint()
  if(start)toggle(true)
  return {pause, position:()=>t, destroy(){
    pause()
    document.removeEventListener('visibilitychange',pause)
    reduced.removeEventListener('change',pause)
  }}
}
let lastPage=''
async function navigate(){
  const target=location.hash.slice(1)
  page=Object.hasOwn(pages,target)||target==='story'?target:'table'
  const current=page
  scope?.abort()
  scope=new AbortController()
  const signal=scope.signal
  cleanup?.()
  player?.destroy()
  clearFault()
  for(const a of $('nav').children){
    if(a.hash==='#'+(page==='story'?'table':page)) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  document.title=(pages[page]||'The missing alert')+' · Payment Atlas'
  main.innerHTML='<p>Opening the next activity…</p>'
  if(lastPage) main.focus({preventScroll:true})
  lastPage=page
  window.scrollTo(0,0)
  try{
    if(!attempt){
      attempt=import('./art.js').catch(()=>null)
      art=await attempt
    }else art=await attempt
    if(signal.aborted)return
    if(current==='world'){
      const world=await import('./world.js')
      if(!signal.aborted)world.open(main)
      return
    }
    if(current==='table')return home()
    if(current==='story')return showStory()
    const [activity,data]=await Promise.all([
      current==='investigate'||current==='transfer'?import('./case.js'):import('./books.js'),
      catalog||api('routes',null,signal)
    ])
    if(signal.aborted)return
    catalog=data
    cleanup=activity.open(main,current,data,signal)
  }catch(e){
    if(!signal.aborted){main.innerHTML='<h1>Activity unavailable</h1>';fault(navigate)}
  }
}
document.addEventListener('click',e=>{
  if(e.target.closest('[data-play]'))auto=true
  if(e.target.closest('.skip')){e.preventDefault();main.focus()}
})
window.addEventListener('hashchange',()=>{
  if(document.startViewTransition&&!reduced.matches)document.startViewTransition(navigate)
  else navigate()
})
navigate()
