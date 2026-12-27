const repeat = (n, draw) => Array.from({length:n},(_,i)=>draw(i)).join('')
const colors = ['#e45232','#ffe09c','#288778','#eea449','#555379','#d77978']
function person(x,y,i,scale=1){
  const cloth=colors[i%6], skin=['#ad593c','#d28a58','#874630'][i%3]
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <ellipse cx="6" cy="0" rx="25" ry="5" fill="#432f34" opacity=".28"/>
    <path d="M-9 -49L-12 -5h-7M9 -50L11 -5h-7" fill="none" stroke="#162f42" stroke-width="9" stroke-linecap="round"/>
    <path d="M-15 -73Q-1 -85 13 -71L19 -32H-18Z" fill="${cloth}"/>
    <path d="M-6 -86v12h11v-12" fill="${skin}"/>
    <circle cy="-91" r="13" fill="${skin}"/>
    <path d="M-14 -92Q-17 -109 2 -106Q18 -105 13 -84L5 -80L3 -96Z" fill="#1d2935"/>
    <circle cx="-8" cy="-91" r="1.4"/>
    ${i%3===0?'<path d="M-14 -94Q-13 -116 10 -104Q16 -100 17 -83L29 -43L12 -50L-8 -77Q10 -81 0 -98Z" fill="#982f31"/>':''}
    <path d="M8 -68L-1 -53L-21 -62" fill="none" stroke="${skin}" stroke-width="7" stroke-linecap="round"/>
    <path d="M8 -68L2 -57" stroke="${cloth}" stroke-width="10"/>
    ${i%2===0?'<path d="M-21 -59l-6 -15" stroke="#122636" stroke-width="7"/>':'<path d="M-12 -72L14 -46" stroke="#413448" stroke-width="4"/><rect x="2" y="-51" width="19" height="21" rx="4" fill="#463544"/>'}
  </g>`
}

export function scene(){
  return `<svg viewBox="0 0 820 420" aria-hidden="true">
  <defs>
    <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#599ab3"/><stop offset=".54" stop-color="#ffe6ae"/><stop offset="1" stop-color="#eea874"/></linearGradient>
    <pattern id="slats" width="8" height="9" patternUnits="userSpaceOnUse"><path d="M0 8H8" stroke="#345664" stroke-width="3"/></pattern>
    <clipPath id="window"><rect x="48" y="179" width="208" height="110"/></clipPath>
  </defs>
  <rect width="820" height="420" fill="#102f3b"/>
  <g id="scene">
  <rect width="820" height="420" fill="url(#sky)"/>
  <circle cx="581" cy="118" r="57" fill="#fff1b6"/>
  <path d="M389 103h145l-48 -6h-57zM590 146h178l-80 -7h-35z" fill="#fff3d4" opacity=".75"/>
  ${repeat(19,i=>`<g transform="translate(${i*47} ${145+(i*43)%79})"><rect width="52" height="160" fill="${i%2?'#718c8d':'#859f99'}"/><path d="M12 0v-14h23v14M5 17h35M5 32h35" stroke="#5f8287" stroke-width="6"/></g>`)}
  <g stroke="#223f4e" fill="none"><path d="M421 288V30m-29 16h60" stroke-width="7"/><path d="M0 0Q190 90 421 42Q564 108 820 3M0 14Q220 110 421 47Q631 122 820 32" stroke-width="2"/>
  <path d="M504 62q8 -7 16 0q5 -8 14 -7m12 -19q6 -5 10 0q5 -7 12 -6" stroke-width="3"/></g>
  <rect y="279" width="820" height="141" fill="#c77f5a"/>
  <path d="M0 325L820 291V420H0Z" fill="#edb77e"/>
  <path d="M0 339L820 300M135 420L437 309M553 420L585 306" stroke="#cd976c" stroke-width="3"/>
  <g transform="translate(483 157)"><g id="bus">
  <rect width="398" height="133" rx="24" fill="#f9e3ae"/>
  <path d="M0 80H400V128H0Z" fill="#a42b25"/>
  <path d="M0 91H138L225 71H400V82L225 84L142 105H0Z" fill="#ed6930"/>
  <rect x="8" y="13" width="120" height="63" rx="9" fill="#153e4a"/>
  <path d="M24 68L55 20H78L49 68ZM60 68L89 20H96L67 68" fill="#85baca" opacity=".6"/>
  ${repeat(6,i=>`<rect x="${136+i*45}" y="14" width="40" height="53" rx="4" fill="#235465"/>`)}
  <path d="M9 110H33M98 110H125" stroke="#fff4aa" stroke-width="10"/>
  ${repeat(2,i=>`<circle cx="${155+i*161}" cy="128" r="22" fill="#132d39"/><circle cx="${155+i*161}" cy="128" r="10" fill="#839292"/>`)}
  </g></g>
  <path d="M0 54H295V333H0Z" fill="#174251"/><path d="M0 311H290V347H0Z" fill="#112e3b"/>
  <rect x="36" y="164" width="230" height="137" fill="#102936"/>
  <g clip-path="url(#window)">
  <rect x="48" y="179" width="208" height="110" fill="#ffd17c"/>
  ${person(151,322,2,1.15)}
  <g id="shutter"><rect x="48" y="179" width="208" height="110" fill="#527982"/><rect x="48" y="179" width="208" height="110" fill="url(#slats)"/></g>
  </g>
  <path d="M101 181V288M205 181V288" stroke="#263d44" stroke-width="5"/>
  <path d="M24 293H278" stroke="#ea9747" stroke-width="11"/>
  <path d="M0 129H303L324 171H0Z" fill="#ffdf9a"/>
  ${repeat(7,i=>`<path d="M${i*45} 129h24l15 42h-26Z" fill="#cd492e"/>`)}
  <rect y="62" width="293" height="62" fill="#f5bb55"/>
  <text x="146" y="103" fill="#132f3b" font-family="Georgia,serif" font-weight="bold" font-size="30" text-anchor="middle">GABTOLI</text>
  <path d="M0 53H306" stroke="#102e3b" stroke-width="14"/>
  ${person(398,323,1,.94)}
  <g id="crowd">${repeat(9,i=>person(460+i*49,327+i%2*23,i+2,1+i%2*.15))}</g>
  ${person(295,378,0,1.6)}
  <g stroke="#5f342f" stroke-width="4"><path d="M341 341V304h14v37" fill="none"/><rect x="321" y="333" width="50" height="49" rx="7" fill="#db7f2a"/><path d="M334 334V382M356 334V382"/></g>
  <g id="foreground">${repeat(6,i=>person(441+i*75,396+i%2*9,i+4,1.28))}</g>
  </g>
  <g id="bars"></g></svg>`
}
