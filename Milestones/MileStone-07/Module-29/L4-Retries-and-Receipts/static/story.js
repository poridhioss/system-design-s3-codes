const frames=[
  ['Pay ৳1,200','Balance ৳3,000','মিনা: রংপুরের একটা টিকিট দিন।','Mina: “One ticket to Rangpur, please.”'],
  ['Sending…','Ticket T-827','কন্ডাক্টর: রংপুরের যাত্রী, বাস ছাড়বে!','Conductor: “Passengers for Rangpur, the bus is about to leave!”'],
  ['Waiting…','Ticket T-827','The operator receives ৳1,200.','Mina’s phone is still waiting for the reply.'],
  ['No reply','Connection lost','The reply disappears on the way back.','Mina sees no confirmation. The operator still has the money.'],
  ['Try again?','Payment unconfirmed','মিনা: আবার চাপলে টাকা দুবার কাটবে না তো?','Mina: “Will I be charged twice if I tap again?”']
]
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('')
const scene=`<svg viewBox="0 0 1080 358" role="img" aria-label="A Rangpur Express coach waits at Gabtoli as Mina checks her phone.">
<defs>
<linearGradient id="sky" x2="0" y2="1"><stop stop-color="#f5a070"/><stop offset=".75" stop-color="#ffe595"/></linearGradient>
<linearGradient id="glass" x2=".6" y2="1"><stop stop-color="#124a50"/><stop offset="1" stop-color="#222d40"/></linearGradient>
<g id="wheel"><circle r="33" fill="#172c35"/><circle r="19" fill="#93aaa1"/><circle r="13" fill="#365561"/><circle r="6" fill="#eece90"/></g>
<g id="palm"><path stroke="#325754" stroke-width="7" fill="none" d="M0 0Q9-61 0-136"/>${repeat(7,i=>`<path fill="#325754" transform="translate(0 -134) rotate(${i*49})" d="M0 0Q16-31 68-12L40-13L44-8L24-10Z"/>`)}</g>
</defs>
<rect width="1080" height="358" fill="url(#sky)"/><circle cx="528" cy="100" r="65" fill="#fff0b8"/>
<path fill="none" stroke="#804c3d" stroke-width="2" d="M0 12Q340 123 716 4M0 21Q340 148 716 4M436 43q10-2 13 4q5-8 13-6m-55-11q7 0 10 4q5-7 12-6"/>
<g fill="#b26a4c">${repeat(18,i=>`<rect x="${i*64}" y="${100+i*47%80}" width="61" height="160"/>`)}</g>
<use href="#palm" x="48" y="189"/><use href="#palm" x="671" y="215"/><use href="#palm" x="1009" y="177"/>
<path fill="#426662" d="M0 167h1080v148H0z"/><path fill="#183d40" d="M0 205h1080v98H0z"/>
${repeat(12,i=>`<path stroke="#ecaf61" stroke-width="9" d="M${i*99} 199v82"/>`)}
<path fill="#c28154" d="M0 269h1080v89H0z"/><path stroke="#fbd385" stroke-width="6" stroke-dasharray="100 40" d="M0 335h1080"/>
<g transform="translate(86 22)"><rect width="265" height="62" rx="6" fill="#174b46" stroke="#fff0b8" stroke-width="3"/>
<text x="132" y="27" text-anchor="middle" fill="#fff6cd" font-family="system-ui" font-size="21">গাবতলী বাস টার্মিনাল</text>
<text x="132" y="48" text-anchor="middle" fill="#fff6cd" font-size="14" letter-spacing="3">GABTOLI</text></g>
<g class="bus">
<ellipse cx="329" cy="309" rx="300" ry="16" fill="#683f32" opacity=".6"/>
<path fill="#fff1c4" stroke="#193a40" stroke-width="4" d="M50 269V134Q50 100 89 100H496Q542 100 555 126L591 205V284H50Z"/>
<path fill="#0a7468" d="M52 201h536v75H52z"/>
<path fill="#f75d36" d="M52 248Q250 302 478 204L529 204Q364 290 52 277Z"/>
<path fill="#ffca55" d="M52 261Q246 310 491 204h18Q348 289 52 274Z"/>
${repeat(7,i=>`<g transform="translate(${62+57*i} 117)"><rect width="52" height="76" rx="5" fill="url(#glass)"/><path fill="#76a1a0" opacity=".6" d="M3 3H43L3 45Z"/><path fill="#e2b16c" d="M51 0H34L45 43L39 76H51Z"/><path fill="#102f38" d="M6 76v-9q0-12 12-13a11 12 0 1 1 14-2q8 4 10 24"/></g>`)}
<path fill="url(#glass)" d="M472 116h59l13 14 32 62H472Z"/><path stroke="#96b8ae" stroke-width="5" d="M499 117l16 75"/>
<path fill="#15343a" d="M494 200h39v78h-39z"/><path stroke="#f3c460" stroke-width="3" d="M514 202v73"/>
<text x="102" y="233" fill="#fff4cb" font-family="Georgia" font-weight="bold" font-style="italic" font-size="29">Rangpur Express</text>
<use href="#wheel" x="143" y="281"/><use href="#wheel" x="441" y="281"/>
<rect x="558" y="247" width="31" height="12" rx="4" fill="#fff3af"/><rect x="572" y="272" width="27" height="14" fill="#203743"/>
</g>
<g transform="translate(440 95)"><g class="signal" fill="#fff6da"><circle r="24"/><path stroke="#005649" stroke-width="5" fill="none" d="M-12 0l8 9 17-19"/></g></g>
<path fill="#97432e" d="M681 358q38-52 17-121l-14-69q10-29 32 4l58 84h196l36 102"/>
</svg>`
export function story(view) {
  view.innerHTML=`<figure><div class="scene">${scene}<div class="phone"><em>Rangpur Express</em><b>৳1,200</b><em id="message"></em><span id="screen"></span></div></div>
  <figcaption><b id="step"></b><div><div id="line"></div><small id="translation"></small></div></figcaption></figure>
  <div class="controls"><button class="primary" id="play">Play</button><button id="back">Back</button><button id="forward">Next</button>
  <input id="seek" aria-label="Story scene" type="range" min="0" max="4" value="0"><a id="go" href="#slips">Inspect the receipts →</a></div>`
  const get=id=>view.querySelector('#'+id)
  let index=0, timer
  const sceneBox=view.querySelector('.scene')
  function show(n){
    index=n
    const [screen,message,line,translation]=frames[n]
    for(const [key,value] of Object.entries({screen,message,line,translation,step:(n+1)+'/5'})) get(key).textContent=value
    get('line').lang=n<2||n===4?'bn':'en'
    sceneBox.dataset.step=n
    view.querySelector('.signal').style.visibility=n===2||n===3?'visible':'hidden'
    get('seek').value=n
    get('back').disabled=!n
    get('forward').disabled=n===4
    if(n===4) pause()
    if(!timer)sceneBox.classList.remove('paused')
    get('play').textContent=timer?'Pause':n===4?'Replay':'Play'
  }
  function pause(){clearInterval(timer);timer=null;sceneBox.classList.add('paused');get('play').textContent=index===4?'Replay':'Play'}
  function play(){
    if(timer)return pause()
    if(index===4)show(0)
    sceneBox.classList.remove('paused')
    get('play').textContent='Pause'
    timer=setInterval(()=>show(index+1),3900)
  }
  get('play').onclick=play
  get('seek').oninput=e=>{pause();show(+e.target.value)}
  get('forward').onclick=()=>{pause();show(index+1)}
  get('back').onclick=()=>{pause();show(index-1)}
  show(0)
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)play()
  return pause
}
