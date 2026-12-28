const $ = id => document.getElementById(id)
const moments = [
  ['Mina','কাল যদি আমার ব্যালেন্সটা ভুল দেখায়, তাহলে বুঝব কীভাবে?','“How would I know if my balance was wrong tomorrow?”'],
  ['Sami','আমি তো আগের হিসাবগুলো মিলিয়ে দেখি।','“I check it against the earlier entries.”'],
  ['The provider’s books','Sami can only see his shop’s records. We can follow the fare inside the provider’s books.',''],
  ['PAY-30000','Both entries take effect together. The provider owes Mina ৳1,200 less and the operator ৳1,200 more.',''],
  ['Mina’s balance','Which record explains Mina’s balance of ৳800?','']
]
let position=0, playing=false, last, frame, current=-1
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function draw(){
  const index=Math.min(4,Math.floor(position/40))
  if(index!==current){
    current=index
    const [who,line,translation]=moments[index]
    $('speaker').textContent=who
    $('line').lang=translation?'bn':'en'
    $('line').textContent=line
    $('translation').textContent=translation
    $('seek').setAttribute('aria-valuetext',who+', moment '+(index+1)+' of 5')
  }
  $('seek').value=Math.round(position)
  $('prev').disabled=position===0
  $('next').disabled=index===4
  const svg=$('art').contentDocument
  if(!svg?.getElementById('book'))return
  const attr=(id,key,value)=>svg.getElementById(id).setAttribute(key,value)
  const t=reduced.matches?index*40:position
  const zoom=Math.max(0,Math.min(1,(t-63)/17))
  const x=t<40?456:456-Math.min(1,(t-40)/19)*178
  const turn=Math.min(1,Math.max(0,(t-40)/14))
  attr('turn','opacity',Math.sin(turn*Math.PI)**.35)
  attr('turn','transform','translate(380 0) scale('+Math.cos(turn*Math.PI)+' 1) translate(-380 0)')
  attr('pen','transform','translate('+x+' '+(345-Math.min(1,Math.max(0,(t-40)/19))*43)+')')
  attr('pen','opacity',1-zoom)
  attr('book','transform','translate(380 '+(310-zoom*93)+') scale('+(1+zoom*.83)+') translate(-380 -310)')
  attr('scribble','opacity',1-zoom)
  attr('journal','opacity',zoom)
  attr('both','opacity',index>=3?1:0)
}
export function pause(){
  cancelAnimationFrame(frame)
  playing=false
  $('play').textContent=position>=200?'Restart':'Play'
}
function tick(now){
  position=Math.min(200,position+(now-last)/125*Number($('speed').value))
  last=now
  draw()
  if(position>=200)pause()
  else frame=requestAnimationFrame(tick)
}
function start(){
  if(position>=200)position=0
  playing=true
  $('play').textContent='Pause'
  last=performance.now()
  frame=requestAnimationFrame(tick)
}
function seek(value){position=value;pause();draw()}
$('prev').onclick=()=>seek(Math.max(0,current-1)*40)
$('next').onclick=()=>seek(Math.min(4,current+1)*40)
$('seek').oninput=e=>seek(Number(e.target.value))
$('play').onclick=()=>playing?pause():start()
$('replay').onclick=()=>{seek(0);start()}
$('art').onload=draw
reduced.onchange=()=>seek(current*40)
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
draw()
