import { pauseModel } from './capacity.js'
const $ = (id) => document.getElementById(id)
const all = (s) => [...document.querySelectorAll(s)]
const storage = {
  get(key) {
    try {
      return localStorage.getItem('dispatch.v1.' + key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('dispatch.v1.' + key, value)
    } catch {}
  }
}
function theme(mode) {
  document.documentElement.dataset.mode = mode
  $('theme').ariaLabel = 'Use ' + (mode === 'dark' ? 'light' : 'dark') + ' theme'
  $('theme').innerHTML =
    mode === 'dark'
      ? '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z"/></svg>'
}
theme(
  storage.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
)
$('theme').onclick = () => {
  theme(document.documentElement.dataset.mode === 'dark' ? 'light' : 'dark')
  storage.set('theme', document.documentElement.dataset.mode)
}
function sign() {
  const name = storage.get('name') || 'Dispatcher'
  $('operator').textContent = name
  $('name').textContent = name
  $('signed').textContent = storage.get('name') ? 'Dispatcher: ' + name : 'Dispatch copy'
  $('profile').ariaLabel = 'Personalize your desk, ' + name
}
sign()
$('profile').onclick = () => {
  $('alias').value = storage.get('name') || ''
  $('badge').returnValue = ''
  $('badge').showModal()
  $('alias').focus()
}
$('badge').onclose = () => {
  if ($('badge').returnValue === 'save') {
    storage.set('name', $('alias').value.trim().slice(0, 22))
    sign()
  }
}

// Each cut is a deterministic illustration. The player never touches the API.
const cuts = [
  [
    'Payment captured',
    'পাঁচশ টাকা জমা হয়েছে।',
    'The ৳500 payment went through.',
    'Mina closes checkout. The provider saves her payment and a notice for the merchant.',
    false
  ],
  [
    'Notice sent',
    'খবরটা পাঠিয়ে দিলাম।',
    'I sent the notice.',
    'The publisher sends E901. It keeps the notice pending until it records a reply.',
    false
  ],
  [
    'Notice received',
    'খবরটা পেয়েছি।',
    'I received the notice.',
    'The merchant saves E901 and sends a reply. The payment still needs verification.',
    true
  ],
  [
    'Reply missing',
    'আবার পাঠাবো?',
    'Should I send it again?',
    'The provider has no saved reply. How can you tell whether the merchant received E901?',
    false
  ]
]
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let playing = false,
  frame,
  position = 0,
  previous = -1
function draw(t) {
  position = Math.max(0, Math.min(180, t))
  const n = Math.min(3, Math.floor(position / 45))
  const [label, bn, en, caption, right] = cuts[n]
  if (n !== previous) {
    $('bubble').classList.toggle('rightTalk', right)
    $('bubble').firstElementChild.textContent = bn
    $('bubble').lastElementChild.textContent = en
    $('shot').textContent = '0' + (n + 1) + ' / 04 · ' + label
    $('line').textContent = caption
    previous = n
  }
  const p = reduced.matches
    ? n >= 2
      ? 1
      : n === 1
        ? 0.5
        : 0
    : Math.max(0, Math.min(1, (position - 45) / 45))
  const x = 395 + 408 * p,
    y = 262 - 51 * Math.sin(Math.PI * p)
  const back = Math.max(0, Math.min(1, (position - 105) / 30))
  $('letter').setAttribute(
    'transform',
    'translate(' +
      (back > 0 && !reduced.matches ? 803 - 202 * back : x) +
      ' ' +
      y +
      ') rotate(' +
      Math.round(9 * Math.sin(Math.PI * p * 2)) +
      ')'
  )
  $('letter').style.opacity = position >= 135 ? 0 : 1
  $('stamp').setAttribute(
    'transform',
    'translate(721 ' +
      (325 - (reduced.matches ? 0 : Math.max(0, 1 - Math.abs(position - 95) / 9) * 28)) +
      ')'
  )
  $('ferry').setAttribute(
    'transform',
    'translate(' + (reduced.matches ? 489 : 403 + position) + ' 238) scale(.66)'
  )
  $('time').value = position
  $('clock').textContent = '0:' + String(Math.floor(position / 10)).padStart(2, '0') + ' / 0:18'
  $('time').setAttribute('aria-valuetext', label + ', ' + Math.floor(position / 10) + ' seconds')
}
function play(on) {
  cancelAnimationFrame(frame)
  playing = on
  $('play').textContent = on ? 'Ⅱ' : '▶'
  $('play').ariaLabel = on ? 'Pause story' : 'Play story'
  if (!on) return
  if (position >= 180) draw(0)
  let start = performance.now() - position * 100
  function tick(now) {
    draw((now - start) / 100)
    if (position < 180) frame = requestAnimationFrame(tick)
    else play(false)
  }
  frame = requestAnimationFrame(tick)
}
$('play').onclick = () => play(!playing)
$('replay').onclick = () => {
  draw(0)
  play(!reduced.matches)
}
$('time').oninput = (e) => {
  play(false)
  draw(+e.target.value)
}
$('prev').onclick = () => {
  play(false)
  draw((previous - 1) * 45)
}
$('next').onclick = () => {
  play(false)
  draw((previous + 1) * 45)
}
reduced.onchange = () => {
  play(false)
  draw(position)
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    play(false)
    pauseModel()
  }
})
draw(0)
function show(page) {
  play(false)
  pauseModel()
  for (const b of all('[data-page]')) {
    const active = b.dataset.page === page
    $(b.dataset.page).hidden = !active
    if (active) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  storage.set('page', page)
  window.scrollTo(0, 0)
}
for (const b of all('[data-page]')) b.onclick = () => show(b.dataset.page)
$('open').onclick = () => {
  show('desk')
  $('caseSetup').hidden ? $('provider').focus() : $('fault').focus()
}

let run = storage.get('run'),
  busy = false,
  merchant = false,
  trace = false,
  selected = storage.get('selected') || 'E901'
function setup(on) {
  if (on) {
    $('extra').selectedIndex = 0
    tip()
  }
  $('caseSetup').hidden = !on
  $('active').hidden = on
  $('cancel').hidden = !run
  $('new').hidden = on
  $('number').textContent = on ? 'New slip' : run.slice(0, 8)
  $('error').textContent = ''
}
$('new').onclick = () => {
  if (!busy) {
    setup(true)
    $('fault').focus()
  }
}
$('cancel').onclick = () => {
  setup(false)
  $('new').focus()
}
async function api(path, body) {
  const res = await fetch('./api/runs' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(45000)
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.error || 'Could not read these records.')
  return result
}
const request = (op, write = false) => api('/' + run + '/' + op, write ? {} : null)
async function task(work) {
  if (busy) return
  busy = true
  $('desk').setAttribute('aria-busy', 'true')
  const controls = all('#desk button')
  controls.forEach((b) => b.setAttribute('aria-disabled', 'true'))
  $('error').textContent = ''
  const timer = setTimeout(() => {
    $('error').textContent = 'Waiting for the service. Keep this case open.'
  }, 650)
  try {
    await work()
    $('error').textContent = ''
  } catch (e) {
    $('error').textContent =
      e.message + ' Refresh the records before retrying, or start a new case.'
    $('error').scrollIntoView({ block: 'nearest' })
  } finally {
    clearTimeout(timer)
    busy = false
    $('desk').removeAttribute('aria-busy')
    controls.forEach((b) => b.removeAttribute('aria-disabled'))
  }
}
function element(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}
function stat(root, label, value) {
  const row = element('div', '')
  row.className = 'stat'
  row.append(element('span', label), element('b', value))
  root.append(row)
}
function raw(root, records) {
  const d = element('details', '')
  const pre = element('pre', JSON.stringify(records, null, 2))
  pre.tabIndex = 0
  d.append(element('summary', 'Inspect rows'), pre)
  root.append(d)
}
const ids = (rows) => rows.map((c) => c.id).join(', ') || 'None'
function provider(p) {
  const root = $('pData')
  root.replaceChildren()
  stat(
    root,
    'Provider charges',
    ids(p.journals.map((j) => ({ id: j.capture }))) + ' · ৳' + p.gross / 100
  )
  for (const e of p.outbox)
    stat(
      root,
      e.event_id + ' · ' + e.capture,
      e.delivered_at ? 'Acknowledged' : e.parked ? 'Parked' : 'Pending'
    )
  stat(
    root,
    'Dispatch attempts',
    p.outbox.reduce((n, e) => n + e.tries, 0)
  )
  root.append(
    element(
      'p',
      p.outbox.some((e) => !e.delivered_at)
        ? 'No saved reply for pending work. Check the merchant before deciding what happened.'
        : 'The merchant accepted delivery. Check whether it finished verification.'
    )
  )
  raw(root, p)
}
function recipient(m) {
  const root = $('mData')
  root.replaceChildren()
  stat(root, 'Arrivals', m.arrivals.length)
  stat(root, 'Inbox items', m.inbox.length)
  stat(root, 'Processing receipts', m.inbox.filter((e) => e.processed_at).length)
  stat(root, 'Verified charges', ids(m.captures))
  stat(root, 'Release decisions', m.releases.length)
  for (const e of m.inbox) stat(root, e.event_id, e.outcome || (e.parked ? 'Parked' : 'Waiting'))
  root.append(
    element(
      'p',
      m.order.review
        ? 'Review required. Preserve every charge and check the conflicting evidence.'
        : m.inbox.some((e) => !e.processed_at)
          ? 'The merchant has unfinished work. Verify the next payment or restart workers.'
          : m.captures.length
            ? 'The merchant verified ৳' +
              m.captures.reduce((n, c) => n + c.amount, 0) / 100 +
              '. Compare arrivals with distinct charges.'
            : 'No notice is saved. Retry delivery or scan open attempts using a supported reference.'
    )
  )
  raw(root, m)
}
function follow(p, m) {
  const list = $('events')
  list.replaceChildren()
  const paint = () => {
    storage.set('selected', selected)
    for (const button of list.children)
      button.setAttribute('aria-pressed', String(button.textContent === selected))
    const charge = p.outbox.find((e) => e.event_id === selected)?.capture
    const received = m?.arrivals.filter((e) => e.event_id === selected)
    const item = m?.inbox.find((e) => e.event_id === selected)
    const matched = m?.captures.some((c) => c.id === charge)
    const label = charge || 'Status notice'
    const line = m
      ? received.length +
        ' arrival' +
        (received.length === 1 ? '' : 's') +
        ' · ' +
        (item?.outcome || (item ? 'Waiting' : 'No intake')) +
        ' · ' +
        label +
        (charge ? (matched ? ' verified' : ' unverified') : '')
      : 'Inspect the merchant to follow ' + selected + ' beyond the provider.'
    $('match').textContent = line
  }
  const events = [
    ...new Set([...p.outbox.map((e) => e.event_id), ...(m?.inbox || []).map((e) => e.event_id)])
  ]
  if (!events.includes(selected)) selected = events[0] || 'E901'
  for (const id of events) {
    const b = element('button', id)
    b.onclick = () => {
      selected = id
      paint()
    }
    list.append(b)
  }
  paint()
}
async function refresh() {
  const key = run
  const p = await request('provider')
  if (key !== run) return
  provider(p.provider)
  $('merchant').classList.toggle('inspected', merchant)
  $('merchant').lastElementChild.textContent = merchant ? 'Refresh' : 'Inspect'
  const m = merchant ? (await request('merchant')).merchant : null
  follow(p.provider, m)
  if (merchant) recipient(m)
  else
    $('mData').replaceChildren(
      element('p', 'Did the notice arrive? Inspect the merchant inbox to see what survived.')
    )
  $('trace').hidden = !trace
  $('reveal').textContent = trace ? 'Hide trace' : 'Reveal trace'
  if (trace) {
    const a = await request('audit')
    const root = $('trace')
    root.replaceChildren(element('h2', 'Lab audit · both services'))
    a.trace.forEach((e) => root.append(element('p', e.event_id + ' · ' + e.step)))
    if (!a.trace.length) root.append(element('p', 'No publisher activity yet.'))
    root.append(
      element(
        'p',
        'The provider recorded ' +
          a.provider.journals.length +
          ' charge(s). The merchant saved ' +
          a.merchant.arrivals.length +
          ' arrival(s) and verified ' +
          a.merchant.captures.length +
          ' charge(s).'
      )
    )
    raw(root, a)
  }
}
function message(op, r) {
  const fixed = {
    hold: 'E901 is waiting. Send the next notice or investigate the open attempt.',
    mystery: 'E901 has no saved reply. Did the notice reach the merchant?',
    interrupt: 'Publisher stopped after HTTP success. Inspect the inbox before restarting.',
    'interrupt-merchant':
      'Merchant stopped before commit. Check which records survived, then restart workers.',
    announce:
      'E902 is queued for the same charge, C801. Restart workers to compare the two events.',
    second: 'The provider collected a second ৳500. Restart workers to verify C802.',
    release: r?.created
      ? 'The merchant authorized one release.'
      : 'The merchant kept its earlier release.',
    expire: 'Cached reply removed. The provider journal still supports inquiry.',
    scan: r?.length
      ? 'Scan result: ' + r.map((e) => e.outcome).join(', ') + '.'
      : 'No open attempts to scan.',
    locked:
      r?.locked +
      ' rows locked. Another worker claimed ' +
      (r?.claim || 'none') +
      '. Pending: ' +
      r?.pending +
      '.',
    takeover: 'Replacement: ' + r?.next?.status + '. Original owner: ' + r?.old?.status + '.',
    recover: 'Recovery pass finished. Compare arrivals, processing receipts and verified charges.'
  }
  if (fixed[op]) return fixed[op]
  if (r.status === 'idle')
    return 'No work is due. A claim may still be active. Restart workers to wait for eligible work.'
  if (r.status === 'delivered')
    return r.event + ' was accepted. Check what the merchant still needs to verify.'
  if (r.status === 'retry')
    return 'No confirmed result. A retry is scheduled. Inspect the records or restart workers.'
  if (r.status === 'parked')
    return 'Work parked. Inspect rows and redrive after resolving the problem.'
  if (r.status === 'complete') return 'Verification finished: ' + r.outcome + '.'
  return 'Service result: ' + (r.result || r.status || r.code) + '.'
}
$('create').onclick = () =>
  task(async () => {
    const mode = $('lookup').value
    const fault = $('fault').value
    const fresh = await api('', { missing: mode !== 'normal', merchantLookup: mode !== 'none' })
    run = fresh.run
    storage.set('run', run)
    merchant = false
    trace = false
    selected = 'E901'
    $('events').replaceChildren()
    $('match').textContent = ''
    $('more').open = false
    $('trace').hidden = true
    $('trace').replaceChildren()
    $('pData').replaceChildren()
    $('mData').replaceChildren()
    setup(false)
    $('status').textContent = 'Preparing payment…'
    await request('capture', true)
    const result = fault === 'hold' ? {} : await request(fault, true)
    await refresh()
    $('status').textContent = message(fault, result)
    if ($('desk').hidden) return
    $('status').focus({ preventScroll: true })
    if ($('desk').clientWidth <= 662) $('status').scrollIntoView({ block: 'start' })
  })
function inspect(which) {
  task(async () => {
    if (which === 'merchant') merchant = true
    if (which === 'trace') trace = !trace
    await refresh()
    $('status').textContent =
      which === 'merchant'
        ? 'Merchant records opened. Compare arrival count with verified charges.'
        : 'Records refreshed for this case.'
    if (which === 'trace' && trace) {
      $('trace').tabIndex = -1
      $('trace').focus()
      $('trace').scrollIntoView({ block: 'nearest' })
    } else if (which === 'merchant') $('mData').scrollIntoView({ block: 'nearest' })
  })
}
for (const id of ['merchant', 'provider', 'refresh']) $(id).onclick = () => inspect(id)
$('reveal').onclick = () => inspect('trace')
function perform(op) {
  task(async () => {
    const result = await request(op, true)
    merchant = true
    const focusEvent = {
      announce: 'E902',
      second: 'E903',
      late: 'E909',
      failure: 'E910',
      conflict: 'E901'
    }[op]
    if (focusEvent) selected = focusEvent
    await refresh()
    $('status').textContent = message(op, result)
    if ($('desk').hidden) return
    if (
      !reduced.matches &&
      (result.status === 'delivered' ||
        result.publisher?.some((step) => step.status === 'delivered'))
    ) {
      const id = result.event || result.publisher.find((step) => step.status === 'delivered').event
      const from = $('provider').getBoundingClientRect()
      const to = $('merchant').getBoundingClientRect()
      const slip = element('div', id)
      slip.className = 'flying'
      slip.setAttribute('aria-hidden', 'true')
      $('desks').append(slip)
      const distance = to.x - from.x + (to.width - from.width) / 2
      const height = to.y - from.y
      const start = 'translate(' + from.width / 2 + 'px, 12px)'
      const end = 'translate(' + (from.width / 2 + distance) + 'px, ' + (height + 12) + 'px)'
      const motion = slip.animate(
        [
          { transform: start, opacity: 0 },
          { transform: start, opacity: 1, offset: 0.14 },
          { transform: end, opacity: 1, offset: 0.85 },
          { transform: end, opacity: 0 }
        ],
        { duration: 1000, easing: 'ease-in-out' }
      )
      motion.onfinish = () => slip.remove()
    }
    if (!reduced.matches)
      $('strip').animate(
        [
          { transform: 'translateX(-8px)', opacity: 0.65 },
          { transform: 'translateX(0)', opacity: 1 }
        ],
        { duration: 350 }
      )
    if ($('desk').clientWidth <= 662) {
      $('match').textContent += ' · ' + $('status').textContent
      $('strip').scrollIntoView({ block: 'center' })
    } else $('strip').scrollIntoView({ block: 'nearest' })
  })
}
for (const b of all('[data-op]')) b.onclick = () => perform(b.dataset.op)
$('execute').onclick = () => perform($('extra').value)
function tip() {
  $('tip').textContent = [
    'Verify C801 first. Compare two event IDs for one payment.',
    'Keep the original case. This deliberately adds P18 and C802 to order M42.',
    'Requires one verified charge and no unresolved conflict.',
    'Deliver E901 first. Only the amount changes.',
    'Verify C801 first, then check whether an older notice changes the state.',
    'Verify C801 first, then inspect the review flag after processing.',
    'Run before verification to test whether a cached reply is required.',
    'Requires an unfinished inbox item. Retry later or restart workers.',
    'Requires a saved notice awaiting verification.',
    'Start with a notice paused before sending.',
    'Start with one unsent notice. Compare the replacement with the original owner.',
    'Requires parked provider work.',
    'Requires parked merchant work.'
  ][$('extra').selectedIndex]
}
$('extra').onchange = tip
tip()
setup(!run)
const page = storage.get('page')
show(['desk', 'load'].includes(page) ? page : 'story')
if (run)
  task(async () => {
    await refresh()
    $('status').textContent =
      'Saved case restored. Inspect the merchant or restart unfinished work.'
  })
if (!$('story').hidden && !reduced.matches) play(true)
