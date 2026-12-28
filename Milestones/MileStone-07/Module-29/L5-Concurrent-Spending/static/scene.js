// A street in two halves. The sky and shop signs stay fixed during playback.
function person(x,y,scarf,mina=false) {
  return `<g transform="translate(${x} ${y})">
    <path d="M-40 62Q-35 15 0 17Q35 15 40 62" fill="${scarf?'#e76953':'#287782'}"/>
    <path d="M-12 6v18l12 10 12-10V6" fill="#b56142"/>
    <ellipse cy="-5" rx="21" ry="25" fill="#d78a59"/>
    <path d="M-21 -3Q-33 -39 0 -37Q28 -39 21 -3L12 -23Q2 -12 -15 -15Z" fill="#192e3d"/>
    ${scarf?`<path d="M-36 42Q-36 -45 0 -41Q40 -44 36 42L13 27Q39 -19 0 -32Q-36 -12 -12 26L23 49L-2 57Z" fill="${mina?'#ffb952':'#6eb9c6'}"/>`:''}
    <path d="M-10 -4h1m18 0h1M-5 7q6 5 11 0" fill="none" stroke="#452e2a" stroke-width="3" stroke-linecap="round"/>
  </g>`
}
function shop(right,name) {
  const color=right?'#218578':'#d85b37'
  return `<g transform="translate(${right?446:14} 0)">
  <path d="M12 228V66H248V228" fill="#ffe2ad" stroke="#253c46" stroke-width="4"/>
  <rect x="24" y="125" width="212" height="100" fill="#254753"/>
  <rect x="10" y="47" width="240" height="54" rx="5" fill="#153941"/>
  <text x="130" y="83" font-size="30" font-weight="700" fill="#fff7d6">${name}</text>
  ${person(right?157:103,173,right)}
  ${Array.from({length:10},(_,i)=>`<path d="M${i*26} 99h26v27q-13 19 -26 0Z" fill="${i%2?'#fff1cb':color}"/>`).join('')}
  <path d="M0 223h260v53H0z" fill="${color}"/>
  ${name==='Medicine'?'<path d="M42 149h19v18h18v19H61v18H42v-18H24v-19h18z" fill="#98e3ce"/>':right||name==='To sister'?'<path fill="#ffdfa3" d="M35 155h45v68H35z"/><path d="M41 164h33m-33 9h33m-33 9h21" stroke="#b56542" stroke-width="3"/>':'<g fill="#efb953"><rect x="160" y="162" width="57" height="32" rx="6"/><path fill="#173744" d="M165 167h12v11h-12zm16 0h12v11h-12zm16 0h14v11h-14z"/><circle cx="171" cy="194" r="5"/><circle cx="205" cy="194" r="5"/></g>'}
  </g>`
}

export function street(names,costs,states,follow,balance,phase) {
  return `<svg viewBox="0 0 720 316" aria-hidden="true" text-anchor="middle" font-family="system-ui">
  <rect width="720" height="316" fill="#ffce91"/>
  <circle cx="360" cy="70" r="54" fill="#fff1bc"/>
  <path fill="#db9574" d="M0 115V20h40v20h60v40h32V30h60v58h78V60h28v42h20V85h22v95h40V99h18V77h32V29h40v66h80V58h50V18h39v39h81v133H0Z"/>
  <path d="M0 0Q360 116 720 0M0 22Q280 70 535 0" stroke="#48535a" fill="none" stroke-width="3"/>
  ${[260,280,299].map((x,i)=>`<path d="M${x} 50q-12 -20 -3 -11q8 4 8 -4q8 2 2 14" fill="#213b48" transform="translate(0 ${i*3})"/>`).join('')}
  <path d="M0 177H720V316H0Z" fill="#25505b"/>
  <path d="M0 296H720" stroke="#f5cc89" stroke-dasharray="38 24" stroke-width="5"/>
  ${shop(false,names.A)}${shop(true,names.B)}
  <rect x="291" y="91" width="138" height="192" rx="23" fill="#142e39" stroke="#fff0cc" stroke-width="4"/>
  <rect x="301" y="107" width="118" height="160" rx="15" fill="#fffbdf"/>
  <rect x="340" y="98" width="40" height="5" rx="3" fill="#97b8af"/>
  ${person(360,168,true,true)}
  <path d="M301 213h118v41q0 13 -13 13h-92q-13 0 -13 -13Z" fill="#006653"/>
  <text x="360" y="249" fill="white" font-size="28" font-weight="bold">Mina</text>
  ${['A','B'].map((id,i)=>`<g class="parcel" transform="translate(${i?452:268} 173)" opacity="${phase?1:0}">
  <circle r="22" fill="${i?'#98e3ce':'#ffc49e'}" stroke="#163740" stroke-width="3"/>
  <text y="9" font-size="26" font-weight="700" fill="#123540">${id}</text></g>`).join('')}
  </svg>
  ${['A','B'].map(id=>`<div data-name="${names[id]}" class="actor ${id.toLowerCase()} ${follow===id?'selected':''}"><b>${id} · ${costs[id]}</b><span>${states[id]}</span></div>`).join('')}
  <div class="balance">${balance}</div>`
}

// A conceptual cutaway. Only the amounts printed in the trace are shown.
export function cutaway(frame,t,money) {
  const locked=frame.wait
  const initial=t.initial||t.before.A
  const value=frame.report?.balances.MINA??frame.outside?.balance??initial.balance
  const label=frame.report?'Report':frame.outside?'Last read':'Opening'
  const computer=(x,id,color)=>{
    const waits=frame.states[id]==='Waiting'
    return `<g transform="translate(${x} 66)">
    <path d="M-72 54L0 26L72 54L0 84Z" fill="#366072"/>
    <path d="M-72 54L0 84L72 54v10L0 94L-72 64Z" fill="#081e2a"/>
    <path d="M-10 28h20l8 20h-36Z" fill="#85aeb5"/>
    <rect x="-57" y="-40" width="114" height="79" rx="8" fill="${color}"/>
    <rect x="-51" y="-34" width="102" height="63" rx="4" fill="#102737"/>
    <text y="10" font-size="33" fill="${color}">${id}</text>
    <path d="M-38 52h76l12 12h-100Z" fill="#a5c8cd"/>
    ${waits?'<g transform="translate(0 -16)"><path d="M-9 10V0a9 9 0 0 1 18 0v10" stroke="#ffcc67" stroke-width="5" fill="none"/><rect x="-16" y="7" width="32" height="26" rx="4" fill="#ffcc67"/><circle cy="19" r="4" fill="#142831"/></g>':''}
    </g>`
  }
  const plate=(y,title,amount,top,side,cls)=>`<g class="${cls}" transform="translate(320 ${y})">
    <path d="M-109 0v29a109 22 0 0 0 218 0V0Z" fill="${side}"/>
    <ellipse rx="109" ry="25" fill="${top}"/>
    <text y="9" font-size="29" fill="#112f38">${amount}</text>
    <text y="40" font-size="22" fill="#fff8df">${title}</text></g>`
  return `<svg viewBox="0 0 640 253" aria-hidden="true" font-family="system-ui" font-weight="700" text-anchor="middle">
    <defs><pattern id="grid" width="60" height="28" patternUnits="userSpaceOnUse"><path d="M0 14L30 0L60 14L30 28Z" fill="none" stroke="#356075"/></pattern></defs>
    <path d="M0 125L320 0L640 125V253H0Z" fill="url(#grid)"/>
    <path d="M96 149L190 105H450L544 149" stroke="#9ac6ce" stroke-dasharray="8 6" stroke-width="4" fill="none"/>
    ${computer(92,'A','#ffb58a')}${computer(548,'B','#84e7cc')}
    ${plate(132,label,money(value),'#ffeab6','#886032','base')}
    ${frame.pending?plate(44,'Pending',frame.pending,'#afe2ff','#30638c','floating'):''}
    ${locked?'<path d="M83 182H557" stroke="#ffbd58" stroke-dasharray="4 9" stroke-width="2"/>':''}
    <g transform="translate(320 220)"><path d="M-31 0Q0 -32 31 0Q0 32 -31 0Z" fill="#fcf9e8"/><circle r="11" fill="#137663"/><circle r="5" fill="#072337"/></g>
  </svg>`
}
