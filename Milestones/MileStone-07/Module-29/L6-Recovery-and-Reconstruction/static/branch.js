// All story cues are functions of the selected frame. No payment calls here.
const repeat = (n,draw)=>Array.from({length:n},(_,i)=>draw(i)).join('')
const cues = [
  ['মিনা: আপুকে এক হাজার টাকা পাঠাব।','Mina: “I’d like to send my sister a thousand taka.”'],
  ['হঠাৎ বিদ্যুৎ চলে গেল।','“The power just went out.”'],
  ['আগের টাকাই দেখাচ্ছে।','“It still shows the old balance.”'],
  ['মিনা: আবার পাঠালে যদি দুবার চলে যায়?','Mina: “What if I send it twice?”']
]
export function showFrame(n) {
  const stage=document.querySelector('#scene')
  if (!stage.firstChild) stage.innerHTML=illustration()
  stage.dataset.cue=n
  document.querySelector('#frame').textContent=(n+1)+' / 4'
  const caption=document.querySelector('#caption')
  caption.innerHTML='<span lang="bn">'+cues[n][0]+'</span><br>'+cues[n][1]
  document.querySelector('#sceneStep').setAttribute('aria-valuetext',cues[n][1])
}

function illustration(){
 return `<svg viewBox="0 0 760 510" xmlns="http://www.w3.org/2000/svg">
<defs>
<pattern id="scarf" width="28" height="25" patternUnits="userSpaceOnUse"><path d="m12 5 5 6-5 6-5-6z" fill="none" stroke="#ffe6a3" stroke-width="2"/></pattern>
<pattern id="grate" width="35" height="46" patternUnits="userSpaceOnUse"><path d="M0 23 17 0 35 23 17 46Z" fill="none" stroke="#412e4b" opacity=".27" stroke-width="2"/></pattern>
<linearGradient id="sun" x2="0" y2="1"><stop stop-color="#ed896b"/><stop offset="1" stop-color="#ffe99d"/></linearGradient>
<linearGradient id="glass" x2="1" y2=".2"><stop stop-color="#244b53"/><stop offset="1" stop-color="#112433"/></linearGradient>
</defs>
<rect width="760" height="510" fill="#193c48"/>
<path d="M0 0H760V38H0z" fill="#10293a"/>
<path d="M0 32H760" stroke="#e6a958" stroke-width="4"/>
<rect x="20" y="57" width="424" height="313" fill="url(#sun)"/>
<circle cx="117" cy="129" r="51" fill="#ffe7a4"/>
${repeat(10,i=>`<g transform="translate(${20+i*42} ${168+(i*49%87)})"><path d="M2 0h42v149H2zM9 0v-14h22V0" fill="${i%2?'#b35b57':'#934958'}"/>${repeat(4,k=>`<path d="M10 ${14+20*k}h8m6 0h11" stroke="#ffbc76" stroke-width="9"/>`)}</g>`)}
<path d="M286 228v-59q24-11 27-37 7 25 29 37v58M350 220v-96l9-14 9 14v96" fill="#6e4553"/>
<path d="M313 140v-27m46 0V97M20 87q246 97 424 0M20 72q161 95 424 53" stroke="#573849" stroke-width="2" fill="none"/>
<path d="M35 57h400v289H35z" fill="url(#grate)"/>
<path d="M35 61h399v286H35zM242 58v281M35 92h400" stroke="#102639" stroke-width="12" fill="none"/>
<path d="M41 98h20v248H41zM248 98h9v248h-9z" fill="#ffdc82" opacity=".5"/>
<path d="M0 341H450V360H0" fill="#122a35"/>
<g transform="translate(644 109)"><circle r="49" fill="#142433"/><circle r="41" fill="#f5dca8"/>
${repeat(12,i=>`<path transform="rotate(${i*30})" d="M0 -36v6" stroke="#163440" stroke-width="3"/>`)}
<path d="M-21 7 0 0v-25" fill="none" stroke="#213644" stroke-width="4"/><path d="M0 0 22 23" stroke="#bd563c" stroke-width="2"/><circle r="4" fill="#943c2d"/></g>
<g transform="translate(490 53)"><rect width="75" height="98" fill="#e4b268"/><rect x="4" y="4" width="67" height="90" fill="#163543"/>
<text x="37" y="37" text-anchor="middle" font-size="18" fill="#f3deae" lang="bn">কাউন্টার</text><text x="37" y="80" text-anchor="middle" font-size="39" font-family="Georgia" fill="#ffd295">02</text></g>
<path d="M300 0v30" stroke="#111f34" stroke-width="8"/>
<g transform="translate(300 38) scale(1 .22)"><g class="fan">${repeat(3,i=>`<path transform="rotate(${i*120})" d="M-5 -4 117 -22Q140 0 115 20L0 5" fill="#4d6767" stroke="#102634" stroke-width="5"/>`)}</g></g>
<ellipse cx="300" cy="41" rx="23" ry="9" fill="#1b303f"/>
<path d="M698 45V9h48v36" fill="#273443"/><rect id="lamp" x="703" y="16" rx="4" width="38" height="20" fill="#ffb655"/>
<g id="clerk">
<path d="M468 406q4-97 44-119l68-32 85 13q79 21 95 88v74" fill="#64b3ae"/>
<path d="M640 284l-34 42 4 89h-22l-11-97 12-33" fill="#264a57"/>
<path d="M552 273l28 37 16-25 23 30 44-48-25-10-66-5" fill="#bee0c7"/>
<path d="M572 241v25l23 20 38-24v-67" fill="#a25b40"/>
<path d="M552 158q15-49 80-8l4 58-39 47q-20 12-43-1l-9-29-13-5 13-24" fill="#d9905e"/>
<path d="M545 183q-22-26 8-33 18-38 66-19 40 5 39 47l-25 60-5-35-16 4-10-41q-39 19-57 6" fill="#161e2f"/>
<path d="M543 222q11 10 28 10l39-21 19-6-3 30-29 25q-36 22-49-6z" fill="#352636"/>
<ellipse cx="623" cy="203" rx="12" ry="15" fill="#d9905e"/>
<path d="M550 190h31v18q-15 11-26 1zM582 193l33 3m-68-1h-9" stroke="#152539" stroke-width="4" fill="none"/>
<circle cx="559" cy="199" r="4" fill="#1d2534"/>
<path d="M556 238q11 4 19-2" fill="none" stroke="#eda674" stroke-width="3"/>
<path d="M717 321q-32-13-40 22l-28 42-88-15-8 27 125 23 43-53" fill="#d9905e"/>
<path d="M680 346l-16 23 49 23 21-50q-33-22-54 4" fill="#98cbbc"/>
</g>
<path d="M0 377H760v133H0" fill="#643448"/><path d="M0 378h760v55H0" fill="#ca7550"/>
<path d="M0 434h760" stroke="#f3af63" stroke-width="6"/>
${repeat(24,i=>`<path d="M${i*33} 451v59" stroke="#44283b" stroke-width="4"/>`)}
<path d="M378 404l24-38h70l22 38" fill="#112837"/>
<rect x="308" y="254" width="244" height="127" rx="12" fill="#0d202e" stroke="#597671" stroke-width="5"/>
<rect x="323" y="269" width="214" height="95" rx="5" fill="url(#glass)"/>
<g class="screen" fill="#f6d585" text-anchor="middle"><text x="430" y="297" font-family="monospace" font-size="17">BALANCE</text>
<text x="430" y="342" font-size="42" font-weight="bold">৳1,800</text></g>
<g transform="translate(618 407) skewX(-25)"><rect x="-60" y="-15" width="136" height="33" rx="5" fill="#202f39"/>${repeat(10,i=>`<path d="M${i*12-50} -6v6m0 5v6" stroke="#799392" stroke-width="8"/>`)}</g>
<g id="mina">
<path d="M16 510Q7 373 87 321l94-63q64 20 89 96l39 156" fill="#a73540"/>
<path d="M156 154q28-51 79 16l10 31 11 14-11 6q2 45-38 47l-42-13" fill="#cf8557"/>
<path d="M198 186q17-13 34-1" stroke="#422532" stroke-width="5" fill="none"/>
<path d="M223 200q4-6 13-3" stroke="#362539" stroke-width="3" fill="none"/><circle cx="231" cy="199" r="4" fill="#322033"/>
<path d="M228 237l15-3" stroke="#8e3738" stroke-width="4"/>
<path d="M231 167q-46-7-52 52l-47 16 8-77 61-24" fill="#312132"/>
<path id="cloth" d="M15 436Q32 379 65 321L99 183Q111 91 197 111q35 7 43 57l-35-16q-33 27-17 74 15 36 57 50l-27 44 46 135-100-46-96 55z" fill="#ad3842"/>
<path d="M239 166q-38-69-94-22-19 31 2 98 26 59 92 50l-36 44q-53-5-80-47L77 394l-57 36 80-227q12-132 114-80" fill="#db4e42"/>
<use href="#cloth" fill="url(#scarf)" opacity=".17"/>
<path d="M207 151q-42 33-20 83 18 30 57 42m-124 14q43 59 99 31" stroke="#ffbe65" stroke-width="6" fill="none"/>
<path d="M113 344l-28 101 131 65H48Q24 417 113 344" fill="url(#scarf)"/>
<g class="hand">
<path d="M222 460l80-73 26 18-57 90" fill="#c4794d"/>
<g transform="translate(287 324) rotate(-13)"><rect width="49" height="89" rx="9" fill="#162735" stroke="#ebb575" stroke-width="3"/><rect x="6" y="10" width="37" height="67" fill="#739c99"/>
<path d="M12 23h24M12 33h17" stroke="#d4d8a0" stroke-width="4"/></g>
<path d="M296 409q-11-25-7-42 8-14 14 3l9 13 28-15q18-5 6 23l-24 30" fill="#de9360"/>
<path d="M144 407q-4-71 48-50 35 7 40 77l37-26 32 45-62 57h-77" fill="#ef8651"/>
<path d="M237 428l34 44m-24-53 35 43" stroke="#98353e" stroke-width="5"/>
</g></g>
<rect class="blackout" width="760" height="510" fill="#0a1526" opacity="0"/>
<circle cx="739" cy="26" r="5" fill="#ff8b59"/>
</svg>`
}
