import { scene, script } from './ghat.js'
import { network, stopMap } from './map.js'
const $ = (s) => document.querySelector(s),
  main = $('main'),
  dialog = $('dialog')
const money = (n) => '₹' + (n / 100).toLocaleString('en-IN')
const button = (action, label, style = '', disabled = false) =>
  `<button data-do="${action}" class="${style}" ${disabled ? 'disabled' : ''}>${label}</button>`
const group = (...items) => '<div class="row">' + items.join('') + '</div>'
const list = (data) =>
  Object.entries(data)
    .map(([k, v]) => `<div class="line"><span>${k}</span><b>${v}</b></div>`)
    .join('')
const json = (v) => '<pre>' + JSON.stringify(v, null, 2).replaceAll('<', '&lt;') + '</pre>'
const choice = (id, labels, selected) =>
  `<select id="${id}" aria-label="${id}">${labels.map((v) => `<option ${selected === v ? 'selected' : ''}>${v}</option>`).join('')}</select>`
const headings = {
  home: 'Story',
  mobile: 'Riya’s phone',
  architecture: 'UPI architecture',
  trace: 'Transaction trace',
  experiments: 'Payment experiments'
}
const phases = {
  authorized: 'Route request',
  routed: 'Process debit',
  debited: 'Process receiving bank',
  credited: 'Continue response',
  providerPaid: 'Continue response',
  answered: 'Deliver receipt',
  silent: 'Deliver delayed receipt',
  rejected: 'Post reversal'
}
const presets = {
  standard: ['Payment delivered', 'Follow one complete transfer.', {}],
  lost: ['Lost response', 'The merchant feed can lag behind the bank.', { fault: 'lost' }],
  independent: [
    'Two payment requests',
    'Allow a second instruction while the first is unresolved.',
    { fault: 'lost', policy: 'independent' }
  ],
  unlinked: [
    'Missing order link',
    'Remove the second trusted booking reference.',
    { fault: 'lost', policy: 'independent', unlink: true }
  ],
  protected: [
    'Shared provider order',
    'Reuse the original provider order.',
    { fault: 'lost', policy: 'protected' }
  ],
  reject: ['Credit rejected', 'Observe noncredit before reversal.', { fault: 'reject' }],
  blind: ['Investigate', 'Choose the next record before the audit opens.', { mode: 'investigate' }]
}
let pan
function frameScene(animate = false) {
  const svg = $('.scene')
  if (!svg) return
  const w = svg.clientWidth,
    h = svg.clientHeight
  const payment = beat >= 7 && beat <= 10
  const span = Math.min(payment ? 1310 : 1440, (760 * w) / h)
  const height = (span * h) / w
  const left = payment
    ? Math.max(0, 1440 - span)
    : Math.max(
        0,
        (beat === 11 ? 1170 : w <= 690 && beat === 3 ? 785 + span / 2 : w <= 690 ? 1210 : 1180) -
          span,
        (1440 - span) / 2
      )
  // Keep the ferry between the left edge and the couple on narrow river views.
  const ferry = svg.querySelector('.ferry')
  if (payment && left > 285) {
    const scale = Math.max(0.3, Math.min(1, (822 - left) / 350))
    const offset = left + 14 + 175 * scale - 478
    ferry.style.transform = 'translateX(' + offset + 'px) scale(' + scale + ')'
  } else ferry.style.removeProperty('transform')
  const target = [left, Math.max(0, Math.min(734 - height, payment ? 206 : 258)), span, height]
  cancelAnimationFrame(pan)
  const from = svg.getAttribute('viewBox').split(' ').map(Number)
  if (animate !== true || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    svg.setAttribute('viewBox', target.join(' '))
    return
  }
  const start = performance.now()
  function move(now) {
    const t = Math.min(1, Math.max(0, (now - start) / 850))
    svg.setAttribute(
      'viewBox',
      target.map((v, i) => from[i] + (v - from[i]) * t * t * (3 - 2 * t)).join(' ')
    )
    if (t < 1) pan = requestAnimationFrame(move)
  }
  pan = requestAnimationFrame(move)
}
window.addEventListener('resize', frameScene)
let session = JSON.parse(sessionStorage.getItem('ghat') || 'null'),
  page,
  live,
  snap,
  prior,
  phone = 'home',
  records = {},
  busy = false,
  beat = 0,
  clock,
  reel,
  notice = '',
  role = 'PhonePe',
  pid = 'P1',
  layer = 'journal'
const remember = () => sessionStorage.setItem('ghat', JSON.stringify(session))
const blind = () => session?.blind
const historic = () => snap && snap.seq !== live.seq
const current = () => snap?.payments.find((p) => p.payment === pid) || snap?.payments.at(-1)
const title = (v) => v[0].toUpperCase() + v.slice(1)
const show = (name, html) => {
  $('#inside').innerHTML = '<h2 id="modalTitle">' + name + '</h2>' + html
  dialog.showModal()
}
const announce = (s) => {
  $('#speak').textContent = s
}
function problem(err) {
  clearInterval(reel)
  $('#error').hidden = false
  $('#error').innerHTML =
    (err instanceof TypeError
      ? 'Cannot reach the payment service. Check the connection.'
      : err.message.replaceAll('<', '&lt;')) +
    ' ' +
    button('refresh', 'Read current state') +
    button('new', 'New case')
  announce('Check the service or read current state.')
}
async function api(path, data) {
  const res = await fetch(path, {
    method: data ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + (session?.operator || '')
    },
    body: JSON.stringify(data)
  })
  const r = await res.json()
  if (!res.ok) throw Error(r.error || 'Service unavailable')
  return r
}
const view = (r, seq) => api('/views/' + r + (seq ? '?at=' + seq : ''))
async function sync(at = session?.at) {
  if (!session) return
  const r = ['PhonePe', 'Paytm', 'bank', 'merchant']
  if (!blind()) {
    live = await view('audit')
    snap = at && at < live.seq ? await view('audit', at) : live
    prior = snap.seq > 1 ? await view('audit', snap.seq - 1) : null
    if (session.consent) r.push('myupi')
  } else live = snap = prior = null
  records = Object.fromEntries(await Promise.all(r.map(async (k) => [k, await view(k, snap?.seq)])))
  session.at = historic() ? snap.seq : null
  remember()
}
async function start(name) {
  const keys = await api('/runs', presets[name][2])
  session = { operator: keys.operator, name, blind: name === 'blind' }
  remember()
  pid = 'P1'
  role = 'PhonePe'
  phone = 'home'
  notice = ''
  await sync()
}
async function mutate(action, data = {}) {
  if (historic()) throw Error('Return to Live to make a change.')
  const r = await api('/actions', { action, ...data })
  if (r.payment) pid = r.payment
  if (action === 'decide') {
    session.blind = false
    remember()
  }
  notice = [
    r.payment || r.receipt,
    r.action,
    r.state,
    r.balance !== undefined ? money(r.balance) : ''
  ]
    .filter(Boolean)
    .join(' · ')
  announce(notice)
  return r
}
function heading() {
  return `<div class="heading"><div><small class="eyebrow">O17 · Godhuli Jaljatra · ₹500</small><h1>${headings[page]}</h1></div>
 ${group('<b>' + (blind() ? '' : session.name === 'blind' ? 'Review · ' : 'Watch · ') + presets[session.name][0] + '</b>', button('new', 'New case'), button('reset', 'Reset'))}</div>
 ${
   blind()
     ? ''
     : `<div class="strip">${button('prev', 'Previous', '', snap.seq === 1)}
 <label>Record ${snap.seq} / ${live.seq}<input aria-label="Recorded event" type="range" min="1" max="${live.seq}" value="${snap.seq}"></label>
 ${button('next', 'Next', '', !historic())}${button('live', historic() ? 'Back to live' : 'Live', '', !historic())}
 <strong>${notice || snap.trace.at(-1).action}</strong></div>`
 }`
}
function home() {
  main.innerHTML = `<article class="story">${scene()}<div class="shade"></div><div class="caption"></div>
 <div class="film">${button('backbeat', 'Previous')}${button('play', 'Play story', 'primary')}${button('forward', 'Next')}${button('replay', 'Replay')}
 <span id="count"></span><span class="grow"></span>${button('skip', 'Skip to payment →')}</div></article>`
  paintStory()
}
function paintStory() {
  const [who, bn, en] = script[beat]
  const stage = $('.story')
  const previous = Number(stage.dataset.beat)
  stage.dataset.beat = beat
  frameScene(
    Number.isFinite(previous) && (previous >= 7 !== beat >= 7 || previous === 11 || beat === 11)
  )
  stage.className =
    'story ' +
    (clock ? 'running ' : '') +
    (beat === 11 ? 'ending' : beat === 0 ? 'opening' : 'dialogue') +
    (beat >= 5 ? ' rose' : '') +
    (beat >= 7 ? ' booking' : '')
  $('.caption').innerHTML =
    `<small class="eyebrow">${who}</small><h1 lang="${beat && beat !== 7 ? 'bn' : 'en'}">${bn}</h1><p>${en}</p>
 ${beat === 0 ? group(button('play', 'Play story', 'sun'), button('go:mobile', 'Open phone')) : beat === 10 ? group(button('incident', 'Investigate payment', 'primary'), button('go:architecture', 'Explore architecture')) : beat === 11 ? button('replay', 'Back to the beginning') : ''}`
  $('#count').textContent = beat === 11 ? 'Epilogue' : beat + 1 + ' / 11'
  $('.film [data-do=play]').textContent = clock
    ? 'Pause'
    : beat === 10 || beat === 11
      ? 'Replay'
      : 'Play'
  $('.film [data-do=backbeat]').disabled = beat === 0
  $('.film [data-do=replay]').hidden = beat >= 10
  $('.film [data-do=skip]').hidden = beat >= 10
  $('.film [data-do=play]').hidden = beat === 0
  $('.film [data-do=forward]').disabled = beat >= 10
  announce(who + '. ' + en)
}
function pause() {
  clearInterval(clock)
  clock = null
}
function play() {
  if (clock) {
    pause()
    paintStory()
    return
  }
  if (beat >= 10) beat = 0
  function tick() {
    beat++
    if (beat >= 10) pause()
    paintStory()
  }
  clock = setInterval(tick, 5300)
  tick()
}
function decision() {
  const r = records[role]
  const result =
    role === 'bank'
      ? list({
          'Account A': money(r.accounts.find((x) => x.account === 'A').balance),
          'Posted debit': money(r.entries[0].paise)
        })
      : role === 'merchant'
        ? list({ Booking: 'O17', Due: '₹500', Receipts: r.receipts.length })
        : r.history.length
          ? list({
              Payment: r.history[0].payment,
              Reference: r.history[0].network,
              Amount: '₹500',
              Status: r.history[0].result
            })
          : '<p>No local payment record in this app.</p>'
  const windowView = `<section class="phone ${role === 'Paytm' ? 'cyan' : 'violet'}"><div class="screen"><div class="status">17:32 <span>5G</span></div><div class="glass"><div class="appBar"><small>Read only</small><h2>${title(role)}</h2></div><div class="inner">${result}<details><summary>Source records</summary>${json(r)}</details></div></div><div class="dock">${button('role:PhonePe', 'PhonePe')}${button('role:Paytm', 'Paytm')}</div></div></section>`
  return '<div class="station">' + windowView + decisionControls() + '</div>'
}
function decisionControls() {
  return `<section class="panel pad"><small class="eyebrow">Investigate · Independent observations</small><h2>Did the receiving bank post the credit?</h2><p>Choose a source. The first screen can look the same for two different outcomes.</p>
 ${group(...['PhonePe', 'Paytm', 'bank', 'merchant'].map((k) => button('role:' + k, title(k), role === k ? 'primary' : '')))}
 <p>Payment P1 · ₹500 · PhonePe shows a pending result.</p>
 <h3>What would you do next?</h3>${group(...['check beneficiary', 'unknown', 'pay again'].map((k) => button('decide:' + k, title(k))))}<p>Choose once to reveal the recorded outcome. This choice never sends money.</p></section>`
}
function journey() {
  const p = current(),
    last = snap.trace.at(-1)
  const action = p && phases[p.phase]
  const outstanding = snap.inquiries.some((x) => x.payment === p?.payment)
  const effect = {
    authorized: 'The app authorized a request. The bank has not yet posted a debit.',
    routed: 'The switch identified the two banks. Advance to check the payer’s balance.',
    debited: 'The payer bank committed a debit. The receiving bank has a separate decision.',
    credited: 'The receiving bank posted a credit. The merchant feed can still be empty.',
    'reply lost': 'The app missed the response. Check the original status or switch apps in Home.',
    'receipt observed': 'The merchant can now verify the receipt in Experiments.',
    select: 'The active route changed. The switch alone did not move money.',
    reversed: 'The remitter posted a return for a confirmed failed credit.',
    answer: 'The reply describes the original instruction. Check the statement for bank entries.'
  }
  const showDecision = snap.decision
    ? '<p>Your choice: ' +
      snap.decision +
      '. ' +
      (snap.trace.find((t) => t.action === 'decide').seq > 5
        ? 'The first credit had committed before the lost reply.'
        : 'The receiving bank had yet to post the credit.') +
      ' Check the receiving record before paying again.</p>'
    : ''
  return `<section class="panel pad journey"><small class="eyebrow">${historic() ? 'Recorded observation' : 'Latest observation'}</small>
 <h2>${title(last.action)}</h2>
 <p>${effect[last.action] || [last.source, last.details.payment || snap.selected.app, last.details.state].filter(Boolean).join(' · ')}</p>
 <div class="mini">${snap.trace
   .slice(-4)
   .map((r) => button('at:' + r.seq, r.seq + ' · ' + r.source + ' · ' + r.action))
   .join('')}</div>
 ${showDecision}
 ${
   p
     ? `${group(...snap.payments.map((q) => button('pid:' + q.payment, q.payment + ' · ' + q.app, p === q ? 'primary' : '')))}
 ${list({ 'Payment reference': p.network, 'App status': p.result, 'Recorded phase': p.phase, 'Merchant receipt': snap.receipts.find((x) => x.payment === p.payment)?.receipt || 'Awaiting evidence' })}
 ${historic() ? button('live', 'Back to live') : group(action ? button('step', action, 'primary') : '', button(outstanding ? 'answer' : 'ask', outstanding ? 'Read status reply' : 'Check original status'))}`
     : '<p>Open PhonePe or Paytm. Choose the bank account and verify the merchant before authorizing a payment.</p>'
 }
 ${group(button('go:architecture', 'View route'), button('go:trace', 'Inspect trace'))}
 </section>`
}
function phoneView() {
  const sel = snap?.selected || { app: 'PhonePe', account: 'A' },
    app = sel.app,
    account = sel.account
  const bank = records.bank,
    appView = records[app],
    own = appView.history.at(-1)
  const launcher = (id, label, mark, style) =>
    button(id, '<span class="tile ' + style + '">' + mark + '</span>' + label, 'appIcon')
  const history = (rows) =>
    rows
      .map((x) =>
        button(
          'detail:' + x.payment,
          `<b>${x.app} · ${x.payment}</b><br>${money(x.amount)} · ${x.result} ›`,
          'entry'
        )
      )
      .join('') || '<p>No activity in this view.</p>'
  const appHome = `<div class="appBar"><b>${app}</b> <small>Training app</small><h2>Godhuli Jaljatra</h2>${app === 'PhonePe' ? 'Transfer money' : 'UPI payments'}</div>
 <div class="inner">${app === 'Paytm' ? button('history', 'Balance & history →', 'entry') : ''}
 ${button('accounts', sel.remitter + ' · ' + account + ' ▾', 'entry')}<small>${sel.payerAddress}</small>
 ${button('scan', app === 'Paytm' ? 'Scan any QR' : 'Scan & pay', 'scan', historic())}
 ${app === 'PhonePe' ? button('history', 'Transaction history →', 'entry') : ''}
 ${own ? history([own]) : ''}${button('help', 'Payment help', 'plain')}</div>`
  let screen
  if (phone === 'home')
    screen = `<div class="garden"><p>কলকাতা · Kolkata</p><div class="icons">${launcher('app:PhonePe', 'PhonePe', 'पे', 'purple')}${launcher('app:Paytm', 'Paytm', 'Pay', 'blue')}${launcher('bank', 'Bank', '₹', 'green')}${launcher('messages', 'Messages', '✉', 'gold')}${launcher('myupi', 'MyUPI', 'UPI', 'indigo')}</div></div>`
  else if (phone === 'app') screen = appHome
  else if (phone === 'accounts')
    screen =
      '<h2>Linked accounts</h2>' +
      ['A', 'B']
        .map((k, i) =>
          button(
            'account:' + k,
            (i ? 'Garden' : 'Bengal') + ' Bank · ' + k + ' ' + (k === account ? '✓' : ''),
            'entry',
            historic()
          )
        )
        .join('') +
      '<p>Training device verified. Both banks found a matching mobile registration.</p>'
  else if (phone === 'scan')
    screen = `<h2>Merchant QR</h2><div class="scanBox" role="img" aria-label="Fictional QR for two cruise tickets"><svg viewBox="0 0 21 21" fill="currentColor">${Array.from(
      { length: 441 },
      (_, i) => {
        const x = i % 21,
          y = Math.floor(i / 21)
        const a = x > 13 ? x - 14 : x,
          b = y > 13 ? y - 14 : y
        const d = Math.max(Math.abs(a - 3), Math.abs(b - 3))
        const mark = d <= 3 && (x < 7 || y < 7) ? d !== 2 : (i * 37 + x * y * 13) % 43 < 19
        return mark ? `<rect x="${x}" y="${y}" width="1" height="1"/>` : ''
      }
    ).join(
      ''
    )}</svg></div><b>Godhuli Jaljatra</b><p>${sel.address}</p><h2>₹500</h2>Two tickets · ${sel.remitter}${button('authorize', 'Authorize ₹500', 'scan', historic() || snap.payments.length >= 2)}<small>Simulation only. No PIN or real payment.</small>`
  else if (phone === 'bank' || phone === 'messages')
    screen =
      '<h2>' +
      (phone === 'bank' ? 'Bank statement' : 'Bank messages') +
      '</h2>' +
      (phone === 'bank'
        ? list(
            Object.fromEntries(
              bank.accounts.map((a) => [
                a.account === 'A' ? 'Bengal · A' : 'Garden · B',
                money(a.balance)
              ])
            )
          )
        : '') +
      bank.entries
        .map(
          (j) =>
            `<p>${j.payment} · ${j.effect}<br>${j.debit === 'clearing' ? 'Credit' : 'Debit'} ${money(j.paise)} · ${j.debit === 'clearing' ? j.credit : j.debit}</p>`
        )
        .join('') +
      (bank.entries.length ? '' : '<p>No postings yet.</p>')
  else if (phone === 'myupi')
    screen =
      '<h2>MyUPI</h2><p>Simulated cross-app access. Allow this session to display linked UPI activity?</p>' +
      button('combined', 'Show activity')
  else if (phone === 'combined') screen = '<h2>MyUPI history</h2>' + history(records.myupi.history)
  else if (phone === 'help')
    screen =
      '<h2>Payment help</h2><p>Open the original transfer to check its reference. A pending response leaves the credit uncertain.</p>' +
      button('history', 'Find payment')
  else if (phone === 'detail') {
    const p = (records.myupi || appView).history.find((x) => x.payment === pid)
    screen = p
      ? '<h2>' +
        p.app +
        '</h2>' +
        list({ Reference: p.network, Amount: money(p.amount), To: p.address, Status: p.result }) +
        button(
          snap.inquiries.some((x) => x.payment === pid) ? 'answer' : 'ask',
          'Check status',
          'entry',
          historic()
        )
      : 'No record here.'
  } else screen = '<h2>' + app + ' history</h2>' + history(appView.history)
  return `<section class="phone ${app === 'PhonePe' ? 'violet' : 'cyan'}"><div class="screen"><div class="status">17:32 <span>▴ 5G ▰</span></div><div class="glass ${['app', 'home'].includes(phone) ? '' : 'inner'}">${screen}</div><div class="dock">${button('homephone', 'Home')}${button('launch', 'App')}${button('history', 'History')}</div></div></section>`
}

function trace() {
  const rows = live.trace,
    selected = rows[snap.seq - 1]
  const sources = [...new Set(rows.map((r) => r.source))]
  const tabs = [
    'journal',
    'accounts',
    'payments',
    'receipts',
    'allocations',
    'refunds',
    'inquiries',
    'notices',
    'provider_orders'
  ]
  const a = prior?.[layer] || [],
    b = snap[layer]
  const changes = tabs.filter((k) => JSON.stringify(prior?.[k] || []) !== JSON.stringify(snap[k]))
  const eventPayment = snap.payments.find((p) => p.payment === selected.details.payment)
  const status = eventPayment
    ? eventPayment.app + ' · ' + eventPayment.network + ' · ' + eventPayment.result
    : 'Booking O17'
  return `<section class="panel pad">
 <div class="row"><h2>Execution waterfall</h2><span class="grow"></span>${button('reel', reel ? 'Pause' : 'Replay records')}${button('go:mobile', 'Open phone')}</div>
 <p>Each column marks a committed step. Spacing shows order, not network latency.</p>
 <div class="scroll" id="water"><div class="water" style="grid-template-columns:120px repeat(${rows.length},62px)"><span>Source</span>${rows.map((r) => button('at:' + r.seq, r.seq, r.seq === snap.seq ? 'primary' : '')).join('')}
 ${sources.map((source) => '<strong>' + source + '</strong>' + rows.map((r) => (r.source === source ? `<button class="dot ${r.seq === snap.seq ? 'active' : ''}" data-do="at:${r.seq}" aria-label="Record ${r.seq} ${r.action}" title="${r.action}">${r.details.payment || r.details.receipt || '•'}</button>` : '<span></span>')).join('')).join('')}</div></div></section>
 <div class="split"><section class="panel pad"><small class="eyebrow">Record ${selected.seq} · ${selected.source}</small><h2>${title(selected.action)}</h2>
 ${list({ Occurred: selected.occurred.slice(11, 23) + ' UTC', Observed: selected.observed.slice(11, 23) + ' UTC' })}
 <h3>Phone observation</h3><p>${status}</p><h3>Recorded message</h3>${json(selected.details)}${button('go:architecture', 'View architecture')}</section>
 <section class="panel pad"><h2>PostgreSQL records</h2><p>Changed here · ${changes.join(', ') || 'observation only'}</p>${choice('relation', tabs, layer)}<p>${JSON.stringify(a) === JSON.stringify(b) ? 'No row changed here.' : 'This step changed the selected records.'}</p><h3>Before</h3>${json(a)}<h3>After</h3>${json(b)}</section></div>`
}
function experiments() {
  const m = records.merchant,
    t = m.totals
  return `<div class="split"><section class="panel pad"><h2>Change one condition</h2><p>Each choice starts a fresh run. The previous run stays in PostgreSQL.</p>
 ${Object.entries(presets)
   .map(([id, [name, desc]]) =>
     button('preset:' + id, '<b>' + name + ' ↗</b><br>' + desc, 'option')
   )
   .join('')}
 </section><section class="panel pad"><h2>Current booking · O17</h2>
 ${list({ Due: money(t.due), 'Linked receipts': money(t.linked), Allocated: money(t.allocated), 'Unassigned credit': money(t.unassigned), 'Posted return': money(t.returned), 'Known excess': money(t.excess) })}
 ${
   m.receipts
     .map((r) => {
       const a = m.allocations[0],
         f = m.refunds.find((x) => x.receipt === r.receipt)
       return `<h3>${r.receipt} · ${r.payment} · ${money(r.paise)}</h3><p>${r.binding || 'No trusted link'} · ${a?.receipt === r.receipt ? 'Allocated' : f?.state || 'Unallocated'}</p>
 ${historic() ? '' : group(button('notify:' + r.receipt, 'Deliver E' + r.receipt.slice(1)), button('extra:' + r.receipt, 'New event'), !a ? button('allocate:' + r.receipt, 'Allocate') : a.receipt !== r.receipt && r.binding && f?.state !== 'posted' ? button((f ? 'return:' : 'refund:') + r.receipt, !f ? 'Request return' : f.state === 'requested' ? 'Send return' : 'Post to payer') : '')}`
     })
     .join('') || '<p>No receipt visible yet. Advance the payment on Mobile.</p>'
 }
 ${m.notices.length ? json(m.notices) : ''}
 ${group(button('go:mobile', 'Open phone'), button('go:trace', 'View trace'))}
 ${current() && !historic() ? '<h3>Inquiry sharing</h3><p>Submit four status requests against ' + current().network + '. Inspect how many share the outstanding lookup.</p>' + button('burst', 'Send four inquiries') : ''}
 ${t.allocated && !t.excess && !t.unassigned && !historic() && snap.payments.every((p) => p.phase === 'delivered' || p.phase === 'reversed' || p.phase === 'declined') ? button('ending', 'Return to the Ghat', 'primary') : ''}
 </section></div>`
}
function navigate(id) {
  location.hash = id
}
function paint() {
  const focus = document.activeElement?.dataset.do
  const oldScroll = $('.glass')?.scrollTop
  stopMap()
  document.body.classList.toggle('cinema', page === 'home')
  document
    .querySelectorAll('nav a')
    .forEach((a) =>
      a.getAttribute('href') === '#' + page
        ? a.setAttribute('aria-current', 'page')
        : a.removeAttribute('aria-current')
    )
  if (page === 'home') {
    home()
    return
  }
  if (!session || !records.bank) {
    main.innerHTML = '<p>Opening the payment service…</p>'
    return
  }
  let content = ''
  if (blind()) content = decision()
  else if (page === 'mobile')
    content = `<div class="station">${phoneView()}<div>${journey()}<section class="hint"><b>Training phone · ${snap.selected.app}</b><p>Switch apps using Home. A new payment needs a separate authorization. Use Experiments to assign a receipt.</p>${button('go:experiments', 'Merchant records')}</section></div></div>`
  else if (page === 'architecture') {
    const selected = snap.selected
    content = `<div class="row controls">${choice('app', ['PhonePe', 'Paytm'], selected.app)}${choice('account', ['A', 'B'], selected.account)}${choice('address', ['godhuli@riverbank', 'godhuli@jetty', 'godhuli@direct', 'tea@riverbank', 'invalid'], selected.address)}
  ${button('resolve', 'Resolve route', 'primary', historic())}${button('go:mobile', 'Open phone')}${button('go:trace', 'View trace')}</div><div id="map"></div>`
  } else if (page === 'trace') content = trace()
  else content = experiments()
  main.innerHTML = heading() + content
  if (!blind() && page === 'architecture') {
    const path = snap.selected
    const p = snap.payments.findLast(
      (p) => p.app === path.app && p.account === path.account && p.address === path.address
    )
    const event = snap.trace.at(-1)
    const observed = snap.payments.find((item) => item.payment === event.details.payment)
    const observedPath = observed && snap.routes[snap.payments.indexOf(observed)]
    const shown = observedPath || path
    const match = observed || p
    $('#map').append(
      network(
        shown,
        match,
        `${shown.payerAddress} · ${shown.remitter}<br>${match ? 'Recorded phase: ' + match.phase : 'Selected route · no matching instruction'}<br>Record ${event.seq} · ${event.action}`,
        event
      )
    )
    if (observedPath) for (const k of ['app', 'account', 'address']) $('#' + k).value = shown[k]
  }
  if ($('#water')) $('#water').scrollLeft = Math.max(0, 62 * snap.seq - $('#water').clientWidth / 2)
  if ($('.glass') && oldScroll && phone === 'app') $('.glass').scrollTop = oldScroll
  if (focus) {
    const target =
      main.querySelector('[data-do="' + CSS.escape(focus) + '"]') ||
      main.querySelector('.glass button:not(:disabled)') ||
      main
    target.focus({ preventScroll: true })
  }
}
async function route() {
  pause()
  clearInterval(reel)
  reel = null
  const wasStory = page === 'home'
  page = location.hash.slice(1)
  if (!Object.hasOwn(headings, page)) page = 'home'
  if (page !== 'home' && !records.bank) {
    main.innerHTML = '<p>Reading case…</p>'
    if (!session) await start('independent')
    else await sync()
  }
  paint()
  main.focus({ preventScroll: true })
  window.scrollTo(0, 0)
  if (
    wasStory &&
    page === 'mobile' &&
    $('.phone') &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    $('.phone').animate(
      [
        { opacity: 0, transform: 'translate(12%,12%) scale(.72)' },
        { opacity: 1, transform: 'none' }
      ],
      { duration: 560, easing: 'ease-out' }
    )
}
function cases() {
  show(
    'Start a new case',
    Object.entries(presets)
      .map(([key, [name, desc]]) =>
        button('preset:' + key, '<b>' + name + '</b><br>' + desc, 'option')
      )
      .join('')
  )
}
async function click(id) {
  const [op, arg] = id.split(':')
  if (op !== 'next' && op !== 'reel' && reel) {
    clearInterval(reel)
    reel = null
  }
  if (op === 'go') {
    navigate(arg)
    return
  }
  if (op === 'new') {
    if (dialog.open) dialog.close()
    cases()
    return
  }
  if (op === 'play') {
    play()
    $('.film [data-do=play]').focus({ preventScroll: true })
    return
  }
  if (['forward', 'backbeat', 'skip', 'replay'].includes(op)) {
    pause()
    beat =
      op === 'skip'
        ? 10
        : op === 'replay'
          ? 0
          : Math.min(10, Math.max(0, beat + (op === 'forward' ? 1 : -1)))
    paintStory()
    return
  }
  if (op === 'ending') {
    beat = 11
    navigate('home')
    return
  }
  if (op === 'refresh') {
    notice = ''
    dialog.close()
    if (session) await sync()
    else await start('independent')
    paint()
    return
  }
  if (op === 'reset') {
    show(
      'Reset this case?',
      `<p>A fresh run will replace this view. Earlier records stay in the database.</p>${button('preset:' + session.name, 'Start fresh', 'primary')}`
    )
    return
  }
  if (op === 'preset' || op === 'incident') {
    dialog.close()
    if (op === 'incident' && session) {
      show(
        'Start the investigation?',
        `<p>Open a fresh case with a hidden outcome, or keep your current payment.</p>${group(button('preset:blind', 'New investigation'), button('keep', 'Keep current case'))}`
      )
      return
    }
    await start(arg || 'blind')
    if (page === 'mobile') {
      paint()
      window.scrollTo(0, 0)
    } else navigate('mobile')
    return
  }
  if (op === 'keep') {
    dialog.close()
    navigate('mobile')
    return
  }
  if (op === 'role') {
    role = arg
    paint()
    announce('Showing ' + role + ' evidence')
    if (innerWidth < 690) $('.phone').scrollIntoView({ block: 'center' })
    return
  }
  if (op === 'decide') {
    await mutate('decide', { choice: arg })
    await sync()
    paint()
    return
  }
  if (op === 'reel') {
    if (reel) {
      clearInterval(reel)
      reel = null
      paint()
      return
    }
    await click('at:1')
    reel = setInterval(() => {
      if (!historic()) {
        clearInterval(reel)
        reel = null
        paint()
      } else if (!busy) run('next')
    }, 1500)
    paint()
    return
  }
  if (['prev', 'next', 'live', 'at'].includes(op)) {
    const at =
      op === 'at' ? Number(arg) : op === 'live' ? live.seq : snap.seq + (op === 'prev' ? -1 : 1)
    await sync(at)
    pid = snap.trace.at(-1).details.payment || snap.payments.at(-1)?.payment || 'P1'
    notice = ''
    if (phone === 'detail' || phone === 'scan') phone = 'app'
    paint()
    return
  }
  if (op === 'pid') {
    pid = arg
    phone = 'home'
    paint()
    return
  }
  const sel = snap.selected,
    p = current()
  if (op === 'app' || op === 'account' || op === 'resolve') {
    const app = op === 'resolve' ? $('#app').value : op === 'app' ? arg : sel.app
    const account = op === 'resolve' ? $('#account').value : op === 'account' ? arg : sel.account
    if (historic() && op === 'app' && app === sel.app) {
      phone = 'app'
      paint()
      return
    }
    await mutate('select', {
      app,
      account,
      address: op === 'resolve' ? $('#address').value : sel.address
    })
    phone = 'app'
    pid = snap.payments.findLast((p) => p.app === app && p.account === account)?.payment || pid
  } else if (op === 'authorize') {
    await mutate('pay', { key: 'A' + (snap.payments.length + 1) })
    phone = 'history'
  } else if (op === 'step') await mutate('step', { payment: p.payment })
  else if (op === 'answer' || op === 'ask')
    await mutate(op, { payment: p.payment, reference: p.network })
  else if (op === 'burst') {
    const states = []
    for (let i = 0; i < 4; i++)
      states.push((await mutate('ask', { payment: p.payment, reference: p.network })).state)
    notice = states.join(' · ')
  } else if (['notify', 'extra', 'allocate', 'refund', 'return'].includes(op)) {
    const event =
      op === 'notify' ? 'E' + arg.slice(1) : op === 'extra' ? 'E' + (100 + snap.seq) : undefined
    await mutate(op === 'extra' ? 'notify' : op, { receipt: arg, event })
  } else {
    if (op === 'combined') {
      records.myupi = await view('myupi', snap.seq)
      session.consent = true
      remember()
    }
    if (op === 'detail') pid = arg
    phone = op === 'homephone' ? 'home' : op === 'launch' ? 'app' : op
    paint()
    return
  }
  await sync(null)
  paint()
  if (page === 'mobile' && innerWidth < 690 && $('.journey')) {
    if (['authorize', 'step', 'ask', 'answer'].includes(op))
      $('.journey').scrollIntoView({ block: 'center' })
    else $('.phone').scrollIntoView({ block: 'center' })
  }
}
async function run(id) {
  if (busy) return
  busy = true
  main.setAttribute('aria-busy', 'true')
  $('#error').hidden = true
  try {
    await click(id)
  } catch (e) {
    dialog.close()
    problem(e)
  } finally {
    busy = false
    main.removeAttribute('aria-busy')
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-do]')
  if (b) run(b.dataset.do)
})
main.onchange = (e) => {
  if (e.target.type === 'range')
    run('at:' + e.target.value).then(() =>
      main.querySelector('input')?.focus({ preventScroll: true })
    )
  if (e.target.id === 'relation') {
    layer = e.target.value
    paint()
    $('#relation').focus({ preventScroll: true })
  }
}
$('#theme').value = localStorage.getItem('theme') || 'System'
function theme() {
  const value = $('#theme').value
  document.documentElement.dataset.theme = value
  localStorage.setItem('theme', value)
}
$('#theme').onchange = theme
theme()
window.onhashchange = () => route().catch(problem)
route().catch(problem)
