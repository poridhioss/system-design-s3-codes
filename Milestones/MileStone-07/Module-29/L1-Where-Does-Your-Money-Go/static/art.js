// Original artwork. All layers share a 900 by 530 view box.
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('')
const group=(x,y,s,art)=>'<g transform="translate('+x+' '+y+') scale('+s+')">'+art+'</g>'
const rect=(x,y,w,h,c,r=0)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+c+'" rx="'+r+'"/>'
const circle=(x,y,r,c)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'"/>'
const path=(d,c,stroke='none',w=1)=>'<path d="'+d+'" fill="'+c+'" stroke="'+stroke+'" stroke-width="'+w+'" stroke-linecap="round" stroke-linejoin="round"/>'
const label=(x,y,str,size,c)=>'<text text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" fill="'+c+'" x="'+x+'" y="'+y+'" font-size="'+size+'">'+str+'</text>'
const ink='#213b40',gold='#ffd16a',red='#ce4832',cream='#fff2cd',skin='#bb623f'
const flower=repeat(8,i=>'<g transform="rotate('+i*45+')">'+circle(0,-8,4,cream)+'</g>')+circle(0,0,6,gold)
const street='<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#72c8bf"/><stop offset=".6" stop-color="#ffdb90"/></linearGradient></defs>'+
rect(0,0,900,530,'url(#sky)')+circle(187,126,54,'#fff4c6')+
repeat(13,i=>rect(i*78,171+48*Math.sin(i*2),82,234,'#dfa46e'))+
group(188,245,1.2,rect(-18,-43,36,105,'#bc7558')+path('M-24 -43Q-23 -62 0 -77Q23 -62 24 -43Z','#ab6757')+rect(-1,-95,2,28,ink)+repeat(4,i=>rect(i*9-16,-36,5,24,'#784e46',3)))+
repeat(4,i=>group([0,65,118,243][i],[32,104,188,118][i],[1,.75,.47,.76][i],rect(-32,0,103,420,['#bf6647','#e18c4c','#f2b762','#db7b52'][i])+rect(-37,-5,114,12,'#993e36')+
repeat(4,j=>group(0,j*90,1,rect(-19,23,72,53,'#774338')+rect(-16,26,68,47,'#2e5652')+repeat(7,k=>rect(-16+k*10,26,3,47,'#e59758'))+rect(-29,69,95,6,'#863c32')+rect(-35,75,107,7,'#ffd087')))))+
path('M0 396L170 324L900 339V530H0Z','#e6ad76')+path('M0 492L180 329L0 427Z','#ffd491')+
repeat(16,i=>rect((i*127)%900,410+i%6*19,25+i*3,3,'#be7751',2))+
repeat(4,i=>path('M-20 '+(i*19)+' Q200 '+(174-i*23)+' 503 -12','none',ink,2))+
repeat(9,i=>group(37*i,16+i*(13-1.2*i),1,path('M0 0L19 5L7 27Z',[red,gold,'#178b80'][i%3])))+
rect(268,0,632,405,'#bc5836')+rect(290,74,565,312,ink)+
repeat(4,j=>group(310,113+j*57,1,repeat(15,i=>rect(i*35,2,26,44,['#ae513a','#e8a35c','#53817b','#da7249'][(i+j)%4],2)+rect(i*35+4,8,17,21,ink,2)+rect(i*35+6,34,13,3,gold))+rect(0,46,540,8,'#562d29')))+
rect(273,0,612,84,'#0b625c')+rect(282,6,594,3,gold)+label(580,55,'DHAKA  MOBILE',43,cream)+group(353,40,1.7,flower)+group(806,40,1.7,flower)+
repeat(19,i=>group(266+i*33,77,1,rect(0,0,33,43,i%2?cream:red,14)+rect(0,0,33,26,i%2?cream:red)))+
rect(860,120,40,289,'#853d31')+repeat(5,i=>rect(864,135+i*51,31,42,i%2?gold:'#f5b4a0'))+
path('M247 409H900V462H184Z','#995a44')+path('M250 391H900V423H217Z','#e8bc82')
function face(woman){
 return (woman?circle(-28,-20,26,ink)+path('M-38 -10Q-56 67 -12 86L8 41Z',ink):'')+
 rect(-12,16,25,36,skin,7)+circle(0,0,33,'#d67c4c')+
 path('M-29 -13 Q-10 -59 31 -25Q42 -16 31 1Q9 -6 7 -18Q-2 1 -30 4Z',ink)+
 circle(30,6,7,skin)+circle(-14,4,3,ink)+circle(12,4,3,ink)+
 path('M-20 -4l9 -2 M8 -6l9 2 M-6 18q8 5 15 -1','none',ink,2.8)+
 (woman?circle(31,15,5,gold)+circle(-1,-7,2,red):path('M-30 9Q-20 30 -9 19Q0 12 9 19Q20 28 31 6Q28 41 -1 39Q-28 39 -30 9',ink))
}
const mina=group(363,241,1.16,
 path('M-30 115L-34 182H-6L3 130L14 182H40L28 111Z',ink)+
 rect(-36,177,44,13,ink,6)+rect(13,177,45,13,ink,6)+
 path('M-45 132L-31 51Q-27 36 0 37Q27 36 34 52L52 132Z','#07877d')+
 repeat(7,i=>group(-28+i*11,120,.3,flower))+
 path('M-31 47Q-4 75 31 42L29 62Q4 84 -28 66L-42 142L-60 137Z','#ed5b37')+
 path('M-29 56L-29 94L1 106M31 55L47 86L76 72','none','#06665f',18)+
 path('M-12 99L9 105 M59 80L81 70','none','#d67c4c',13)+
 rect(0,83,21,36,ink,4)+rect(4,87,13,23,'#81dbd5',2)+face(true))
const agent=group(699,209,1.22,
 path('M-56 147L-42 50Q-33 36 0 38Q36 36 42 53L54 147Z','#ecaa41')+
 path('M-26 43L0 64L25 43M0 65V116','none','#fff1b5',4)+
 path('M36 60L43 100L-4 88M-32 56L-43 95L-67 88','none','#c97735',19)+
 path('M25 96L-8 87 M-43 95L-72 85','none','#ce7442',13)+face(false))
const note=rect(0,0,66,32,'#478054',2)+rect(3,3,60,26,'#b9dc89',2)+circle(14,16,8,'#508453')+label(42,21,'500',14,ink)
const front=rect(0,0,388,117,'#155451')+rect(10,9,368,97,'#277773',3)+
 repeat(5,i=>group(i*70+23,20,1,rect(0,0,57,72,ink,5)+rect(6,6,45,58,['#6db8a9','#df8252','#ffc960','#ed9a79','#4d91a1'][i],2)+circle(27,35,12,cream)))+
 path('M24 9H99L32 105H10V33ZM200 9H222L157 105H135Z','#ffffff30')+rect(0,104,388,13,'#683d32')
const wheel=circle(0,0,42,ink)+circle(0,0,36,cream)+circle(0,0,33,'#b98459')+
 repeat(12,i=>'<g transform="rotate('+i*30+')">'+rect(-1,-34,2,34,cream)+'</g>')+circle(0,0,6,ink)
const ride=group(16,0,1,wheel)+group(184,0,1,wheel)+
 path('M16 0L130 -10L165 -73L184 0M130 -10L107 -67H161','none','#1c6259',8)+
 path('M-27 -46L-51 -119Q-64 -188 10 -182Q78 -177 77 -109L64 -47Z',red)+
 path('M-43 -99H74L66 -64H-33Z','#078179')+group(13,-82,1.3,flower)+
 path('M-44 -119Q-57 -183 10 -173Q67 -167 70 -119Z','#ffbb38')+group(10,-145,1.6,flower)+
 path('M106 -68L140 -44L123 -12','none',ink,16)+path('M108 -74L125 -116L143 -80L159 -76','none','#175856',19)+circle(128,-136,18,skin)+rect(109,-152,39,10,ink,4)
const svg=body=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 530">'+body+'</svg>'

const line=(d,c,w=2)=>path(d,'none',c,w)
const rotate=(angle,x,y,body)=>`<g transform="rotate(${angle} ${x} ${y})">${body}</g>`
const tea = circle(0,0,100,'#d2ba91')+circle(-2,-5,100,'#fff8db')+
 circle(-2,-5,94,'#196e69')+circle(-2,-5,90,'#ffedcc')+
 repeat(22,i=>rotate(i*360/22,0,-5,group(0,-85,.48,flower.replaceAll(cream,'#21776e'))))+
 line('M60 -25Q124 -30 95 9Q86 21 60 21','#fff8d8',15)+
 circle(0,-4,70,'#b99165')+circle(-3,-10,68,'#fffdea')+circle(-3,-10,61,'#7e3417')+
 circle(-2,-6,57,'#c96b2e')+circle(1,-3,52,'#d9853a')+
 line('M-47 -26Q-37 -52 -9 -54','#ffd197',5)+
 repeat(23,i=>rotate(i*3+68,0,-6,circle(0,-59,1.6+i%3,'#f5b868')))+
 path('M-44 15L19 -49Q35 -37 39 -32L-25 31Z','#ffedad44')
const plate = circle(0,0,155,'#9f6137')+circle(-3,-7,155,'#fff8d8')+
 circle(-3,-7,145,'#245e65')+circle(-3,-7,140,'#ffefc3')+
 repeat(40,i=>rotate(9*i,0,0,path('M-4 -126L0 -137L5 -126Z',red)))+
 circle(0,0,117,'#ac682c')+circle(-3,-5,116,'#e9a442')+
 repeat(84,i=>rotate(73*i,0,0,rect(-12,-(i*37%100)-3,6+i%17,3+i%7,['#b05a26','#ffcf67','#dc832a'][i%3],5)))+
 path('M-98 -13Q-102 -64 -61 -65T-9 -81Q43 -108 50 -42T80 14Q85 65 29 63T-28 81Q-84 94 -80 41Z','#fff8dd')+
 circle(-16,-8,44,'#f08b12')+circle(-20,-13,39,'#ffbb0a')+
 line('M-45 -27Q-36 -43 -17 -42','#ffe887',6)+
 repeat(13,i=>rotate(i*107,0,0,circle(5,51+i%6*2,2,'#976347')))+
 path('M81 -71Q133 16 49 82Q94 21 81 -71','#297349')+line('M81 -70L67 -90','#185642',5)
const phone = rect(0,5,165,318,'#101f26',27)+rect(0,0,165,318,'#33545a',27)+
 rect(6,5,153,307,'#122e33',24)+rect(11,10,143,297,'#fff8e6',20)+
 rect(11,10,143,165,'#08665e',20)+rect(11,125,143,50,'#08665e')+
 rect(54,14,58,11,'#10272a',7)+label(82,53,'MY WALLET',12,'#fff4ca')+
 circle(82,91,25,'#9adabd')+line('M70 91l9 8 16 -17','#07564e',5)+label(82,151,'৳500',30,'white')+
 label(82,201,'Payment',17,ink)+label(82,222,'Sami’s shop',12,'#516467')+
 line('M28 238H137','#cccab8')+label(81,263,'P17',17,ink)+rect(55,294,55,4,ink,2)
const receipt = path('M0 0H194V275'+repeat(13,()=> 'l-7.46 -6 -7.46 6')+'Z','#fff9df')+
 label(97,38,'DHAKA MOBILE',18,ink)+label(97,62,'Puran Dhaka',13,ink)+
 repeat(17,i=>rect(13+10*i,76,6,2,'#89745e')+rect(13+10*i,156,6,2,'#89745e'))+
 label(97,107,'USB charger',16,ink)+label(97,137,'Order M42',14,ink)+
 label(97,198,'৳500',36,'#a43d23')+
 repeat(48,i=>rect(24+i*3,218,1+i%3,24,ink))
const bankMark=path('M0 26L39 3L78 26Z',cream)+rect(3,28,72,5,cream)+
 repeat(4,i=>rect(9+17*i,37,8,27,cream))+rect(4,68,70,5,cream)
const statement=rect(-5,6,245,178,'#663820',9)+rect(0,0,240,176,'#11625c',7)+
 rect(5,6,230,164,'#efb250',5)+rect(8,9,224,158,'#0c6057',3)+
 group(21,23,.72,bankMark)+label(151,58,'BANK  A',23,cream)+rect(22,91,196,52,'#ffedc6',2)+
 label(120,113,'Payroll statement',16,ink)+line('M42 130H198','#be9163')
const letter=rect(0,0,259,167,'#e9f1dc',3)+repeat(17,i=>path('M'+i*15+' 0h8l-6 9h-8Z',i%2?'#c84b2a':'#346d8b')+
 path('M'+i*15+' 158h8l-6 9h-8Z',i%2?'#c84b2a':'#346d8b'))+
 rect(191,17,49,56,'#cf5934')+circle(215,42,15,gold)+path('M192 61L213 38L223 50L240 36V73H192Z','#2f6f68')+
 label(87,42,'AIR MAIL',17,'#305c72')+label(89,96,'Mina, Dhaka',18,ink)+
 line('M26 109H157M26 126H126','#849c93')+repeat(3,i=>line('M150 '+(70+i*6)+'q22 -15 44 -4t50 -2','#504635',1.3))
const shade=body=>'<g filter="url(#lift)">'+body+'</g>'
const defs=`<defs>
<filter id="lift" x="-60%" y="-60%" width="220%" height="240%"><feDropShadow dx="5" dy="11" stdDeviation="7" flood-color="#502309" flood-opacity=".42"/></filter>
<pattern id="cloth" patternUnits="userSpaceOnUse" width="62" height="62"><rect width="62" height="62" fill="#b23223"/><path d="M0 8H62 M8 0V62" stroke="#fbc868" stroke-width="9" opacity=".65"/><path d="M25 0V62 M0 25H62" stroke="#fff4be" stroke-width="3"/><path d="M44 0V62 M0 44H62" stroke="#4c2727" stroke-width="13" opacity=".4"/></pattern>
<linearGradient id="sun" x2=".9" y2="1"><stop stop-color="#ffdc8b"/><stop offset=".58" stop-color="#ecaa5c"/><stop offset="1" stop-color="#b75d35"/></linearGradient>
</defs>`
function leaf(x,y,a,s) {
 return group(x,y,s,rotate(a,0,0,path('M0 0Q31 -46 132 0Q48 55 0 0','#17604a')+path('M0 0Q31 -46 132 0Z','#418257')+line('M0 0H111','#94a357')))
}
export function tableArt(){
 return `<svg aria-hidden="true" viewBox="0 0 800 660">${defs}${rect(0,0,800,660,'url(#sun)')}
 ${repeat(8,i=>group(0,i*90,1,line('M0 0H800','#a5532b55',3)+repeat(10,j=>line('M0 '+j*8+'q180 '+(j*2)+' 340 1 T820 '+j*8,'#994f2119',1.7))))}
 ${path('M0 0H350L11 660H0ZM475 0H570L219 660H119Z','#fff5b042')}
 ${rotate(-17,0,0,rect(-230,135,318,680,'url(#cloth)'))}
 ${shade(group(56,453,1.13,plate))}
 ${shade(group(157,117,.95,tea))}
 ${shade(rotate(13,640,90,group(530,17,1,statement.replace('Payroll statement',''))))}
 ${shade(rotate(-11,633,485,group(496,411,1.07,letter.replace('Mina, Dhaka',''))))}
 ${shade(rotate(8,383,323,group(290,190,1.04,receipt.replace('Puran Dhaka','').replace('USB charger',''))))}
 ${shade(rotate(-12,170,366,group(115,228,.93,phone.replace('Payment','').replace('Sami’s shop',''))))}
 ${shade(leaf(847,232,162,1.45)+leaf(825,226,134,1.25)+leaf(829,217,196,1.35)+leaf(800,225,109,1))}
 ${shade(rotate(-24,390,581,rect(323,515,86,100,'#fff4d3',12)+rect(339,610,10,39,ink,4)+rect(383,610,10,39,ink,4)+rect(345,534,44,16,'#d4bf92',7)+rect(351,538,32,8,ink,4)+line('M366 544C402 432 558 510 537 608S710 766 715 637','#fff9e3',11)))}
 ${repeat(3,i=>`<path class="steam" style="animation-delay:-${i}s" d="M${134+i*21} 103q-14 -13 0 -33t-2 -30" stroke="#fff7cf" fill="none" stroke-width="5" stroke-linecap="round"/>`)}
 </svg>`
}
export function shopArt(){
 return svg(street+ '<g id="cycle">'+group(5,454,.92,ride)+'</g>'+mina+agent+rect(509,328,391,12,gold)+group(512,334,1,front)+
 group(540,278,.7,rect(0,0,51,65,cream,5)+rect(10,11,31,10,ink,4)+rect(11,64,6,15,ink)+rect(33,64,6,15,ink))+
 group(605,275,1,rect(0,0,48,55,cream,3)+repeat(8,y=>repeat(8,x=>(x*7+y*y+x*y)%5<2?rect(4+x*5,5+y*5,5,5,ink):'')))+
 group(790,257,1,rect(0,0,49,79,ink,7)+rect(4,6,41,62,'#72b7ae',6)+circle(24,72,3,cream))+
 '<g id="samiCheck">'+circle(814,286,19,cream)+label(814,294,'?',24,ink)+'</g><g id="signal">'+circle(375,357,14,'#9edcb6')+line('M368 357l5 5 9-11',ink,3)+'</g>')
}
export function objectArt(key){
 const art={cash:group(24,64,4,note),wallet:group(92,10,.71,phone.replace('P17','Wallet').replace('Payment','Charger').replace('M70 91l9 8 16 -17','M68 91h28m-10 -10 10 10 -10 10')),bank:group(40,42,1,statement.replace('Payroll statement','Mina’s deposit')),
 'cash-in':group(8,10,.74,phone.replace('Payment','Cash-in').replace('Sami’s shop','Agent').replace('P17','Wallet').replace('M70 91l9 8 16 -17','M68 91h28m-14 -14v28'))+group(140,90,2.5,note),letter:group(30,40,1,letter),
 receipt:group(73,5,.87,receipt.replace('Order M42','Today’s order M42'))}
 const card=rect(30,47,260,158,key==='debit'?'#156858':'#9f3f36',14)+
 rect(55,88,44,35,'#f1c776',7)+line('M78 90V122M56 106H98','#b37532')+
 label(160,154,'••••   ••••   ••••   0418',18,cream)+label(214,78,key==='debit'?'DEBIT':'CREDIT',16,cream)
 return `<svg viewBox="0 0 320 255" aria-hidden="true">${defs}${shade(rotate(-7,160,124,art[key]||card))}</svg>`
}

