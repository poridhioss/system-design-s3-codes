const $ = (id) => document.getElementById(id)
const sheet = $('sheet'),
  screen = $('screen'),
  reduced = matchMedia('(prefers-reduced-motion: reduce)')
const scenarios = {
  shop: ['The last ৳200', 'Can a deposit make a withdrawal possible?'],
  race: ['One drawer, two claims', 'Two customers each need ৳500. One drawer holds ৳700.'],
  independent: ['Two separate tills', 'Repeat with ৳700 in each till.'],
  distributor: ['The delivery', 'Trade notes for electronic funds or reverse the exchange.'],
  stale: ['The missing notes', 'Try withdrawing ৳200. Compare the recorded count with the drawer.'],
  short: ['A gap in coverage', 'Inspect the custodian and securities records.'],
  missing: ['An absent statement', 'One source has not reported.'],
  late: ['Different cutoffs', 'Compare the observation times.']
}
const names = {
  SISTER: 'Mina’s sister',
  CUSTOMER: 'Second customer',
  AGENT: 'Kheya agent',
  DIST: 'Distributor'
}
const kindName = {
  in: 'Cash in',
  out: 'Cash out',
  buy: 'Buy electronic funds',
  sell: 'Request notes'
}
const money = (n) => '৳' + (n / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })
const btn = (id, label, cls = 'secondary') =>
  `<button data-do="${id}" class="${cls}">${label}</button>`
const go = (id, label) => btn(id, label, 'primary')
const item = (id, bn, en) => btn(id, `<span lang="bn">${bn}</span><span>“${en}”</span>`, 'item')
const line = (a, b) => `<div class="row"><span>${a}</span><b>${b}</b></div>`
const short = (id) => id?.slice(0, 8)
const mobile = () => matchMedia('(max-width:760px)').matches
let timer,
  frame = 0,
  run,
  fixture,
  actor = 'SISTER',
  person = 'SISTER',
  selected,
  view,
  busy = false,
  show = false,
  page = 'home',
  draft = {},
  lastFocus,
  priorScroll
const agent = () => actor === 'AGENT'
const current = () => view?.exchanges.find((x) => x.id === selected)
const saved = () =>
  JSON.parse(localStorage.getItem('kheya.runs') || '[]').filter(
    (x) => Object.hasOwn(scenarios, x.fixture) && /^[a-f0-9-]{36}$/.test(x.run)
  )
const remember = () =>
  localStorage.setItem(
    'kheya.runs',
    JSON.stringify([{ run, fixture }, ...saved().filter((x) => x.run !== run)].slice(0, 10))
  )
const phrases = [
  ['ভাই, পাঁচশ টাকা ক্যাশ আউট করতে পারব?', 'Can I withdraw 500 taka?'],
  ['আমার অ্যাকাউন্টে দুই হাজার টাকা আছে।', 'I have 2,000 taka in my account.'],
  ['আপা, আমার কাছে তো মাত্র দুইশ টাকা আছে।', 'I only have 200 taka in cash.']
]
function say(who, bn, en) {
  const bubble = $('speech')
  bubble.dataset.side = who === 'AGENT' ? 'right' : 'left'
  bubble.innerHTML = `<b>${names[who]}</b><strong lang="bn">${bn}</strong><span>“${en}”</span>`
}

function liveDialogue(x) {
  if (page === 'form' || page === 'review') {
    if (draft.kind === 'out') return say(actor, 'আমি টাকা তুলতে চাই।', 'I’d like to withdraw cash.')
    if (draft.kind === 'in')
      return say(draft.customer, 'আমার অ্যাকাউন্টে টাকা জমা দেব।', 'I’d like to deposit cash.')
    return say('AGENT', 'ডিস্ট্রিবিউটরের সঙ্গে কথা বলি।', 'I’ll check with the distributor.')
  }
  if (x?.state === 'unresolved')
    return say(
      'AGENT',
      'টাকা দেওয়া হয়েছে কি না যাচাই করি।',
      'Let me check whether the cash was handed over.'
    )
  if (x?.state === 'posted')
    return say(
      'AGENT',
      'টাকা দেওয়ার আগে রসিদটা দেখি।',
      'Let me check the receipt before paying out.'
    )
  if (x?.state === 'custody')
    return say(
      'AGENT',
      'টাকা পেয়েছি। জমা এখনও বাকি।',
      'I have the cash. The credit is still pending.'
    )
  if (x?.state === 'completed')
    return say(
      'AGENT',
      'লেনদেন শেষ। রসিদটা দেখে নিন।',
      'The exchange is complete. Check the receipt.'
    )
  if (agent())
    return say('AGENT', 'ক্যাশ বাক্সে কত টাকা আছে দেখি।', 'Let me check the cash drawer.')
  return say(actor, 'লেনদেনের অবস্থা দেখে নিই।', 'I’ll check the transaction status.')
}

function visitor(second) {
  if (!$('guest')) return
  $('guest').style.display = second ? '' : 'none'
  $('visitor').style.display = second ? 'none' : ''
  $('stage')
    .querySelector('svg')
    .setAttribute(
      'aria-label',
      second
        ? 'Another customer at the counter with a banknote'
        : 'Mina’s sister at the counter with her phone'
    )
}
function counter() {
  const x = current()
  visitor(
    (page === 'form' || page === 'review' ? draft.customer : x?.customer || actor) !== 'SISTER' &&
      (agent() || actor === 'CUSTOMER')
  )
  const d = agent() ? view.drawers.find((d) => d.id === (x?.drawer || 'A')) : null
  const recorded = d ? money(d.cash) : 'Agent 072'
  const last = x?.state || 'Ready'
  $('title').textContent = fixture === 'shop' ? 'At the counter' : scenarios[fixture][0]
  $('case').textContent = 'LIVE SHIFT / ' + short(run).toUpperCase()
  $('picture').dataset.frame = 'live'
  $('resume').hidden = true
  $('live').hidden = false
  $('live').innerHTML = d
    ? `<div>Recorded<b>${recorded}</b></div><div>Held<b>${money(d.held)}</b></div><div>Pending<b>${money(d.pending)}</b></div>`
    : `<div>Customer<b>${names[actor]}</b></div><div>Exchange<b>${x ? short(x.id) : 'None'}</b></div><div>Status<b>${last}</b></div>`
  $('shot').textContent = 'Opening'
  frame = 0
  $('seek').value = 0
  liveDialogue(x)
}
function shot(n) {
  visitor(false)
  $('live').hidden = true
  $('resume').hidden = !view
  if (view) {
    $('title').textContent = 'The last ৳200'
    $('case').textContent = 'PURAN DHAKA / OPENING STORY'
  }

  frame = n
  $('picture').dataset.frame = n
  $('seek').value = n
  $('shot').textContent = `Opening ${n + 1}/3`
  const [bn, en] = phrases[n]
  say(n === 2 ? 'AGENT' : 'SISTER', bn, en)
}
function play(on) {
  clearInterval(timer)
  timer = null
  document.body.classList.toggle('playing', on)
  $('play').textContent = on ? 'Ⅱ' : '▶'
  $('play').setAttribute('aria-label', on ? 'Pause story' : 'Play story')
  if (on) timer = setInterval(() => (frame === 2 ? play(false) : shot(frame + 1)), 4200)
}
$('seek').oninput = (e) => {
  play(false)
  shot(+e.target.value)
}
function theme(light) {
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  $('tone').textContent = light ? '☾' : '☀'
  $('tone').setAttribute('aria-label', light ? 'Dark theme' : 'Light theme')
}
theme(localStorage.getItem('kheya.theme') === 'light')
shot(0)
fetch('window.svg')
  .then((r) => {
    if (!r.ok) throw Error()
    return r.text()
  })
  .then((svg) => {
    $('stage').innerHTML = svg
    if ($('picture').dataset.frame === 'live') counter()
  })
  .catch(() => {
    $('stage').dataset.fallback = 'illustration'
  })
function note(text = '', error = false) {
  $('status').textContent = text
  $('status').className = error ? 'error' : ''
  $('status').hidden = !text
}
function panel(title, html) {
  play(false)
  if (!sheet.open) {
    lastFocus = document.activeElement
    priorScroll = scrollY
    sheet.showModal()
  }
  $('heading').textContent = title
  $('inside').innerHTML = html
  sheet.scrollTop = 0
  $('heading').focus({ preventScroll: true })
}
function close(restore = true) {
  if (!sheet.open) return
  sheet.close()

  if (restore) {
    if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true })
    scrollTo(0, priorScroll)
  }
}
sheet.oncancel = (e) => {
  e.preventDefault()
  close()
}
function focusPhone() {
  const station = $('station')
  if (mobile()) station.scrollIntoView({ block: 'start' })
  screen.tabIndex = -1
  screen.focus({ preventScroll: true })
}
async function api(path, body, key) {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(16000)
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}
const call = (p, body, key) => api(`runs/${run}/${p}`, body, key)
async function refresh() {
  view = await call('views/' + actor)
}
async function load(f = 'shop', prior = null) {
  const target = prior || (await api('runs', { fixture: f })).run
  const start = await api(`runs/${target}/views/SISTER`)
  run = target
  fixture = f
  actor = person = 'SISTER'
  view = start
  page = 'home'
  selected = null
  show = false
  draft = {}
  remember()
  $('title').textContent = scenarios[f][0]
  $('case').textContent = 'PURAN DHAKA  /  ' + short(run).toUpperCase()
  shot(0)
  play(false)

  render(
    prior
      ? 'Shift restored. Open History to resume.'
      : f === 'shop'
        ? 'Try a ৳500 cash-out at agent 072.'
        : 'Open Investigate for this case.'
  )
  if (f === 'shop' && !prior) shot(0)
}
function wallet() {
  return `<div class="wallet ${agent() ? 'agent' : ''}"><img src="boat.svg" alt=""><small>${agent() ? 'AGENT 072' : 'PERSONAL WALLET'}</small>
 <b>${names[actor]}</b><button data-do="balance" aria-pressed="${show}">${show ? money(view.balance) : '<span lang="bn">ব্যালেন্স দেখুন</span>'}<span>${show ? 'Hide balance' : '“Show balance”'}</span></button></div>`
}
function summary(x) {
  return `${kindName[x.kind]} · ${money(x.amount)}<br><span>${names[x.customer]} / ${x.state} / ${short(x.id)}</span>`
}
function home() {
  const x = current()
  const active = x ? btn('detail', summary(x), 'item') : ''
  return (
    wallet() +
    active +
    (agent()
      ? item('form-in', 'ক্যাশ ইন', 'Deposit for a customer') +
        item('drawer', 'ক্যাশ বাক্স', 'Count or check the drawer') +
        (fixture === 'distributor' ? btn('supply', 'Trade with distributor') : '')
      : item('form-out', 'ক্যাশ আউট', 'Cash out from agent') +
        item('history', 'লেনদেন', 'Transactions') +
        btn('person', person === 'SISTER' ? 'Use second customer’s phone' : 'Use sister’s phone')) +
    (!x && view.exchanges.length
      ? btn('history', `${view.exchanges.length} exchange(s) on file`)
      : '')
  )
}
function form() {
  const out = draft.kind === 'out'
  return (
    `<h3>${kindName[draft.kind]}</h3>` +
    (out
      ? `<label>Training agent number<input type="text" id="number" inputmode="numeric" maxlength="3" value="${draft.number}"></label>`
      : draft.kind === 'in'
        ? `<label>Wallet holder<select id="holder"><option value="CUSTOMER">Second customer</option><option value="SISTER">Mina’s sister</option></select></label>`
        : '') +
    (fixture === 'independent'
      ? '<label>Till<select id="till"><option>A</option><option>B</option></select></label>'
      : '') +
    `<label>Amount in taka<input id="amount" type="text" inputmode="numeric" maxlength="6" placeholder="0" value="${draft.amount}"></label>
 <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 'Clear', 0, '⌫'].map((k) => btn('key-' + k, k, '')).join('')}</div>` +
    go('review', 'Review ' + kindName[draft.kind].toLowerCase())
  )
}
const outgoing = (x) => ['out', 'buy'].includes(x.kind)
const operator = (x) => (x.kind === 'out' ? x.customer : 'AGENT')
function actionFor(who, action, label) {
  return who === actor ? go('act-' + action, label) : go('role-' + who, 'Switch to ' + names[who])
}
function detail() {
  const x = current()
  if (!x) return '<h3>Choose an exchange</h3>' + history()
  const { kind, state, amount, id } = x
  const receipt = view.receipts.find((r) => r.exchange === id)
  const owner = operator(x)
  const late = x.deadline != null && view.tick >= x.deadline
  let buttons = ''
  if (late && ['authorized', 'reserved'].includes(state)) {
    buttons = go('act-expire', 'Release expired request')
  } else if (state === 'requested') {
    buttons =
      kind === 'buy'
        ? go('act-authorize', 'Simulate distributor approval')
        : actionFor(owner, 'authorize', 'Authorize ' + money(amount))
  } else if (state === 'authorized') {
    buttons = actionFor('AGENT', 'reserve', outgoing(x) ? 'Reserve drawer cash' : 'Set notes aside')
  } else if (state === 'reserved' && x.customer === 'DIST' && view.tick === x.deadline - 2) {
    buttons = go('tick', 'Wait one delivery tick')
  } else if (state === 'reserved' && !outgoing(x)) {
    buttons = actionFor('AGENT', 'accept', 'Receive notes into custody')
  } else if (state === 'reserved' || state === 'custody') {
    buttons = actionFor(owner, 'post', 'Post electronic transfer')
    if (actor === owner && state === 'reserved') buttons += btn('lost', 'Post and lose reply')
    if (state === 'custody' && agent()) buttons += btn('act-return', 'Return uncredited notes')
  } else if (state === 'posted') {
    buttons = actionFor('AGENT', 'report', 'Hand over notes and report')
    if (agent()) buttons += btn('act-interrupt', 'Simulate missing report')
  } else if (state === 'unresolved') {
    buttons =
      '<p>Electronic transfer saved. Cash delivery is uncertain. Investigate before any further payout.</p>' +
      go('decision', 'Review the handover')
  }
  if (!late && ['requested', 'authorized', 'reserved'].includes(state) && actor === owner)
    buttons += btn('act-cancel', 'Cancel exchange')
  if (receipt)
    buttons +=
      line('Receipt', short(receipt.id)) +
      (actor === owner
        ? btn('retry', 'Retry original key') + btn('freshkey', 'Retry with another key')
        : '')
  return (
    `<h3>${kindName[kind]} · ${money(amount)}</h3>` +
    line(names[x.customer], `072 / ${x.drawer}`) +
    line(short(id), state) +
    (x.deadline != null ? line('Clock / deadline', `${view.tick} / ${x.deadline}`) : '') +
    buttons
  )
}
function history() {
  return (
    view.exchanges
      .slice()
      .sort(
        (a, b) =>
          view.events.findIndex((e) => e.exchange === b.id) -
          view.events.findIndex((e) => e.exchange === a.id)
      )
      .map((x) => btn('pick-' + x.id, summary(x), 'item'))
      .join('') || '<p>No exchanges yet.</p>'
  )
}
function render(msg = '', bad = false) {
  if (!view) return
  counter()
  document
    .querySelectorAll('.roles button')
    .forEach((b, i) => b.setAttribute('aria-pressed', agent() === (i === 1)))
  screen.className = page === 'detail' ? 'detail' : ''
  screen.innerHTML =
    page === 'home'
      ? home()
      : page === 'history'
        ? '<h3>Exchange history</h3>' + history()
        : page === 'form'
          ? form()
          : page === 'review'
            ? `<h3>Review request</h3>` +
              line('Operation', kindName[draft.kind]) +
              line('Customer', names[draft.customer]) +
              line('Agent / till', '072 / ' + draft.drawer) +
              line('Amount', money(+draft.amount * 100)) +
              line('Fee', '৳0') +
              go('submit', 'Create request') +
              btn('edit', 'Edit')
            : detail()
  if (page !== 'home')
    screen.insertAdjacentHTML(
      'afterbegin',
      `<div class="role-id ${agent() ? 'agent' : ''}"><img src="boat.svg" alt="">${names[actor]}</div>`
    )
  if (page === 'form') {
    if ($('holder')) $('holder').value = draft.customer
    if ($('till')) $('till').value = draft.drawer
  }
  note(msg, bad)
}

function cases() {
  panel(
    'Choose a shift',
    `<p>Start with fresh balances. Your last ten shifts stay available on this browser.</p>` +
      Object.entries(scenarios)
        .map(([id, [title, explain]]) => btn('load-' + id, `${title}<span>${explain}</span>`))
        .join('') +
      `<h3>Previous shifts</h3>` +
      saved()
        .map(({ fixture: f, run: r }, i) =>
          btn('old-' + i, `${scenarios[f][0]} · ${short(r)}${r === run ? ' (current)' : ''}`)
        )
        .join('')
  )
}
function desk() {
  panel(
    'Investigate',
    `<small>${scenarios[fixture][0]} / ${short(run)}</small><p>One live training shift. Each phone has its own view. Only the investigator sees all records.</p>` +
      btn(
        'drawer',
        '1. Can the shop serve this customer?<span>Check available cash and pending notes.</span>'
      ) +
      btn(
        'race',
        '2. Can two cashiers promise the same notes?<span>Compare shared and separate drawers.</span>'
      ) +
      btn(
        'proof',
        '3. What does a receipt prove?<span>Follow the original request into the database.</span>'
      ) +
      btn(
        'cover',
        '4. What backs the electronic money?<span>Check independent statements at one cutoff.</span>'
      ) +
      btn('model', 'Reorder arrivals in the demand model') +
      btn('cases', 'New shift or resume') +
      line('Training clock', view.tick) +
      btn('tick', 'Advance one tick') +
      btn('expireBody', 'Advance 24 ticks') +
      '<p>Holds have two ticks. Release expired holds from History. A posted payout stays protected. Reply bodies expire after 24 ticks.</p>'
  )
}
async function drawer() {
  const v = await call('views/AGENT')
  panel(
    'Inside the drawer',
    `<small>AGENT VIEW • ${short(run)}</small>` +
      v.drawers
        .map(
          (d) =>
            `<h3>Till ${d.id}${d.frozen ? ' · Frozen for review' : ''}</h3>` +
            line('Recorded cash', money(d.cash)) +
            line('Reserved', money(d.held)) +
            `<div class="range" aria-hidden="true"><i style="flex:${d.cash - d.held}"></i><i style="flex:${d.held}"></i><i style="flex:${d.pending}"></i></div>` +
            line('Available', money(d.cash - d.held)) +
            line('Pending deposits', money(d.pending)) +
            btn('count-' + d.id, 'Recount physical notes') +
            `<p role="status" id="count${d.id}"></p>`
        )
        .join('') +
      line('Agent account', money(v.balance)) +
      '<p>Recount compares the simulated notes with recorded cash plus deposits still in custody. A mismatch freezes the drawer.</p>' +
      go('agent', 'Use the agent phone') +
      btn('model', 'Compare arrival orders')
  )
}
function model() {
  panel(
    'Six customers',
    `<small>DEMAND MODEL • SEPARATE FROM YOUR SHIFT</small><p>Each visit needs ৳500. Keep the same six visits and change their order. A refused customer leaves immediately.</p>
 <label>Cash in taka<input id="cash" type="number" min="0" value="200"></label>
 <label>Agent balance in taka<input id="funds" type="number" min="0" value="800"></label>
 <label>Arrival order (I = cash-in, O = cash-out)<input id="orders" value="IOIOIO" maxlength="30"></label>
 <div class="pair">${btn('alternating', 'Alternate')}${btn('group', 'Deposits first')}</div>
 ${go('calculate', 'Run comparison')}<div id="result" aria-live="polite"></div>`
  )
}
async function calculate() {
  const orders = $('orders').value.trim().toUpperCase()
  const cash = +$('cash').value * 100,
    agent = +$('funds').value * 100
  const compare =
    'I'.repeat(orders.split('I').length - 1) + 'O'.repeat(orders.split('O').length - 1)
  let reverse = compare
  if (compare === orders) {
    let ins = orders.split('I').length - 1,
      outs = orders.length - ins
    reverse = ''
    while (ins > 0 || outs > 0) {
      if (ins > 0) {
        reverse += 'I'
        ins--
      }
      if (outs > 0) {
        reverse += 'O'
        outs--
      }
    }
  }
  const [a, b] = await Promise.all(
    [orders, reverse].map((o) => api('shift', { orders: o, cash, agent }))
  )
  $('result').innerHTML =
    `<h3>Served / visits</h3>` +
    line(orders, `${a.served} / ${orders.length}`) +
    line(reverse, `${b.served} / ${orders.length}`) +
    `<p>Closing notes and electronic funds for each visit in the first run.</p>` +
    a.history
      .map((e, i) =>
        line(
          `${i + 1}. ${kindName[e.kind === 'I' ? 'in' : 'out']}${e.reason ? ' refused, low ' + e.reason : ''}`,
          `${money(e.cash)} / ${money(e.agent)}`
        )
      )
      .join('')
  $('result').scrollIntoView({ block: 'nearest' })
}
async function cover() {
  const { snapshot: v, audit: a } = await call('evidence')
  const c = a.coverage
  panel(
    'Provider backing',
    `<small>FICTIONAL STATEMENTS • CUTOFF ${v.tick}</small>` +
      v.accounts
        .filter((r) => r.kind === 'liability')
        .map((r) => line(names[r.id], money(r.balance)))
        .join('') +
      line('Total obligations', money(c.owed)) +
      ['bank', 'securities']
        .map((k) => {
          const s = v.statements.find((x) => x.source === k)
          return line(
            k === 'bank' ? 'Custodian cash' : 'Government securities',
            s ? `${money(s.amount)} at tick ${s.cutoff}` : 'No statement'
          )
        })
        .join('') +
      line('Coverage', c.status) +
      (c.backing != null ? line('Shortfall', money(c.gap)) : '') +
      `<p>${c.status === 'unknown' ? 'Both sources must report at the selected cutoff. An absent statement cannot be treated as zero.' : 'The shop drawer contributes nothing to this calculation. A covered provider can still have an empty till.'}</p>` +
      btn('cases', 'Try a different statement case')
  )
}
function eventRow(e, i) {
  const hints = {
    request: 'The service saved an exchange ID. No money moved.',
    authorize: 'The payer approved these terms. The ledger has no new entries from authorization.',
    reserve: 'One source row matched the conditional update. The notes now belong to this hold.',
    accept: 'The cashier took custody. The incoming notes cannot fund another withdrawal yet.',
    post: 'Inspect the posting attempts and journal below. More than one response can refer to one receipt.',
    report:
      'The cashier reported delivery. The record alone cannot independently witness a handover.',
    interrupt: 'The payout remains unresolved. Keep the hold until the evidence is reviewed.',
    return: 'Uncredited notes were returned to the source.',
    expire: 'The pre-posting deadline passed. The request can no longer spend the notes.',
    cancel: 'The request closed before posting.'
  }
  const reason = hints[e.action] || 'The operation failed. The earlier exchange state survived.'
  return `<button data-do="event-${i}" class="event" aria-pressed="false"><strong>${names[e.actor] || 'Simulator'}<span>${e.action}</span><em>${reason}</em></strong><b>${e.state}</b></button>`
}
async function proof(id) {
  const { snapshot: v, audit: a } = await call('evidence')
  const x = v.exchanges.find((x) => x.id === (id || selected)) ?? v.exchanges.at(-1)
  let html =
    `<small>INVESTIGATOR • ${short(run)}</small>` +
    line('Exchanges / completed', `${a.summary.requests} / ${a.summary.completed}`) +
    line('Posting attempts', a.summary.postAttempts) +
    line('Refused actions', a.summary.refusedActions)
  if (x) {
    const r = v.receipts.find((y) => y.exchange === x.id)
    const j = v.journals.find((y) => y.payment === r?.payment)
    html +=
      `<label>Inspect exchange<select id="exchange">${v.exchanges.map((y) => `<option value="${y.id}" ${x.id === y.id ? 'selected' : ''}>${short(y.id)} · ${kindName[y.kind]} · ${money(y.amount)} · ${y.state}</option>`).join('')}</select></label>
   <h3>Service events</h3><p>Select an event to inspect its effect.</p><div class="events">` +
      v.events
        .filter((e) => e.exchange === x.id)
        .map(eventRow)
        .join('') +
      '</div>' +
      `<h3>Posting attempts</h3>` +
      (v.attempts
        .filter((y) => y.exchange === x.id)
        .map((t) => line(short(t.id), short(t.key)))
        .join('') || '<p>No posting attempts yet.</p>') +
      (r
        ? `<h3>Journal ${short(j.id)}</h3>` +
          v.entries
            .filter((e) => e.journal === j.id)
            .map((e) =>
              line(
                `${e.side === 'D' ? 'Debit' : 'Credit'} · ${names[e.account_id]}`,
                money(e.amount)
              )
            )
            .join('') +
          `<p>Original receipt<br><code>${r.id}</code></p><p>Electronic posting recorded. A cash report is separate evidence.</p>`
        : '<p>No committed posting for this exchange.</p>') +
      (x.state === 'unresolved' ? btn('judge-' + x.id, 'Investigate the missing report') : '') +
      `<details><summary>Inspect stored records</summary><pre></pre></details>`
  } else html += '<p>No requests yet. Open the customer phone to try a cash-out.</p>'
  panel('Payment records', html + btn('cover', 'Check provider backing'))
  if ($('exchange')) {
    $('exchange').onchange = () => safe(() => proof($('exchange').value))
    const receipt = v.receipts.find((r) => r.exchange === x.id)
    const journal = v.journals.find((j) => j.payment === receipt?.payment)
    const instruction = v.instructions.find((t) => t.order_id === x.id)
    const records = {
      exchange: x,
      claims: v.claims.filter((k) => k.exchange === x.id),
      instruction,
      journal,
      entries: v.entries.filter((e) => e.journal === journal?.id),
      receipt
    }
    $('inside').querySelector('pre').textContent = JSON.stringify(records, null, 2)
  }
}
function decision(id) {
  panel(
    'Did cash change hands?',
    `<p>The transfer committed. The handover report is missing. Both phones show the same payment reference. Which action can you defend?</p>` +
      btn('risk', 'Hand over the money again') +
      btn('risk', 'Reverse the payment') +
      btn('hold-' + id, 'Keep the hold and investigate') +
      '<p id="judgment" role="status"></p>'
  )
}
function contest() {
  const here = ['race', 'independent'].includes(fixture)
  panel(
    'Two cashiers',
    `<p>Each customer wants ৳500. A shared drawer contains ৳700. Separate tills each contain ৳700. Predict how many reservations will succeed.</p>` +
      (here ? go('compete', 'Run two live requests') + '<div id="raceResult"></div>' : '') +
      `<p>Start a separate case below. Your current run remains in Previous shifts.</p>` +
      btn('load-race', 'New shared drawer shift') +
      btn('load-independent', 'New separate tills shift')
  )
}
async function compete() {
  const pair = await Promise.all(
    ['SISTER', 'CUSTOMER'].map(async (customer, i) => {
      const drawer = i && fixture === 'independent' ? 'B' : 'A'
      const r = await call('requests', {
        actor: customer,
        customer,
        drawer,
        kind: 'out',
        amount: 50000
      })
      await call(`exchanges/${r.exchange}/authorize`, { actor: customer })
      return r.exchange
    })
  )
  const results = await Promise.allSettled(
    pair.map((id) => call(`exchanges/${id}/reserve`, { actor: 'AGENT' }))
  )
  await refresh()
  render('Check History to continue a request.')
  if (sheet.open)
    panel(
      'Reservation results',
      results
        .map((r, i) =>
          line(short(pair[i]), r.status === 'fulfilled' ? 'Reserved ৳500' : r.reason.message)
        )
        .join('') +
        '<p>Each update checks available cash while holding the drawer row. Read the remaining amount before promising notes.</p>' +
        btn('drawer', 'Check drawer') +
        btn('agent', 'Agent phone') +
        btn('race', 'Compare tills')
    )
}

async function change(who) {
  const target = await call('views/' + who)
  view = target
  actor = who
  if (!agent()) person = who
  if (!current() && !agent())
    selected = view.exchanges.find((e) =>
      ['requested', 'authorized', 'reserved', 'posted', 'unresolved'].includes(e.state)
    )?.id
  show = false
  page = current() ? 'detail' : 'home'
  render(
    agent()
      ? 'Agent 072. Check the drawer before promising cash.'
      : 'Use the training wallet. No real credentials.'
  )
}
async function execute(action) {
  const x = current()
  const op = action === 'retry' || action === 'freshkey' ? 'post' : action
  const who = ['expire', 'interrupt'].includes(op)
    ? 'LAB'
    : op === 'authorize' && x.kind === 'buy'
      ? 'DIST'
      : actor
  const result = await call(
    `exchanges/${x.id}/${op}`,
    { actor: who },
    op === 'post' ? (action === 'freshkey' ? 'again-' : 'pay-') + x.id : undefined
  )
  await refresh()
  const message = {
    authorized: 'Approved. Check the source notes next.',
    reserved: 'Notes reserved. No balance has moved yet.',
    custody: 'Notes received. They stay unavailable until credited or returned.',
    posted: 'Posted once. Physical payout still needs a report.',
    completed: 'Exchange complete. Open Evidence to inspect the journal.',
    unresolved: 'Cash report missing. The hold remains.',
    expired: 'Hold released.',
    cancelled: 'Request cancelled.',
    returned: 'Notes returned.'
  }
  render(
    result.result === 'replayed'
      ? 'Original receipt returned. No second transfer.'
      : result.result === 'expired'
        ? 'Reply expired. The original receipt ID survives.'
        : message[result.state]
  )
}
async function dispatch(id) {
  if (['play', 'replay', 'next', 'back'].includes(id)) {
    if (id === 'play' || id === 'replay') {
      if (frame === 2 || id === 'replay' || $('picture').dataset.frame === 'live') shot(0)
      play(id === 'replay' || !timer)
    } else {
      play(false)
      shot((frame + (id === 'next' ? 1 : 2)) % 3)
    }
    return
  }
  if (id === 'theme') {
    const light = document.documentElement.dataset.theme !== 'light'
    theme(light)
    localStorage.setItem('kheya.theme', light ? 'light' : 'dark')
    return
  }
  if (id === 'resume') {
    play(false)
    return counter()
  }
  if (id === 'close') return close()
  if (id === 'cases') return cases()
  if (id.startsWith('load-') || id.startsWith('old-')) {
    const old = id.startsWith('old-') ? saved()[+id.slice(4)] : null
    await load(old?.fixture || id.slice(5), old?.run)
    close(false)
    scrollTo(0, 0)
    if (['race', 'independent'].includes(fixture)) contest()
    if (['short', 'missing', 'late'].includes(fixture)) await cover()
    return
  }
  if (!view) return load()
  if (id === 'desk') return desk()
  if (id === 'drawer') return drawer()
  if (id === 'proof') return proof()
  if (id === 'cover') return cover()
  if (id === 'race') return contest()
  if (id === 'compete') return compete()
  if (id === 'model') return model()
  if (id === 'calculate') return calculate()
  if (id === 'group' || id === 'alternating') {
    $('orders').value = id === 'group' ? 'IIIOOO' : 'IOIOIO'
    return calculate()
  }
  if (id.startsWith('count-')) {
    const d = id.slice(6),
      r = await call('count/' + d, {})
    $('count' + d).textContent =
      `Counted ${money(r.observed)}. ${r.frozen ? 'Frozen for review.' : 'Matches recorded and pending notes.'}`
    return
  }
  if (id.startsWith('event-')) {
    const target = sheet.querySelector('[data-do="' + id + '"]')
    const expand = target.getAttribute('aria-pressed') === 'false'
    sheet.querySelectorAll('.event').forEach((b) => b.setAttribute('aria-pressed', 'false'))
    target.setAttribute('aria-pressed', expand)
    target.scrollIntoView({ block: 'nearest' })
    return
  }
  if (id === 'decision' || id.startsWith('judge-'))
    return decision(id === 'decision' ? selected : id.slice(6))
  if (id === 'risk') {
    $('judgment').textContent =
      'Either action risks paying twice if the notes already changed hands. What evidence is missing?'
    return
  }
  if (id.startsWith('hold-')) {
    $('judgment').innerHTML =
      'Keep the funds unavailable while checking the register and recounting. The receipt proves only the posting.' +
      btn('truth-' + id.slice(5), 'Reveal simulated outcome')
    return
  }
  if (id.startsWith('truth-')) {
    const r = await call('reveal/' + id.slice(6))
    $('judgment').textContent =
      `Simulation reveal. The cashier ${r.paid ? 'handed over the notes' : 'did not hand over the notes'}. The service could not know that from the receipt.`
    $('judgment').tabIndex = -1
    $('judgment').focus()
    return
  }
  play(false)
  close(false)
  if (id === 'customer' || id === 'agent' || id === 'person' || id.startsWith('role-')) {
    const who =
      id === 'customer'
        ? person
        : id === 'agent'
          ? 'AGENT'
          : id === 'person'
            ? person === 'SISTER'
              ? 'CUSTOMER'
              : 'SISTER'
            : id.slice(5)
    await change(who)
    focusPhone()
    return
  }
  if (id === 'tick' || id === 'expireBody') {
    const { tick } = await call('advance', { steps: id === 'tick' ? 1 : 24 })
    await refresh()
    render(`Clock advanced to ${tick}.`)
    focusPhone()
    return
  }
  if (id === 'balance') {
    show = !show
    const prior = $('status').textContent
    render(prior)
    screen.querySelector('.wallet button').focus({ preventScroll: true })
    return
  }
  if (id === 'supply')
    return panel(
      'Replenish',
      `<p>Swap drawer cash for electronic funds or sell the agent’s electronic funds for notes. The distributor takes one tick to arrive.</p>` +
        btn('form-buy', 'Buy electronic funds') +
        btn('form-sell', 'Request notes')
    )
  if (id.startsWith('form-') || id === 'edit') {
    const kind = id.slice(5)
    if (id !== 'edit')
      draft = {
        kind,
        number: '072',
        amount: '',
        drawer: 'A',
        customer: kind === 'in' ? 'CUSTOMER' : kind === 'out' ? person : 'DIST'
      }
    page = 'form'
    render('Use training agent 072. Whole taka only.')
    focusPhone()
    return
  }
  if (id.startsWith('key-')) {
    const key = id.slice(4),
      a = $('amount')
    a.value =
      key === 'Clear' ? '' : key === '⌫' ? a.value.slice(0, -1) : (a.value + key).slice(0, 6)
    return
  }
  if (id === 'review') {
    const amount = $('amount').value,
      number = $('number')?.value || ''
    if (draft.kind === 'out' && number !== '072')
      throw Error('Only training agent 072 is available.')
    if (!/^[1-9]\d{0,5}$/.test(amount)) throw Error('Enter a positive whole amount in taka.')
    Object.assign(draft, {
      number,
      amount,
      drawer: $('till')?.value || 'A',
      customer: $('holder')?.value || draft.customer
    })
    page = 'review'
    render('Check both parties before you continue.')
    focusPhone()
    return
  }
  if (id === 'submit') {
    const { kind, customer, drawer, amount } = draft
    const r = await call('requests', { actor, kind, customer, drawer, amount: +amount * 100 })
    selected = r.exchange
    page = 'detail'
    await refresh()
    render('Request saved. Authorization is separate.')
    focusPhone()
    return
  }
  if (id === 'lost') {
    counter()
    const ref = selected
    await call(`exchanges/${ref}/post`, { actor }, 'pay-' + ref)
    screen.innerHTML =
      `<h3>Reply interrupted</h3><p>Training fault. The app discarded the response to ${short(ref)}.</p>` +
      go('detail', 'Look up original request') +
      btn('retry', 'Retry original key')
    note('A missing reply leaves the phone uncertain. Check the saved records.')
    focusPhone()
    return
  }
  if (id.startsWith('act-') || ['retry', 'freshkey'].includes(id)) {
    await execute(id.startsWith('act-') ? id.slice(4) : id)
    focusPhone()
    return
  }
  if (id.startsWith('pick-')) {
    selected = id.slice(5)
    page = 'detail'
  } else page = id
  await refresh()
  render()
  focusPhone()
}
async function safe(fn) {
  if (busy) return
  busy = true
  document.body.setAttribute('aria-busy', 'true')
  try {
    await fn()
  } catch (error) {
    const msg =
      error.name === 'TimeoutError' || error instanceof TypeError
        ? 'Connection interrupted. Check History before trying again.'
        : error.message
    if (sheet.open) {
      const p = document.createElement('p')
      p.className = 'notice'
      p.setAttribute('role', 'alert')
      p.textContent = msg
      $('inside').prepend(p)
      sheet.scrollTop = 0
    } else {
      note(
        msg === 'Insufficient notes'
          ? 'Insufficient notes. Check the drawer, then try a deposit from Agent Home.'
          : msg,
        true
      )
      if (!view)
        screen.innerHTML =
          go('reconnect', 'Start a new shift') + btn('cases', 'Resume a saved shift')
      $('status').scrollIntoView({ block: 'nearest' })
    }
  } finally {
    busy = false
    document.body.removeAttribute('aria-busy')
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-do]')
  if (b) safe(() => dispatch(b.dataset.do))
})
safe(async () => {
  const previous = saved()[0]
  try {
    await load(previous?.fixture || 'shop', previous?.run)
  } catch (error) {
    if (!previous || error.message !== 'Unknown run') throw error
    await load()
    note('Saved shift unavailable. A new shop is ready.')
  }
  if (!previous && !reduced.matches) play(true)
})
