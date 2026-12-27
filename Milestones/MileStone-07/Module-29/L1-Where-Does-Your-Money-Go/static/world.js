import {announce,icon} from './atlas.js'

// Each pair isolates a choice. Cities locate stories, not processing infrastructure.
const families=[
 ['Cash & cheques','Can the shop spend the paper it receives?', 'Compare', 'compare',
  ['Cash','Dhaka','Mina hands Sami a ৳500 note.','Mina’s purse','Mina gives Sami the note directly.','Sami counts it into the drawer. Cash changes hands without a bank entry.','Sami can use the note. His order book still needs a handover entry.'],
  ['Cheque','London','A customer hands a repair shop a signed cheque.','A deposit at the customer’s bank','The shop deposits the cheque. UK banks can exchange its image for clearing.','The banks exchange cheque details, process the deposit and settle what they owe.','Check the shop’s bank for available funds. The paper alone cannot confirm credit.']],
 ['Bank accounts','Who starts the payment?', 'Banks','banks',
  ['Payroll','Dhaka','Mina’s employer sends a salary file.','The employer’s deposit at Bank A','The employer asks Bank A to send payroll entries through BEFTN.','Banks settle net obligations for a cycle. Bank B credits Mina’s full installment.','Mina checks her deposit. The net amount between banks is a different figure.'],
  ['Direct debit','London','Mina’s brother is asleep when his gym collects its monthly fee.','His bank account','He gave the gym permission earlier. The gym now requests collection.','The banks process the collection and account for the debit and credit.','Check the actual debit against the bill. Permission alone proves no collection.']],
 ['Mobile money','Which way does the agent balance move?', 'Compare','compare',
  ['Cash-in','Dhaka','Rahim receives ৳500 at his agent counter.','Mina’s cash and Rahim’s agent balance','Rahim requests a wallet credit for Mina.','The provider reduces Rahim’s electronic balance and credits Mina. His cash drawer grows.','Mina checks her wallet credit. This exchange has paid no merchant.'],
  ['Shop payment','Dhaka','Mina pays Sami from a mobile balance.','Mina’s wallet','She confirms the merchant and amount in the app.','One provider updates both wallet accounts in this example.','Sami matches the incoming credit with the open order. Think of bKash, Nagad or Rocket as familiar MFS examples.']],
 ['Cards','What does ৳700 available mean?', 'Compare','compare',
  ['Debit','Dhaka','Mina uses her debit card for the charger.','Her deposit at the issuing bank','The shop’s acquirer sends the request through a card network such as Visa.','The issuer reserves ৳500. Posting replaces the hold. Banks settle separately.','Mina has ৳700 of her deposit available. A second deduction would count the purchase twice.'],
  ['Credit','Dhaka','Mina uses a credit card for the same charger.','A credit line from the issuer','The network carries the approval request to the issuer.','The posted charge replaces the hold and adds ৳500 to her debt.','The remaining ৳700 is borrowing capacity. Her deposit did not fund this purchase.']],
 ['Online checkout','Which event lets a shop release an order?', 'Investigate','investigate',
  ['Stripe','London','An online shop takes a card payment through Stripe.','The buyer’s selected card','The shop’s server tracks a PaymentIntent while the card request is processed.','The processor reports payment status. The bank payout has its own record.','Verify success for the right order and check whether anyone already delivered it.'],
  ['PayPal','London','A shop reserves an item before collecting payment.','An eligible funding source selected at checkout','The customer approves an order. The merchant requests authorization.','The shop requests capture later in this flow. Authorization alone leaves collection open.','Check the capture result and the order’s delivery record separately.']],
 ['Digital wallets','Does the wallet hold the money?', 'Compare','compare',
  ['Apple Pay','London','A commuter taps a phone at a shop.','A card added to the device','The device presents a payment credential linked to that card.','The card participants process the charge. A separate stored wallet balance is unnecessary here.','Look for the card payment result and the shop’s order record.'],
  ['Google Pay web','London','The same shopper chooses a card on a website.','A selected card','Google Pay returns a token. The site passes it to its backend for processing.','The processor and card participants still need to handle the payment.','A token lets the site submit payment data. Check the processor’s result before delivery.']],
 ['Instant payments','Which institution keeps the account?', 'Investigate','investigate',
  ['UPI','Kolkata','Mina’s cousin scans a vendor’s QR code.','A linked bank account in this example','An app such as PhonePe or Paytm starts a UPI request through participating institutions.','The banks record the account changes. Settlement between participants is a separate question.','The vendor checks a matching incoming payment. The app name alone cannot identify the funding account.'],
  ['Pix','São Paulo','A customer pays a café through Pix.','A participating account, which can also be prepaid','The customer approves a transfer in the account provider’s app.','The participating institutions complete the instant transfer under Brazil’s Pix arrangement.','The café checks its own incoming entry. A similar scan can use a different payment network.']],
 ['Cross-border banks','What does the bank message prove?', 'Transfer','transfer',
  ['Instruction','London>Dhaka','A bank in London sends an instruction for a payment to Dhaka.','The sender’s bank deposit','Swift carries a financial message between institutions.','The banks must update their accounts. A correspondent can provide an account for the next leg.','Message delivery alone leaves the beneficiary credit unknown.'],
  ['Confirmation','London>Dhaka','The sender asks whether the payment arrived.','The same deposit and original reference','A bank sends a separate outcome confirmation about the original instruction.','The confirmation reports an outcome. It does not initiate a second transfer.','Read the reported outcome. Check the recipient’s account for funds available to spend.']],
 ['Remittance','Where does the family collect the money?', 'Transfer','transfer',
  ['Bank deposit','London>Dhaka','Mina’s brother sends money home through Wise.','His deposit in the sending currency','The service quotes an amount for Mina and sends funds to her bank.','The sending service can finish its part before Mina’s bank makes the funds available.','Mina checks the available credit and reference at her bank.'],
  ['Cash pickup','London>Dhaka','A family chooses a Western Union cash pickup.','A transfer funded by the sender','The service creates a tracking reference for the transfer.','The payout location handles collection under the service’s checks.','A tracking number can exist before collection. Check the pickup status.']],
 ['Digital assets','Would you expect a public transaction?', 'Transfer','transfer',
  ['Internal send','New York','Two customers use the same custodial service.','An asset balance held with the service','The sender selects another customer for an internal transfer.','The service changes its own account records. Coinbase describes this kind of send.','Check the recipient’s service history. No public blockchain entry is required for this example.'],
  ['External send','New York','The sender chooses an external address.','An asset held by the sending service','The service submits a transaction to the selected network.','The network records the transfer. A receiving service may have its own crediting step.','Check the network transaction and any separate recipient account entry.']]
]
const cities={Dhaka:[541,132],London:[360,77],Kolkata:[537,135],'São Paulo':[267,227],'New York':[212,99]}
const labels=['Funding source','Instruction','Account changes','Proof to check']
let family=8, side=0


function chart(place){
  const stops=place.split('>')
  const [[x,y],[a,b]=[]]=stops.map(name=>cities[name])
  return `<svg class="coast" viewBox="0 0 720 312" aria-hidden="true">
    <defs><pattern id="lat" width="60" height="60" patternUnits="userSpaceOnUse"><path d="M60 0H0V60" stroke="#aad2b8" fill="none" opacity=".34"/></pattern></defs>
    <rect width="720" height="312" fill="url(#lat)"/>
    <image href="coast.svg" width="720" height="312"/>
    ${a?`<path class="journey" pathLength="1" d="M${x} ${y}Q445 -8 ${a} ${b}" fill="none" stroke="#ffdf8a" stroke-width="5"/>`:''}
    ${stops.map(city=>{
      const [u,v]=cities[city],below=v>100&&v<200
      return `<g transform="translate(${u} ${v})">
        <circle r="20" fill="#ffdc85" opacity=".45"/><circle r="10" stroke="#fffadc" stroke-width="4" fill="#b54528"/>
        <text y="${below?49:-25}" text-anchor="middle" stroke="#104b45" stroke-width="8" stroke-linejoin="round" paint-order="stroke" fill="#fff9dd" font-size="29" font-weight="bold">${city}</text></g>`
    }).join('')}
    <g transform="translate(68 239)" fill="#ffdc85"><path d="M0 -32L9 -9 32 0 9 9 0 32 -9 9 -32 0 -9 -9Z" opacity=".55"/><path d="M0 -32V0L-9 -9ZM32 0H0L9 -9ZM0 32V0L9 9ZM-32 0H0L-9 9Z"/></g>
  </svg>`
}
export function open(root){
  const options=families.map(([name],i)=>`<option value="${i}">${i+1}. ${name}</option>`).join('')
  root.innerHTML=`<div class="pageTitle"><h1>How the world pays</h1><a href="#table">Mina’s table ${icon('arrow')}</a></div>
    <p class="mapLead">Choose a family and switch examples. One purchase can use several families, such as a wallet, a card and an online checkout.</p>
    <div class="atlasGrid">
      <section class="familyMenu" aria-label="Payment families">
        <label>Payment family<select id="family">${options}</select></label>
        <div>${families.map(([name],i)=>`<button data-family="${i}"><span>${String(i+1).padStart(2,'0')}</span>${name}</button>`).join('')}</div>
      </section>
      <section class="worldStory">
        <figure id="journey"></figure>
        <h2 id="puzzle"></h2>
        <div id="alternatives" class="row"></div>
        <p id="exampleText"></p>
      </section>
      <section class="worldNotes"><h2>Follow the payment</h2><dl id="answers"></dl><a id="exercise"></a></section>
    </div>
    <details class="scopeNote"><summary>Which parts will we build?</summary>
      <p>We’ll build a domestic service for taka accounts, transfers and merchant payments. We’ll trace its entries through retries, a contested ticket purchase and settlement.</p>
      <p>Simulated partners will stand in for outside institutions. International transfers and digital assets help us compare designs.</p>
      <a href="#banks">Try the two-bank calculation ${icon('arrow')}</a>
    </details>
    <p class="worldKey">Each place locates a story. A line connects the sender and recipient. The banks may use intermediaries. Map data from Natural Earth, public domain.</p>`
  const q=s=>root.querySelector(s)
  const buttons=[...root.querySelectorAll('[data-family]')]
  const alts=q('#alternatives')
  function render(changeFamily){
    const [name,question,exercise,target,...examples]=families[family]
    const [title,place,example,...answers]=examples[side]
    q('#family').value=family
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',i===family))
    if(changeFamily){
      q('#puzzle').textContent=question
      alts.innerHTML=examples.map(([s])=>`<button>${s}</button>`).join('')
      ;[...alts.children].forEach((b,i)=>b.onclick=()=>{side=i;render(false)})
    }
    ;[...alts.children].forEach((b,i)=>b.setAttribute('aria-pressed',side===i))
    if(changeFamily||q('#journey').dataset.place!==place)q('#journey').innerHTML=chart(place)+`<figcaption>${icon('pin')} ${place.replace('>',' → ')} <span>${name}</span></figcaption>`
    q('#journey').dataset.place=place
    q('#exampleText').textContent=example
    q('#answers').innerHTML=labels.map((s,i)=>`<dt>${s}</dt><dd>${answers[i]}</dd>`).join('')
    q('#exercise').href='#'+target
    q('#exercise').innerHTML=`Related exercise · ${exercise} ${icon('arrow')}`
    announce(name+'. '+title+'. '+example+' '+answers.at(-1))
  }
  function select(i){family=i;side=0;render(true)}
  buttons.forEach((b,i)=>b.onclick=()=>select(i))
  q('#family').onchange=e=>select(Number(e.target.value))
  render(true)
}

