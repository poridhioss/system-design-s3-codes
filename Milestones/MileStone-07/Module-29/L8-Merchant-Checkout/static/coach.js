import { buildTrace, highlight, clearLog, record } from './network.js'
const $ = (id) => document.getElementById(id)
const show = (id, on = true) => ($(id).hidden = !on)
const text = (id, s) => ($(id).textContent = s)
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const dark = matchMedia('(prefers-color-scheme: dark)')
function theme() {
  document.documentElement.toggleAttribute(
    'data-dark',
    $('theme').value === 'Dark' || ($('theme').value === 'System' && dark.matches)
  )
}
dark.onchange = theme
$('theme').onchange = theme
theme()
let data,
  root,
  base,
  fault,
  busy = false,
  step = 0,
  schedule,
  timer
function focus(id) {
  $(id).focus({ preventScroll: true })
  $(id).scrollIntoView({ block: 'nearest' })
}
function say(bn, en) {
  text('bn', bn)
  text('en', '“' + en + '”')
}
$('profile').onsubmit = (e) => {
  e.preventDefault()
  const city = $('city').value
  text('who', $('alias').value.trim() || 'Mina')
  text('destination', city)
  text('local', 'ঢাকা থেকে ' + { Barishal: 'বরিশাল', Khulna: 'খুলনা', Faridpur: 'ফরিদপুর' }[city])
  $('personal').open = false
  $('personal').querySelector('summary').focus()
}
function screen(mode) {
  stop()
  for (const id of ['intro', 'choose', 'player', 'order'])
    show(id, id === mode || (id === 'choose' && mode === 'intro'))
  document.body.classList.toggle('active', mode !== 'intro')
  show('home', mode !== 'intro')
  document.body.classList.toggle('watching', mode === 'player')
  show('network', mode === 'player')
  show('ticket', mode === 'order' || (mode === 'player' && !!data))
  $('personal').open = false
}
function home() {
  if (busy) return
  data = null
  root = base = null
  screen('intro')
  say('টিকিটটা কোথায়?', 'Where’s my ticket?')
  $('cases').open = false
  text('alert', '')
  focus('investigate')
}
$('home').onclick = home

async function api(path, body, key) {
  const options = {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000)
  }
  if (key) options.headers['Idempotency-Key'] = key
  const tracked = !!root && (path === root || path.startsWith(root + '/'))
  const entry = {
    method: options.method,
    path: path.replace(root, '/api/runs/{run}'),
    body,
    name: path === root ? 'order' : path.split('/').at(-1),
    start: performance.now()
  }
  let r, result
  try {
    r = await fetch(path, options)
    entry.first = performance.now()
    result = await r.json()
  } finally {
    if (tracked)
      record({ ...entry, status: String(r?.status ?? 'Offline'), end: performance.now(), result })
  }
  if (!r.ok) throw Object.assign(new Error(result.error), { status: r.status })
  return result
}
function action(id, label, work) {
  $(id).onclick = async () => {
    if (busy) return
    busy = true
    text('alert', '')
    text('progress', label)
    const controls = document.querySelectorAll('button,select:not(#theme)')
    controls.forEach((c) => {
      if (c.tagName === 'SELECT') c.disabled = true
      else c.setAttribute('aria-disabled', 'true')
    })
    try {
      await work()
    } catch (e) {
      const message =
        e.status === 409
          ? e.message + '. Check the evidence before acting.'
          : (e.message || 'Check failed') +
            '. ' +
            (root
              ? 'Refresh the order before trying again.'
              : 'Check the server connection and retry.')
      if (!$('order').hidden) feedback(message, true)
      else {
        text('alert', message)
        $('alert').scrollIntoView({ block: 'nearest' })
      }
    } finally {
      busy = false
      text('progress', '')
      controls.forEach((c) => {
        c.disabled = false
        c.removeAttribute('aria-disabled')
      })
    }
  }
}
const current = () => data.attempts.at(-1)
const latest = () => data.observations.filter((o) => o.attempt === current().id).at(-1)
const price = (n) => '৳' + (n / 100).toFixed(2)
function feedback(s, warn = false) {
  $('feedback').toggleAttribute('data-warn', warn)
  text('feedback', s)
  if (s) focus('feedback')
}
function records() {
  const lines = [
    data.order.id + ' · ' + data.order.state + ' · ' + price(data.order.amount),
    ...data.attempts.map(
      (a) => a.id + ' · ' + (a.provider_id || 'No provider ID') + ' · ' + a.state
    ),
    ...data.observations.map(
      (o) =>
        o.attempt +
        ' · ' +
        o.verdict +
        ' · ' +
        (o.evidence.capture || o.evidence.error || o.evidence.state)
    ),
    ...data.captures.map((c) => c.id + ' · ' + c.attempt + ' · ' + price(c.amount))
  ]
  if (data.decision) lines.push('Release ' + data.decision.decision + ' · ' + data.decision.capture)
  const matches = lines.filter((s) =>
    s.toLowerCase().includes($('filter').value.toLowerCase().trim())
  )
  $('rows').replaceChildren(
    ...(matches.length ? matches : ['No matching records']).map((s) => {
      const p = document.createElement('p')
      p.textContent = s
      return p
    })
  )
  text('json', JSON.stringify(data, null, 2))
}
$('filter').oninput = records
function compare(o) {
  $('compare').replaceChildren()
  show('compare', !!o && !o.evidence.error)
  if ($('compare').hidden) return
  const e = o.evidence,
    a = current(),
    r = data.order
  for (const row of [
    ['Field', 'Expected', 'Received'],
    ['Payee', r.merchant, e.merchant],
    ['Order', r.id, e.order],
    ['Attempt', a.id, e.attempt],
    ['Provider ID', a.provider_id, e.ref],
    ['Poisha', r.amount, e.amount],
    ['Currency', r.currency, e.currency]
  ]) {
    const line = document.createElement('tr')
    if (row[0] !== 'Field' && row[1] !== row[2]) line.className = 'bad'
    row.forEach((val, index) => {
      const header = row[0] === 'Field' || index === 0
      const cell = document.createElement(header ? 'th' : 'td')
      if (header) cell.scope = row[0] === 'Field' ? 'col' : 'row'
      cell.textContent =
        (index === 2 && line.className === 'bad' ? 'Mismatch: ' : '') + (val ?? 'Unknown')
      line.append(cell)
    })
    $('compare').append(line)
  }
}
const explanations = {
  captured: 'The provider confirmed a full capture. Check the order and amount before release.',
  failed:
    'The provider definitively rejected this attempt. A new attempt needs fresh authorization.',
  authorized: 'The provider reserved the funds. The merchant still needs evidence of capture.',
  processing: 'The provider is processing this attempt. Check it again before acting.',
  created: 'The checkout exists. The provider has no confirmed payment yet.',
  unknown: 'The merchant has no conclusive result. Keep this attempt open.'
}
function render() {
  const a = current(),
    o = latest(),
    r = data.order,
    issued = !!data.decision
  base = root + '/attempts/' + a.id
  text('payee', r.merchant)
  text('phase', r.review ? 'Review required' : issued ? 'Released' : 'Pending')
  text(
    'refs',
    'Attempt ' + a.id +
      '  /  ' +
      (a.provider_id ? 'Provider ' + a.provider_id : 'No provider ID') +
      '  /  ' +
      r.amount.toLocaleString('en-US') +
      ' poisha (BDT)'
  )
  text(
    'ticket',
    issued
      ? 'Ticket issued · ' + data.decision.capture
      : !a.provider_id
        ? 'Checkout link missing'
        : !a.submitted
          ? 'Awaiting payment'
          : 'No ticket · Browser disconnected'
  )
  let msg = explanations[a.state]
  if (!o)
    msg = !a.provider_id
      ? 'The checkout creation reply disappeared. Which reference can you use?'
      : !a.submitted
        ? 'A new attempt is ready. Submit the payment once.'
        : 'The browser timed out. Which record can establish whether the payment succeeded?'
  if (o?.evidence.error)
    msg = 'Inquiry returned “' + o.evidence.error + '”. ' + explanations[a.state]
  if (o?.evidence.replayable === false && a.state === 'captured')
    msg =
      'The reply expired. Receipt ' + o.evidence.receipt + ' still confirms the original capture.'
  if (issued)
    msg =
      'Ticket issued against ' +
      data.decision.capture +
      '. Repeated release requests return the same decision.'
  if (o?.evidence.error === 'missing provider ID')
    msg = 'The provider ID is missing. Try the saved attempt ID ' + a.id + '.'
  if (o?.evidence.error === 'unsupported lookup')
    msg =
      'The provider cannot look up ' +
      a.id +
      '. Recover the provider ID through a verified source or escalate. Avoid another charge.'
  if (r.review)
    msg =
      data.captures.length > 1
        ? 'Two captures total ' +
          price(data.captures.reduce((n, c) => n + c.amount, 0)) +
          '. ' +
          (issued ? 'One ticket already exists.' : 'Release is blocked.') +
          ' Escalate the extra charge.'
        : 'The evidence conflicts with this order. Keep the ticket on hold for review.'
  text('message', msg)
  text('query', a.provider_id ? 'Check payment · ' + a.provider_id : 'Check provider ID')
  text('lookup', 'Use attempt ' + a.id)
  text('issue', issued ? 'View release' : 'Issue ticket')
  text('wait', r.review ? 'Review discrepancy' : 'Keep pending')
  if (issued) say('টিকিট পেয়েছি।', 'I have my ticket.')
  else if (!a.provider_id) say('লিংকটা কোথায়?', 'Where’s the link?')
  else say('টাকা কি কেটেছে?', 'Was I charged?')
  show('trace', !!o && a.submitted && a.id === 'P17')
  show('tools', !!o)
  show('send', !a.submitted && !!a.provider_id)
  const pending = ['authorized', 'processing'].includes(a.state)
  show('capture', pending)
  show('fail', pending)
  show('extra', a.state === 'captured' && a.id === 'P17' && !r.review)
  show('expire', a.state === 'captured')
  show('caseActions', pending || a.state === 'captured')
  compare(o)
  records()
}
async function refresh() {
  data = await api(root)
  render()
}
async function begin(type) {
  const lost = ['supported', 'unsupported'].includes(type)
  const run = await api('/api/runs', { merchantLookup: type !== 'unsupported' })
  const path = '/api/runs/' + run.run,
    ref = path + '/attempts/P17'
  await api(ref + '/open', { loseReply: lost })
  const fixture = ['order', 'amount', 'timeout'].includes(type)
  if (!lost) await api(ref + '/submit', { history: fixture ? 'after' : type })
  clearLog()
  root = path
  const view = await api(path)
  data = view
  fault = fixture ? type : 'none'
  for (const id of ['feedback', 'winner', 'counts']) text(id, '')
  for (const id of ['lanes', 'bars']) {
    show(id, false)
    $(id).replaceChildren()
  }
  $('filter').value = ''
  document.querySelectorAll('details').forEach((el) => (el.open = false))
  screen('order')
  render()
  window.scrollTo(0, 0)
  focus('orderTitle')
}
action('investigate', 'Opening order…', () => begin('investigate'))
action('start', 'Opening order…', () => begin($('scenario').value))
action('apply', 'Opening order…', () => begin($('cut').value))
action('refresh', 'Reading order…', async () => {
  await refresh()
  feedback('')
  focus('message')
})
for (const [button, by] of [
  ['query', 'provider'],
  ['lookup', 'merchant']
]) {
  action(button, 'Checking the provider…', async () => {
    await api(base + '/inquiry', { by, fault })
    fault = 'none'
    await refresh()
    feedback('')
    focus('message')
  })
}
action('issue', 'Checking eligibility…', async () => {
  const response = await api(root + '/release', {})
  await refresh()
  feedback(
    data.order.review
      ? 'The original decision still stands. Escalate the extra charge.'
      : (response.created ? 'Issued once. ' : 'Existing release. ') +
          response.decision.capture +
          ' paid for 7A. Decision ' +
          response.decision.decision
  )
})
action('retry', 'Checking prior attempts…', async () => {
  if (current().state !== 'failed' || data.order.review)
    return feedback(
      'Only a definitive failure with no unresolved charge permits a new attempt.',
      true
    )
  const next = await api(root + '/attempts', {}, 'retry-' + current().id)
  await api(root + '/attempts/' + next.id + '/open', {})
  await refresh()
  feedback(next.id + ' is ready. The first attempt is still visible under Inspect records.')
})
action('send', 'Submitting a simulated payment…', async () => {
  await api(base + '/submit', { history: 'after' })
  await refresh()
  feedback('')
  focus('message')
})
$('wait').onclick = () => {
  if (busy) return
  const s = current().state
  feedback(
    data.order.review
      ? 'Keep the evidence and escalate the discrepancy.'
      : data.decision
        ? 'A release already exists. Check the decision.'
        : s === 'failed'
          ? 'This attempt is closed. The passenger may authorize a new one.'
          : s === 'captured'
            ? 'The full payment matches. Check eligibility by requesting release.'
            : 'Keep this reference. An inquiry can resolve uncertainty without a new charge.'
  )
}
for (const [id, state] of [
  ['capture', 'captured'],
  ['fail', 'failed'],
  ['expire', 'expire']
]) {
  action(id, 'Updating the simulation…', async () => {
    await api(base + '/simulate', { state })
    feedback('The provider changed independently. Check payment again to update merchant evidence.')
  })
}
action('extra', 'Injecting a separate capture…', async () => {
  await api(root + '/extra-capture', {})
  await refresh()
  feedback('')
  focus('message')
})
action('race', 'Checking PostgreSQL locks…', async () => {
  const r = await api('/api/race', { ending: $('ending').value })
  text(
    'winner',
    'A ' +
      (r.committedA ? 'committed' : 'rolled back') +
      '. ' +
      (r.blocked ? 'B waited for A.' : 'No wait observed.') +
      ' B inserted ' +
      r.insertedB +
      (r.insertedB === 1 ? ' release row. ' : ' release rows. ') +
      'The saved decision belongs to ' +
      r.decision.worker +
      '.'
  )
  const lines = [
    'A writes one provisional row.',
    r.blocked ? 'B waits on the same order.' : 'The probe missed the wait.',
    r.committedA
      ? 'A commits. B finds a released order.'
      : 'A rolls back. B finds the order pending.',
    'Worker ' + r.decision.worker + ' owns the saved release for ' + r.decision.capture + '.'
  ]
  $('lanes').replaceChildren(
    ...lines.map((s) => {
      const l = document.createElement('li')
      l.textContent = s
      return l
    })
  )
  show('lanes')
  focus('winner')
})
action('load', 'Measuring 20 inquiries…', async () => {
  const options = {
    keys: +$('keys').value,
    workers: +$('workers').value,
    share: $('share').checked
  }
  const r = await api('/api/load', options)
  text(
    'counts',
    r.requests +
      ' inquiries produced ' +
      r.calls +
      ' provider calls across ' +
      r.workers +
      (r.workers === 1 ? ' worker. ' : ' workers. ') +
      r.unresolved +
      ' unresolved. Median ' +
      r.latencyMs.median +
      ' ms with a simulated 15 ms delay. ' +
      (options.keys === 20
        ? 'Each payment needs its own lookup.'
        : options.share
          ? 'Each worker shares only its own active lookup.'
          : 'Each caller made a separate request.')
  )
  const row = document.createElement('div')
  row.textContent =
    options.keys +
    ' payment' +
    (options.keys === 1 ? '' : 's') +
    ' · ' +
    r.workers +
    ' worker' +
    (r.workers === 1 ? '' : 's') +
    ' · ' +
    (options.share ? 'shared' : 'direct') +
    ' · ' +
    r.calls +
    (r.calls === 1 ? ' call' : ' calls')
  const bar = document.createElement('span')
  bar.style.width = (r.calls / 20) * 100 + '%'
  row.append(bar)
  $('bars').prepend(row)
  if ($('bars').children.length > 4) $('bars').lastElementChild.remove()
  show('bars')
  focus('counts')
})

// Playback uses an explicit schedule. Only the separate investigate button creates a run.
const intro = [
  'The merchant saves M42 and its attempt P17. The provider opens checkout G17.',
  'saved'
]
const sent = ['The browser submits the payment instruction.', 'sent']
const transit = ['The browser disconnects. The instruction is still travelling.', 'transit']
const captured = ['The provider captures ৳500. The merchant has no confirmation yet.', 'captured']
const end = [
  'The merchant can now inquire about P17. A timeout alone cannot authorize release.',
  'inquiry'
]
const paths = {
  before: [
    intro,
    [
      'The browser disconnects before submission. The provider has only a checkout session.',
      'before'
    ],
    end
  ],
  transit: [intro, sent, transit, captured, end],
  after: [intro, sent, captured, ['The browser loses the reply after capture.', 'lost'], end],
  decline: [
    intro,
    sent,
    ['The provider rejects the payment. The browser misses the reply.', 'lost'],
    end
  ],
  pending: [
    intro,
    sent,
    ['The browser disconnects while the provider is processing the request.', 'pending'],
    end
  ],
  hold: [intro, sent, ['Funds are authorized. Capture is still outstanding.', 'lost'], end]
}
function stop() {
  clearInterval(timer)
  timer = null
  text('play', 'Play')
}
function frame() {
  const [caption, pos] = schedule[step]
  text('frame', step + 1 + ' / ' + schedule.length + ' · ' + caption)
  highlight(step)
  const ended = pos === 'inquiry'
  if (ended) say('পেমেন্টটা যাচাই করি।', 'Let’s check the payment.')
  else say('টিকিটটা কোথায়?', 'Where’s my ticket?')
  if (step === schedule.length - 1) stop()
}
function setPath(key) {
  stop()
  schedule = paths[key]
  buildTrace(key, schedule, (index) => {
    if (busy) return
    stop()
    step = index
    frame()
  })
  step = 0
  frame()
}
function openPlayer(key, review) {
  screen('player')
  show('timing', !review)
  show('apply', !review)
  show('return', review)
  text('playTitle', review ? 'Original submission · ' + key : 'When did the browser disconnect?')
  setPath(key)
  focus('playTitle')
}
$('watch').onclick = () => {
  if (!busy) openPlayer($('cut').value, false)
}
$('cut').onchange = () => setPath($('cut').value)
$('prev').onclick = () => {
  stop()
  step = Math.max(0, step - 1)
  frame()
}
$('next').onclick = () => {
  stop()
  step = Math.min(schedule.length - 1, step + 1)
  frame()
}
function playback() {
  if (busy) return
  if (timer) return stop()
  if (step === schedule.length - 1) step = 0
  frame()
  text('play', 'Pause')
  timer = setInterval(
    () => {
      step++
      frame()
    },
    motion.matches ? 4500 : 3400
  )
}
$('play').onclick = playback
$('again').onclick = () => {
  stop()
  step = 0
  playback()
}
action('trace', 'Reading original schedule…', async () => {
  const result = await api(base + '/reveal')
  openPlayer(result.history, true)
})
$('return').onclick = () => {
  screen('order')
  render()
  focus('orderTitle')
}
