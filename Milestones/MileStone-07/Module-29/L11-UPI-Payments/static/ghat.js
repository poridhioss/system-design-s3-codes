export const script = [
  [
    'Kolkata · 5:32 PM',
    'An evening at Prinsep Ghat',
    'Two cruise tickets. One bank account. What happens if Riya pays again?'
  ],
  ['Riya', 'আজ আকাশটা কী সুন্দর, তাই না?', "The sky looks so beautiful today, doesn't it?"],
  [
    'Shajal',
    'হ্যাঁ, অনেকদিন পর এমন একটা বিকেল পেলাম।',
    "It's been a long time since we had an evening like this."
  ],
  ['Tea seller', 'গরম চা! ভাঁড়ে চা!', 'Hot tea! Tea in clay cups!'],
  ['Child', 'দাদা, একটা গোলাপ নেবেন?', 'Dada, would you like a rose?'],
  ['Shajal', 'তোমার জন্য।', 'For you.'],
  ['Riya', 'চলো না, একটু নৌকায় ঘুরে আসি?', 'Shall we go for a little boat ride?'],
  [
    'গোধূলি জলযাত্রা · Godhuli Jaljatra',
    'Two tickets for ₹500',
    'Riya scans the cruise QR with PhonePe. Her bank reports a ₹500 debit. The app still says “Processing”.'
  ],
  ['Merchant', 'দিদি, এখনও পেমেন্টটা দেখাচ্ছে না।', "Didi, the payment isn't showing yet."],
  [
    'Riya',
    'টাকা তো কেটে গেছে। পেটিএম দিয়ে আবার দেব?',
    'The money has already been deducted. Should I pay again through Paytm?'
  ],
  [
    'Shajal',
    'দুটোতেই তো একই ব্যাংক অ্যাকাউন্ট, তাই না?',
    "Both apps use the same bank account, don't they?"
  ],
  [
    'Prinsep Ghat · Dusk',
    'জীবনটা শুধু হিসেবের খাতা নয়। মাঝে মাঝে একটু থেমে সূর্যাস্তটাও দেখতে হয়।',
    'Life is more than a book of accounts. Sometimes, we need to pause and watch the sunset too.'
  ]
]
export function scene() {
  let seed = 31
  const rand = (n) => ((seed = (seed * 16807) % 2147483647) / 2147483647) * n
  return `<svg class="scene" viewBox="0 0 1440 760" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Riya in a gold-trimmed red Benarasi and Shajal in a white Punjabi at Prinsep Ghat, beside the Hooghly and Vidyasagar Setu.">
 <defs>
 ${Object.entries({
   sky: ['#4b345c', '#bc5566', '#f98250', '#ffcb77'],
   water: ['#ffae68', '#d27265', '#79455d', '#234352'],
   stone: ['#bb7066', '#603448', '#33213b'],
   skin: ['#a84a48', '#df8359', '#ffbb71'],
   ivory: ['#fff6d3', '#fff2dc', '#c29d9e'],
   sari: ['#5e1035', '#bd143c', '#f35241']
 })
   .map(
     ([name, colors]) =>
       `<linearGradient id="${name}" ${['sky', 'water', 'stone'].includes(name) ? 'x2="0" y2="1"' : ''}>${colors.map((c, i) => `<stop offset="${i / (colors.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`
   )
   .join('')}
 <radialGradient id="glow"><stop stop-color="#ffe4a7"/><stop offset="1" stop-color="#f95c31" stop-opacity="0"/></radialGradient>
 <pattern id="brocade" patternUnits="userSpaceOnUse" width="19" height="22"><path d="M9 1l4 7 -4 5 -4 -5Z" fill="#f7bb58"/></pattern>
 <g id="rose"><path d="M0 14L-11 -43M-4 -6Q9 -8 12 -22Q-6 -20 -4 -6M-5 -17Q-20 -13 -26 -32Q-7 -32 -5 -17" stroke="#385539" stroke-width="3" fill="#577345"/><path d="M-10 -33Q-32 -39 -26 -57L-18 -55Q-10 -69 0 -56L5 -59Q9 -37 -10 -33" fill="#b70936" stroke="#fc4c47" stroke-width="3"/><path d="M-22 -52Q-14 -51 -5 -43Q-9 -56 0 -55" stroke="#fd8374" fill="none" stroke-width="3"/></g>
 <g id="boat"><path d="M-51 -22Q-40 -43 3 -33L29 -7H-53Z" fill="#603446"/><path d="M-53 -19Q-30 -44 -15 -28L-6 -6H-53Z" fill="#352036"/><path d="M-80 -20Q-8 5 75 -28L48 -1Q0 11 -62 0Z" fill="#2e2336"/><path d="M-79 -18Q-9 4 73 -25" stroke="#da8052" stroke-width="3" fill="none"/><path d="M35 -7v-39M-40 15L45 -33" stroke="#352036" stroke-width="4"/><circle cx="36" cy="-49" r="5" fill="#39223a"/></g>
 <g id="lamp"><path d="M0 0V-223M-8 0l5 -67H3L8 0" stroke="#282439" stroke-width="7"/><path d="M-14 -225l-5 -42h38l-5 42Z" fill="#ffda81" stroke="#372336" stroke-width="5"/><path d="M-23 -267L0 -288L23 -267Z" fill="#282439"/><circle class="light" cy="-246" r="70" fill="url(#glow)"/></g>
 </defs>
 <rect width="1440" height="400" fill="url(#sky)"/>
 <circle cx="653" cy="266" r="355" fill="url(#glow)"/>
 <circle cx="653" cy="259" r="87" fill="#ffdf87"/>
 ${many(45, () => {
   let x = rand(1440),
     y = rand(280)
   return `<path d="M${x} ${y}q${rand(75)} -11 ${rand(220) + 65} -3Z" fill="#ffd198" opacity=".25"/>`
 })}
 <g fill="#8d4556">${many(116, (i) => `<rect x="${i * 13}" y="${321 + rand(43)}" width="${12 + rand(19)}" height="62"/>`)}</g>
 ${bridge(265, 55, 1.05)}${bridge(888, 146, 0.78)}
 <path d="M0 259L1440 337V350L0 280Z" fill="#402b43"/><path d="M0 255L1440 333" stroke="#4f3247" stroke-width="3"/>
 <g class="traffic">${many(53, (i) => `<circle cx="${i * 30 - 60}" cy="${250 + (i * 30 - 60) * 0.054}" r="2.6" fill="#ffe6a0"/>`)}</g>
 <g class="birds">${many(9, () => `<path transform="translate(${465 + rand(342)} ${38 + rand(142)}) scale(${0.38 + rand(0.75)})" d="M-18 -5Q-5 -7 0 0Q5 -10 19 -11Q9 -7 0 6Z" fill="#302039"/>`)}</g>
 <rect y="369" width="1440" height="265" fill="url(#water)"/>
 <g class="ripples">${many(610, (i) => {
   const y = rand(233),
     x = i % 3 ? rand(1550) - 50 : 653 + (rand(2) - 1) * (68 + y * 0.44)
   return `<path d="M${x} ${372 + y}h${rand(63) + 4}" stroke="${Math.abs(x - 653) < 87 + y * 0.27 ? '#ffdf83' : i % 2 ? '#633751' : '#f9a279'}" opacity="${0.28 + rand(0.67)}" stroke-width="${1 + rand(3)}"/>`
 })}</g>
 ${[140, 440, 762, 1150].map((x, i) => `<g transform="translate(${x} ${405 + 18 * i}) scale(${0.42 + i * 0.14})"><use class="bob" href="#boat"/></g>`).join('')}
 <g class="ferry"><g transform="translate(502 508)"><g class="bob">
 <path d="M-156 -86H94V-37H-156Z" fill="#fbd497"/><path d="M-104 -90V-125H12L33 -89Z" fill="#ffdda5"/>
 <path d="M-177 -88H112M-113 -124H17" stroke="#48283d" stroke-width="8"/>
 <path d="M-35 -125v-41l-32 9 32 9" stroke="#6c3442" fill="#b02a36" stroke-width="3"/>
 ${many(11, (i) => `<rect x="${-148 + i * 22}" y="-80" width="17" height="23" rx="4" fill="#382940"/>`)}
 <path d="M-199 -51Q-32 -31 151 -70L103 -4H-156Z" fill="#233149"/><path d="M-177 -28Q-70 -9 134 -47" stroke="#ec6747" stroke-width="6" fill="none"/>
 ${many(5, (i) => `<circle cx="${-83 + i * 40}" cy="${-41 - i * 3}" r="9" fill="none" stroke="#efa05d" stroke-width="5"/>`)}
 </g></g></g>
 <g fill="#dab099" stroke="#ffe2b9" stroke-width="4">${[1246, 1324, 1404].map((x) => `<path d="M${x} 124h46l-5 422h-36Z"/><path d="M${x - 10} 137h66v17h-66Z"/>`).join('')}
 </g><path d="M1188 106L1393 25L1490 56V133H1188Z" fill="#fdd89d"/><path d="M1188 106h265M1192 120h255" stroke="#ab6657" stroke-width="7"/>
 <path d="M0 562L1440 541V760H0Z" fill="url(#stone)"/>
 ${many(29, (i) => `<path d="M${i * 55} 554L${i * 122 - 807} 760" stroke="#ffc49a" opacity=".23"/>`)}
 <path d="M0 609H1440M0 691H1440" stroke="#e68768" opacity=".27"/>
 <path d="M0 543H1440M0 586H1440" stroke="#35283d" stroke-width="7"/>
 ${many(23, (i) => `<rect x="${i * 67}" y="543" width="6" height="74" fill="#372539"/>`)}
 <use href="#lamp" x="1175" y="598"/><use href="#lamp" x="147" y="610"/>
 ${walker(1145, 488, 0.84, '#3d4550')}${walker(1182, 496, 0.77, '#bf6254')}${walker(192, 489, 0.87, '#b78468')}${walker(233, 496, 0.76, '#883648')}
 <g transform="translate(320 540)" stroke="#372337" stroke-width="10"><path d="M-65 0H55M-65 26H55M-60 26v37M50 26v37"/><path d="M12 -30L1 16L24 21L34 54" fill="none" stroke-width="20"/><circle cx="14" cy="-47" r="13" fill="#cf977d"/></g>
 <g class="seller">${walker(571, 462, 1.64, '#c8834e', true)}</g>
 ${faces()}
 <g class="present"><path d="M1019 401L985 475L888 515" stroke="#f7dcc5" stroke-width="30" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M887 516l-23 8" stroke="#df8b54" stroke-linecap="round" stroke-width="19"/><path d="M815 528l54 -16 7 24 -54 16Z" fill="#9ad7b1" stroke="#385753" stroke-width="3"/></g>
 <g class="kids">${walker(728, 559, 1.36, '#387e7c')}${walker(778, 532, 1.65, '#ebb14e')}<path d="M758 614h86l-14 34h-60Z" fill="#bd6c34"/>${many(4, (i) => `<use href="#rose" transform="translate(${775 + i * 16} 610) scale(.53)"/>`)}</g>
 <g class="foregroundGift" transform="translate(998 448)"><g class="flower"><use href="#rose"/></g><g class="cell"><rect x="-10" y="-63" width="38" height="69" rx="7" fill="#271f37" stroke="#ffe1a2" stroke-width="2"/><rect x="-6" y="-58" width="30" height="52" fill="#662ba3"/><text x="9" y="-25" font-size="20" fill="white" text-anchor="middle">₹</text></g></g>
 <g class="counter" transform="translate(1163 325)" role="img" aria-label="A ticket seller offers two tickets at a wooden table with a QR stand">
 <ellipse cx="122" cy="369" rx="142" ry="18" fill="#321d35" opacity=".55"/>
 <path d="M85 204H190L174 357H147L132 252L110 355H78Z" fill="#2c263d"/>
 <path d="M78 347l-28 14q-3 8 54 3l5 -17m37 0 -16 15h50l-7 -15" fill="#231932"/>
 <path d="M117 60L114 89L146 108L160 75L155 45" fill="#aa5441"/>
 <path d="M108 81L74 96L64 145L80 153L77 230H198L187 158L207 149L192 102L159 79L138 105Z" fill="#24565a" stroke="#183a48" stroke-width="3"/>
 <path d="M109 75L101 98L126 118L137 105L159 125L175 92L161 75L138 105Z" fill="#51817c"/>
 <path d="M138 105V216M159 140h23v22l-12 5 -11 -5Z" stroke="#86a095" fill="none" stroke-width="2"/>
 ${many(4, (i) => `<circle cx="144" cy="${127 + i * 19}" r="2.4" fill="#ffdfab"/>`)}
 <path d="M102 19L99 39L90 53L100 57Q101 82 120 81L148 68L161 39L142 9Z" fill="url(#skin)"/>
 <path d="M103 30Q81 4 117 -2Q159 -9 170 13L164 48L148 60L148 35L135 41L130 20Q107 17 103 30" fill="#282037"/>
 <path d="M109 5Q141 -6 159 14M145 24L151 41" fill="none" stroke="#8d6d6d" stroke-width="4"/>
 <ellipse cx="151" cy="44" rx="6" ry="10" fill="#c0744d"/>
 <path d="M100 33q9 -5 18 0M101 39h-9M121 39L147 34" fill="none" stroke="#39223b" stroke-width="3"/>
 <rect x="99" y="36" width="23" height="14" rx="6" fill="#fff4cb" fill-opacity=".3" stroke="#38243a" stroke-width="2"/>
 <circle cx="108" cy="42" r="2.8" fill="#351c32"/>
 <path d="M100 59q10 -5 26 6l-22 -2Z" fill="#3b2535"/><path d="M106 66q7 5 12 1" fill="none" stroke="#74333a" stroke-width="2"/>
 <path d="M192 155L198 185L140 198" fill="none" stroke="#bd6b4d" stroke-width="22" stroke-linejoin="round" stroke-linecap="round"/>
 <g class="ticketHand"><path d="M77 146L57 175L10 147" fill="none" stroke="#d3875b" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
 <g transform="translate(-8 123) rotate(-13)">
 <path d="M-12 0h62v28h-62Z" fill="#fff1ba" stroke="#b1543f" stroke-width="2"/>
 <path d="M28 1v26M-6 7h27M-6 14h21" stroke="#9b3938" stroke-width="3" stroke-dasharray="4 2"/>
 </g><ellipse cx="16" cy="143" rx="12" ry="6" fill="#e39b60"/></g>
 <path d="M20 226v137h14l7 -137M225 226l5 136h15l-1 -136" fill="#64343c" stroke="#412336" stroke-width="3"/>
 <path d="M-4 216L17 190H236L259 216Z" fill="#e19a5a"/><rect x="-4" y="216" width="263" height="16" rx="3" fill="#804136"/>
 <path d="M-4 217h263" stroke="#ffcb84" stroke-width="4"/>
 <rect x="42" y="229" width="178" height="81" rx="3" fill="#74223c" stroke="#e9ad64" stroke-width="3"/>
 <text x="131" y="258" text-anchor="middle" fill="#ffdfad" font-size="20">গোধূলি জলযাত্রা</text>
 <text x="131" y="293" text-anchor="middle" fill="#fff4dd" font-size="26" font-weight="600">₹250 × 2</text>
 <path d="M22 210L32 148H92L103 210Z" fill="#6b3e47"/>
 <rect x="26" y="146" width="62" height="64" rx="3" fill="#fff7db"/>
 ${many(121, (i) => {
   const x = i % 11,
     y = Math.floor(i / 11)
   return (x < 3 && y < 3) || (x > 7 && y < 3) || (x < 3 && y > 7) || rand(2) > 1
     ? `<rect x="${32 + x * 4.5}" y="${153 + y * 4.5}" width="4.6" height="4.6" fill="#34283d"/>`
     : ''
 })}
 <path d="M158 196h56l11 15h-60Z" fill="#ffe3a1" stroke="#a86547" stroke-width="2"/><path d="M175 202h34m-29 5h31" stroke="#bd7257" stroke-width="2"/>
 </g>
 <g class="leaves">${many(195, (i) => {
   const x = rand(440)
   return `<ellipse transform="translate(${i % 2 ? x : 1440 - x} ${rand(168) * (1 - x / 440) - 17}) rotate(${rand(150)})" rx="${16 + rand(52)}" ry="${7 + rand(24)}" fill="${['#241c32', '#3d243c', '#492738', '#362038'][i % 4]}"/>`
 })}</g>
 </svg>`
}
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('')
function bridge(x, y, s) {
  return `<g transform="translate(${x} ${y}) scale(${s})">
 ${many(14, (i) => [-1, 1].map((sign) => `<path d="M0 ${i * 9} L${sign * (370 - 23 * i)} ${206 + sign * (370 - 23 * i) * 0.054}" stroke="#4d3452" stroke-width="1.45"/>`).join(''))}
 <path d="M-6 -7H5L14 194H-13Z" fill="#412c49"/><path d="M-3 12H1L6 185H-7Z" fill="#ba675c"/>
 <path d="M-17 191H17V281H-17Z" fill="#49334c"/><path d="M-25 260h50l8 25h-66Z" fill="#392940"/>
 <circle r="3" cy="-8" fill="gold"/></g>`
}
function walker(x, y, size, shirt, tea = false) {
  return `<g transform="translate(${x} ${y}) scale(${size})"><g class="walk">
 <g stroke="#2e2538" stroke-width="8" stroke-linecap="round" fill="none"><path class="leg" d="M0 56L-4 79L-10 100h7"/><path class="leg other" d="M4 56L8 85L14 100h6"/></g>
 <path d="M-10 23Q-4 13 8 18L15 67L-15 64Z" fill="${shirt}"/><ellipse rx="9" ry="12" cy="9" fill="#86413d"/>
 <path d="M-8 16Q-17 -8 8 -3L11 3L-3 5L-4 16Z" fill="#2b2032"/>
 <path d="M5 30L8 46L24 49" fill="none" stroke="#a85d48" stroke-linecap="round" stroke-width="6"/>
 ${tea ? `<path d="M15 64Q26 33 37 64L47 57L38 72H14Z" fill="#404356"/><path d="M22 63H35" stroke="#ffe799" stroke-width="3"/><path class="steam" d="M48 56q-8 -10 0 -16t0 -16" fill="none" stroke="white" stroke-width="3"/><path d="M-14 44h14v15h-14z" fill="#cf7556"/>` : ''}
 </g></g>`
}
function faces() {
  return `<g id="couple">
 <use class="aboard" href="#rose" x="995" y="447"/> <ellipse cx="1027" cy="710" rx="205" ry="21" fill="#341e36" opacity=".55"/>
 <g transform="translate(933 302)">
 <path d="M-11 62Q-61 69 -66 7Q-60 -42 -12 -42Q25 -39 26 11L1 60Z" fill="#2c192f"/>
 <g class="hair"><path d="M-49 8Q-92 37 -78 80T-110 179Q-70 173 -56 137Q-57 154 -68 166Q-17 140 -23 66Z" fill="#25182b"/>
 <path d="M-57 22Q-103 96 -61 99M-46 46Q-53 121 -111 134" stroke="#583047" stroke-width="3" fill="none"/></g>
 <path d="M-27 38L-28 76L-46 96L12 108L-1 59Q21 63 20 40L30 33L19 19Q14 -16 -21 -14L-37 27Z" fill="url(#skin)"/>
 <path d="M-45 0Q-8 22 7 -19Q-28 -48 -55 -14L-53 27Z" fill="#25182b"/>
 <path d="M-17 34Q-7 36 -4 14L-1 18L-6 55" fill="#9a4748" opacity=".38"/>
 <path d="M3 14q6 -6 13 -2M4 21q7 3 13 -2" stroke="#311529" stroke-width="2.4" fill="none"/>
 <path d="M10 42l10 -2q-3 8 -10 2" fill="#9c173e"/>
 <circle cx="-29" cy="34" r="6" fill="#ffc866"/><path d="M-29 36l-6 13h13Z" fill="#ffe192"/>
 <path d="M-53 83Q-34 63 -10 76L20 115L6 173L54 394L-97 407L-53 215L-61 154Z" fill="url(#sari)"/>
 <path d="M-23 79L23 117L-61 206L-77 166Z" fill="#b72139" stroke="#efb247" stroke-width="6"/>
 <path d="M-49 192L11 176L43 383L-74 392Z" fill="url(#brocade)"/>
 ${many(6, (i) => `<path d="M-22 197L${-71 + i * 20} 388" stroke="#620e30" opacity=".62" stroke-width="5"/>`)}
 <path d="M-82 384Q-5 391 50 375" stroke="#dc9735" stroke-width="14" fill="none"/>
 <path class="drape" d="M-38 77Q-99 88 -97 175Q-94 243 -152 302Q-104 324 -69 290L-20 133Z" fill="url(#sari)" stroke="#efb75a" stroke-width="5"/>
 <path d="M-42 135Q-28 165 -8 185L65 146" stroke="#be6651" stroke-linecap="round" stroke-linejoin="round" stroke-width="21" fill="none"/>
 <path d="M-56 142L-28 128L-39 93Q-71 82 -56 142" fill="#8e1434" stroke="#ffb647" stroke-width="3"/>
 <path d="M40 150l9 17m-3 -20l9 17" stroke="#ffd96b" stroke-width="4"/>
 </g>
 <g transform="translate(1080 263)">
 <path d="M-46 242L-18 242L-30 427L-66 427Z M5 244H50L65 424L33 427Z" fill="#ead3c8"/>
 <path d="M-65 419L-100 436L-99 443H-26L-29 418M35 419L6 439H72L64 416" fill="#32213a"/>
 <path d="M-27 31L-16 84L-32 100L35 108L23 20" fill="url(#skin)"/>
 <g class="head"><path d="M-39 3L-39 27L-51 42L-41 45L-36 64Q-24 75 6 52L21 21L14 -19Z" fill="url(#skin)"/>
 <path d="M-43 3Q-65 -13 -42 -37Q-41 -24 -23 -35Q27 -56 39 -8Q45 15 19 44L9 35Q13 13 2 18L-4 36L-11 1Q-34 11 -43 3" fill="#241a30"/>
 <path d="M-38 54Q-16 63 1 32Q-1 58 -21 69Q-42 83 -38 54" fill="#432134"/>
 <path d="M-38 18q7 -5 15 1m-15 5q7 4 12 1m-12 25l10 -2" fill="none" stroke="#32192c" stroke-width="2.8"/></g>
 <path d="M-29 78L9 92L27 69L68 96L46 188L71 325L-73 325L-56 175L-60 102Z" fill="url(#ivory)" stroke="#ffe8c1" stroke-width="2"/>
 <path d="M-28 75L-8 99L26 71L30 85L-5 112L-10 194L-19 194L-16 106L-34 90Z" fill="#f5e4cc" stroke="#c49978" stroke-width="2"/>
 ${many(5, (i) => `<circle cx="-12" cy="${115 + i * 16}" r="3" fill="#965444"/>`)}
 <path class="sleeve" d="M-56 111L-72 197L-63 286" stroke="#ddbbb2" fill="none" stroke-width="29" stroke-linecap="round"/>
 <g class="arm"><path d="M40 119L35 210L-46 201" stroke="#ce854e" stroke-width="32" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
 <path d="M42 117L36 207L-30 200" stroke="url(#ivory)" stroke-width="45" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
 <path d="M-42 185v30" stroke="#4a2836" stroke-width="9"/><circle cx="-42" cy="196" r="8" fill="#efbb65"/>
 <path d="M-42 197L-73 191" stroke="#d8895a" stroke-width="19" stroke-linecap="round"/>
</g>
 </g></g>`
}
