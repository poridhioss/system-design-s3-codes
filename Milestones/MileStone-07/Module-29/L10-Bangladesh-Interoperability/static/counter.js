const $ = (id) => document.getElementById(id)
const money = (p) =>
  '৳' + (p / 100).toLocaleString('en-US', { minimumFractionDigits: p % 100 ? 2 : 0 })
const meals = {
  9000: 'Paratha & tea',
  12000: 'Paratha, egg & tea',
  16000: 'Double paratha, egg & tea'
}
const roles = {
  payer: 'Payer',
  merchant: 'Merchant',
  issuer: 'Issuer',
  switch: 'NPSB switch',
  acquirer: 'Acquirer',
  settlement: 'Settlement desk',
  audit: 'Full audit'
}
const scheme = matchMedia('(prefers-color-scheme: dark)')
function theme() {
  document.documentElement.toggleAttribute(
    'data-dark',
    $('theme').value === 'Dark' || ($('theme').value === 'System' && scheme.matches)
  )
}
$('theme').onchange = theme
scheme.onchange = theme
theme()
let run,
  options,
  scenario,
  role,
  records,
  phase,
  unlocked,
  busy = false,
  retry,
  playback
let customer = 'Mina',
  meal = 12000,
  qr = 'static',
  destination = 'external'
const isCycle = () => ['clean', 'altered'].includes(scenario)
const isTransfer = () => options.kind === 'transfer'
const blind = () => scenario === 'blind' && !unlocked
const time = (date) =>
  new Date(date).toLocaleTimeString('en-GB', { hour12: false, fractionalSecondDigits: 3 })
const line = (name, value) =>
  '<div class="line"><span>' + name + '</span><b>' + value + '</b></div>'
const icon =
  '<svg viewBox="0 0 64 64" aria-hidden="true" stroke="currentColor" stroke-width="4" fill="none"><path d="M6 21V7H20M44 7H58V21M58 43V57H44M20 57H6V43M16 17h11v11H16zM37 17h11v11H37zM16 37h11v11H16zM37 37h6v6h6v6H37zM4 32H60"/></svg>'
function say(bn, en) {
  $('bn').textContent = bn
  $('en').textContent = '“' + en + '”'
}
function stop() {
  clearInterval(playback)
  playback = null
}
async function api(path, body, desk) {
  const headers = { 'content-type': 'application/json' }
  if (run) headers.authorization = 'Bearer ' + run.secret
  if (desk) headers['x-lab-role'] = desk
  const res = await fetch(path, {
    headers,
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000)
  })
  const result = await res.json()
  if (!res.ok) throw Object.assign(new Error(result.error), { status: res.status })
  return result
}
function key() {
  return Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('-')
}
const act = (desk, action, extra = {}, id = key()) =>
  api('/runs/' + run.run + '/actions', { key: id, action, ...extra }, desk)
async function execute(work) {
  if (busy) return
  stop()
  busy = true
  const oldError = !$('error').hidden
  $('error').hidden = true
  $('message').textContent = ''
  $('feedback').textContent = 'Checking the service…'
  $('panel').setAttribute('aria-busy', 'true')
  $('operate').setAttribute('aria-busy', 'true')
  for (const el of document.querySelectorAll('main select,main button,header button'))
    el.setAttribute('aria-disabled', 'true')
  try {
    await work()
    retry = null
    $('operate').disabled = false
    if (
      document.activeElement === $('retry') ||
      (document.activeElement === document.body && oldError)
    )
      $('operate').focus()
  } catch (e) {
    retry = work
    $('error').hidden = false
    $('screen').replaceChildren()
    $('balance').textContent = ''
    $('panel').replaceChildren()
    $('actions').replaceChildren()
    $('history').replaceChildren()
    $('operate').disabled = true
    $('error').querySelector('span').textContent =
      e.status && e.status < 500
        ? e.message
        : 'The service did not confirm this step. Retry with the same request ID.'
    $('feedback').textContent = 'Request unconfirmed. Check the service before continuing.'
    $('retry').focus()
  } finally {
    busy = false
    $('panel').removeAttribute('aria-busy')
    $('operate').removeAttribute('aria-busy')
    for (const el of document.querySelectorAll('[aria-disabled]'))
      el.removeAttribute('aria-disabled')
  }
}
function defaults(s) {
  if (['clean', 'altered'].includes(s)) return {}
  if (['transfer', 'mistake', 'unavailable'].includes(s))
    return {
      kind: 'transfer',
      fault: s === 'mistake' ? 'mistake' : 'normal',
      destination: s === 'unavailable' ? 'unavailable' : 'external'
    }
  const special = ['lost', 'second', 'failure', 'blind', 'bound', 'alert', 'mismatch'].includes(s)
  return {
    amount: meal,
    qr: s === 'bound' ? 'bound' : qr,
    destination: special ? 'external' : destination,
    fault: s === 'bound' ? 'normal' : s
  }
}
function start(s, opts = defaults(s)) {
  const old = run
  const id = key()
  let created
  return execute(async () => {
    if (!created)
      created = old
        ? await act('control', 'reset', { options: opts }, id)
        : await api('/runs', opts)
    run = created
    scenario = s
    options = opts
    phase = isCycle() ? 'cycle' : 'ready'
    unlocked = false
    $('case').value = s
    $('edit').textContent = isCycle() ? 'New payment' : isTransfer() ? 'Edit payer' : 'Edit order'
    $('route').textContent = isCycle()
      ? 'Independent clearing example'
      : isTransfer()
        ? 'NPSB · Bank transfer'
        : (opts.destination === 'same'
            ? 'On-us'
            : opts.destination === 'external'
              ? 'Off-us · NPSB'
              : 'Unavailable') +
          ' · ' +
          { static: 'Reusable QR', dynamic: 'Amount-only QR', bound: 'Bill-linked QR' }[opts.qr]
    $('configure').hidden = isCycle()
    $('question').textContent = isCycle()
      ? 'Does the net amount prove every payment?'
      : isTransfer()
        ? 'Who received the transfer?'
        : s === 'bound'
          ? 'Which bill does the credit cover?'
          : s === 'blind'
            ? 'What can the issuer prove?'
            : 'Did the restaurant get paid?'
    $('operate').disabled = false
    await load(isCycle() ? 'settlement' : 'payer')
    if (old && $('case').getBoundingClientRect().bottom < 0) $('operate').focus()
  })
}
function focusDesk() {
  $('trail').focus({ preventScroll: true })
  const box = $('trail').getBoundingClientRect()
  if (box.top < 0 || box.top > innerHeight * 0.5)
    $('trail').scrollIntoView({ block: 'start', behavior: 'instant' })
}
async function load(next, note = '', move = false) {
  const data = await api('/runs/' + run.run + '/' + (next === 'audit' ? 'audit' : 'views/' + next))
  records = data
  role = next
  $('role').value = role
  for (const opt of $('role').options) {
    opt.disabled = isCycle()
      ? opt.value !== 'settlement'
      : opt.value === 'settlement' ||
        (isTransfer() && opt.value === 'merchant') ||
        (opt.value === 'audit' && !unlocked) ||
        (blind() && !['payer', 'issuer'].includes(opt.value))
  }
  $('role').disabled = isCycle()
  render()
  $('message').textContent = note
  if (move) focusDesk()
}
function button(label, fn, primary = false, parent = $('actions')) {
  const el = document.createElement('button')
  el.textContent = label
  if (primary) el.className = 'primary'
  el.onclick = () => {
    if (!busy) fn()
  }
  parent.append(el)
  return el
}
function switchTo(target) {
  execute(() => load(target, '', true))
}
function mutation(desk, action, body = {}, target = role, explain = () => '', after = () => {}) {
  const id = key()
  execute(async () => {
    const result = await act(desk, action, body, id)
    after(result)
    await load(target, explain(result), true)
  })
}

function phone() {
  const events = records.trace
  const debit = events.find((x) => x.fact === 'debit')
  const outcome = events.filter((x) => x.fact === 'outcome').at(-1)?.details.outcome
  const amount = isTransfer() ? 50000 : options.amount
  let heading = 'Goli’r Nashta',
    big = money(amount || 0),
    detail = meals[amount],
    hint,
    cta
  let operate = () => switchTo('issuer')
  $('balance').textContent = records.balance != null ? money(records.balance) : ''
  $('owner').textContent = role === 'payer' ? customer + '’s wallet' : roles[role]
  say('নাশতা রেডি!', 'Breakfast is ready!')
  if (isCycle()) {
    const stage = events.at(-1)?.fact
    say('হিসাব মিলেছে?', 'Do the figures match?')
    heading = 'Three payments'
    big = stage ? money(events.at(-1).details.net) : 'A ⇄ B'
    detail = stage ? 'Net due from A to B' : 'Two institutions'
    hint = stage
      ? 'Check individual amounts against the expected entries.'
      : 'Calculate what remains after opposite flows cancel.'
    cta = stage ? 'Inspect the entries' : 'Calculate net'
    operate = stage
      ? focusDesk
      : () => mutation('settlement', 'calculate', { altered: scenario === 'altered' })
  } else if (role !== 'payer') {
    const last = events.at(-1)
    heading = role === 'audit' ? 'Recorded events' : roles[role] + ' records'
    big = String(events.length)
    detail = last ? last.fact : 'No events yet'
    hint =
      role === 'audit'
        ? 'Replay reads saved events. It cannot move money.'
        : 'Only this participant’s observations appear here.'
    if (role === 'merchant') {
      const credit = records.credits.at(-1)
      heading = credit ? 'Latest credit · ' + credit.reference : 'Merchant history'
      big = credit ? money(credit.amount) : 'No credit'
      detail = credit
        ? credit.bound_bill
          ? 'Bill ' + credit.bound_bill
          : 'Bill unknown'
        : 'No posting visible'
      hint = events.some((e) => e.fact === 'notification')
        ? 'Notification received. Check the credit reference.'
        : 'No alert yet. Inspect the account history.'
    } else if (role === 'issuer' && records.payments.length) {
      heading = 'Payment P1'
      big = events.filter((e) => e.fact === 'TSI').length + ' TSI'
      detail = 'Status inquiries'
      hint =
        last.fact === 'outcome' && last.details.outcome === 'indeterminate'
          ? 'No final reply. What does the issuer know?'
          : 'Check the issuer’s final observation.'
    }
    cta = 'View records'
    operate = focusDesk
    say('কী দেখা যাচ্ছে?', 'What can you see?')
  } else if (phase === 'ready' || phase === 'scan') {
    if (isTransfer()) {
      heading = 'NPSB transfer'
      detail = 'To ' + events[0].details.recipient + ' · Fee ' + money(425)
      say('নম্বরটা ঠিক তো?', 'Is the number right?')
    } else if (phase === 'scan') {
      heading = options.fault === 'mismatch' ? 'Other merchant · M99' : 'Goli’r Nashta · M10'
      detail =
        options.qr === 'bound'
          ? 'Verified request · B2'
          : options.qr === 'static'
            ? 'Amount from bill B2'
            : 'Amount from QR'
    }
    const blocked = options.fault === 'mismatch' || options.destination === 'unavailable'
    hint = isTransfer()
      ? 'Check the recipient and fee before confirming.'
      : phase === 'ready'
        ? 'Scan the demo code to check the payee.'
        : 'Compare the payee with the stand marked M10.'
    cta =
      phase === 'ready' && !isTransfer()
        ? 'Scan Bangla QR'
        : blocked
          ? 'Check eligibility'
          : isTransfer()
            ? 'Send ' + big
            : 'Pay ' + big
    operate = () => {
      if (phase === 'ready' && !isTransfer()) {
        phase = 'scan'
        render()
        $('typed')?.focus({ preventScroll: true })
        return
      }
      if (
        $('typed') &&
        (!$('typed').validity.valid || Math.round(Number($('typed').value) * 100) !== amount)
      ) {
        $('feedback').textContent = 'Check bill B2. Enter the matching amount in taka.'
        $('typed').focus()
        return
      }
      const id = key()
      execute(async () => {
        const result = await act('payer', 'pay', {}, id)
        phase = result.status === 'blocked' ? 'blocked' : 'paid'
        await load('payer')
      })
    }
  } else if (phase === 'blocked') {
    heading = 'Stopped before debit'
    detail = options.fault === 'mismatch' ? 'M99 differs from M10' : 'Destination unavailable'
    hint = 'The balance is unchanged. Try a supported destination.'
    cta = 'New payment'
    operate = () => {
      destination = 'external'
      start('normal')
    }
  } else {
    say('টাকা কি জমা হয়েছে?', 'Has the payment arrived?')
    heading =
      outcome === 'failed'
        ? 'Reversal posted'
        : outcome === 'indeterminate'
          ? 'Debit recorded'
          : 'Payment confirmed'
    big = money(debit?.details.amount || amount)
    detail =
      outcome === 'failed'
        ? 'Returned to wallet'
        : isTransfer()
          ? 'To ' + events[0].details.recipient
          : 'Goli’r Nashta · M10'
    hint =
      outcome === 'indeterminate'
        ? 'The final outcome is unknown. Examine the issuer’s replies.'
        : outcome === 'failed'
          ? 'Check what triggered the reversal.'
          : isTransfer()
            ? 'Check the destination against Sami’s account.'
            : scenario === 'alert'
              ? 'The merchant heard no alert. Check the account history.'
              : 'Find the evidence behind this result.'
    const target =
      scenario === 'alert' || scenario === 'bound' ? 'merchant' : isTransfer() ? 'payer' : 'issuer'
    cta =
      target === 'merchant'
        ? 'Check merchant history'
        : target === 'payer'
          ? 'Inspect transfer'
          : 'Inspect issuer'
    operate = target === 'payer' ? focusDesk : () => switchTo(target)
  }
  $('screen').innerHTML =
    (phase === 'ready' && !isTransfer() && role === 'payer' ? icon : '') +
    '<span>' +
    heading +
    '</span><strong>' +
    big +
    '</strong><small>' +
    detail +
    '</small>'
  if (
    phase === 'scan' &&
    role === 'payer' &&
    options.qr === 'static' &&
    options.fault !== 'mismatch' &&
    options.destination !== 'unavailable'
  ) {
    const field = document.createElement('label')
    field.textContent = 'Amount (৳) '
    const input = document.createElement('input')
    input.id = 'typed'
    input.type = 'number'
    input.inputMode = 'decimal'
    input.min = '1'
    input.step = '0.01'
    input.value = amount / 100
    field.append(input)
    $('screen').append(field)
  }
  $('feedback').textContent = hint
  $('operate').textContent = cta
  $('screen').classList.toggle('scanned', phase === 'scan' && role === 'payer')
  $('operate').onclick = () => {
    if (!busy) operate()
  }
}

function select(id, title, values) {
  const label = document.createElement('label')
  label.textContent = title
  const el = document.createElement('select')
  el.id = id
  for (const [v, t] of Object.entries(values)) el.add(new Option(t, v))
  label.append(el)
  $('actions').append(label)
}
function payer() {
  const preview = records.trace[0].details
  const transfer = isTransfer()
  const expected = transfer ? 'account-27' : 'M10'
  const paid = phase === 'paid'
  const problem = preview.recipient !== expected
  $('panel').innerHTML =
    '<h3>' +
    (paid ? 'Wallet history' : transfer ? 'Transfer to Sami' : 'Bill B2') +
    '</h3>' +
    (transfer
      ? line('Expected account', expected) +
        line('Selected account', preview.recipient) +
        line('Sender fee', money(preview.fee))
      : line(meals[options.amount], money(preview.amount)) +
        line('Merchant on stand', 'M10') +
        (phase !== 'ready' ? line('Scanned merchant', preview.recipient) : '')) +
    line(transfer ? 'Total debit' : 'Bill amount', money(preview.amount + preview.fee)) +
    '<p class="note">' +
    (phase === 'blocked'
      ? 'No debit was posted.'
      : paid
        ? 'Your wallet records only your side of this payment.'
        : problem && (phase !== 'ready' || transfer)
          ? 'The identifiers differ. Check the destination.'
          : transfer
            ? 'A case cannot guarantee a return.'
            : 'The cashier has two bills for this amount. Which evidence could distinguish them?') +
    '</p>'
  if (!paid) return
  if (!records.trace.some((x) => x.fact === 'case opened') && !blind()) {
    const result = records.trace.find((x) => x.fact === 'outcome')?.details.outcome
    const reason =
      scenario === 'mistake'
        ? 'mistake'
        : result === 'indeterminate'
          ? 'silent'
          : !transfer && result === 'success'
            ? 'substitution'
            : null
    if (reason)
      button(
        reason === 'mistake'
          ? 'Report wrong account'
          : reason === 'silent'
            ? 'Open a dispute'
            : 'Report suspected QR swap',
        () =>
          mutation(
            'payer',
            'report',
            { reason },
            'payer',
            (r) => r.ticket + ' · ' + r.action + '. Opening a case returns no money.'
          )
      )
  }
  button('Inspect issuer', () => switchTo('issuer'), true)
}
function issuer() {
  const p = records.payments[0]
  const asks = records.trace.filter((t) => t.fact === 'TSI')
  const reversed = records.trace.some((t) => t.fact === 'reversal posted')
  $('panel').innerHTML =
    '<h3>Issuer evidence</h3>' +
    line('Payment', p?.payment || 'No debit') +
    line('Status inquiries', asks.length) +
    '<p class="note">' +
    (!p
      ? 'The issuer has no payment record yet.'
      : reversed
        ? 'The issuer posted a linked return after confirmed failure.'
        : asks.length
          ? 'Check the response to each inquiry below. An inquiry never repeats the debit.'
          : 'Check the original response. A silent merchant phone alone cannot trigger a status inquiry.') +
    '</p>'
  if (!p) return
  const response = records.trace.filter((e) => e.fact === 'response').at(-1)
  if (response)
    $('panel').innerHTML += line(
      'Last response',
      response.details.missing
        ? 'No reply'
        : response.details.credited
          ? 'Credit confirmed'
          : 'Non-credit confirmed'
    )
  if (unlocked) {
    button('Open full audit', () => switchTo('audit'), true)
  } else {
    select('choice', 'Outcome', {
      '': 'Choose outcome',
      success: 'Succeeded',
      failed: 'Failed',
      unknown: 'Still unknown'
    })
    select('proof', 'Evidence', {
      '': 'Choose evidence',
      debit: 'Debit alone',
      confirmation: 'Success response',
      reversal: 'Posted reversal',
      silence: 'Two unanswered inquiries',
      alert: 'Missing alert'
    })
    button(
      'Check decision',
      () => {
        const choice = $('choice').value,
          evidence = $('proof').value
        if (!choice || !evidence) {
          $('message').textContent = 'Select the outcome and the evidence that supports it.'
          return
        }
        const id = key()
        execute(async () => {
          try {
            await act('issuer', 'decide', { choice, evidence }, id)
          } catch (e) {
            if (e.status !== 409) throw e
            phone()
            $('message').textContent =
              'Check the last issuer response below. A debit alone cannot establish receipt.'
            return
          }
          unlocked = true
          await load(
            'audit',
            'Your decision matches the issuer’s evidence. Compare it with the other records.',
            true
          )
        })
      },
      true
    )
  }
}

function merchant() {
  const { credits, bills, trace } = records
  const notified = trace.some((e) => e.fact === 'notification')
  $('panel').innerHTML =
    '<h3>Merchant history</h3>' +
    line('Alerts', String(trace.filter((e) => e.fact === 'notification').length)) +
    bills.map((b) => line(b.bill + ' · ' + money(b.amount), b.reference || 'Open')).join('') +
    credits
      .map((c) =>
        line(
          c.reference + ' · ' + money(c.amount),
          c.bound_bill ? 'Linked to ' + c.bound_bill : 'No bill link'
        )
      )
      .join('') +
    '<p class="note">' +
    (!credits.length
      ? 'No visible credit. Check the issuer before drawing a conclusion.'
      : credits[0].bound_bill
        ? 'The verified request carries a bill link. Compare it with the open bills.'
        : 'A matching amount confirms no particular bill. Try the bill-linked QR with the same order.') +
    '</p>'
  if (!credits.length) return
  if (credits.length > 1)
    select('credit', 'Credit', Object.fromEntries(credits.map((c) => [c.reference, c.reference])))
  for (const bill of bills) {
    button('Assign ' + bill.bill, () =>
      mutation(
        'merchant',
        'allocate',
        { bill: bill.bill, reference: $('credit')?.value || 'C1' },
        'merchant',
        (r) =>
          ($('credit')?.value || 'C1') +
          ' / ' +
          bill.bill +
          ' · ' +
          {
            allocated: 'One credit assigned. Inspect the saved bill.',
            'already allocated': 'The original allocation remains in place.',
            review:
              'Check the bill link, previous allocation and refund requests. No new assignment.',
            unassigned: 'Both bills match this amount. A trusted bill link is missing.',
            unknown: 'No verified credit is visible.'
          }[r.status]
      )
    )
  }
  if (!notified && scenario === 'alert')
    button('Deliver held alert', () =>
      mutation(
        'control',
        'notify',
        {},
        'merchant',
        () => 'The alert arrived. Count the credits again.'
      )
    )
  if (!credits[0].bound_bill)
    button('Try bill-linked QR', () => {
      start('bound').then(() => $('operate').focus())
    })
  if (credits.length === 1 && scenario === 'bound' && options.amount <= 50000)
    button('Add second payment', () =>
      mutation(
        'control',
        'second',
        {},
        'merchant',
        () => 'Two distinct credits. A bill can take only one.'
      )
    )
  if (options.destination === 'external' && !trace.some((e) => e.fact === 'refund requested'))
    button('Request C1 refund', () =>
      mutation(
        'merchant',
        'refund',
        {},
        'merchant',
        () => 'Refund F1 requested. No money has returned yet.'
      )
    )
  button('Inspect issuer', () => switchTo('issuer'))
}
function cycle() {
  const info = records.trace.at(-1)?.details
  $('panel').innerHTML = '<h3>Settlement cycle</h3>'
  if (!info) {
    $('panel').innerHTML +=
      line('A pays B', '৳500 + ৳400') +
      line('B pays A', '৳650') +
      '<p class="note">Calculate the net obligation. Can the total validate each payment?</p>'
    return
  }
  $('panel').innerHTML +=
    info.lines
      .map((l) => line(l.from + ' → ' + l.to + ' · Expected ' + money(l.expected), money(l.amount)))
      .join('') +
    line('Gross', money(info.gross)) +
    line('Net A → B', money(info.net)) +
    line('Position', info.state) +
    '<p class="note">' +
    (info.differences.length
      ? 'Lines 1 and 2 differ. Their errors cancel. Submission is blocked.'
      : info.state === 'settled'
        ? 'Settlement confirmed for the net position.'
        : 'A calculation alone cannot prove settlement.') +
    '</p>'
  if (info.differences.length)
    button('Try correct amounts', () => start('clean').then(() => $('operate').focus()))
  else if (info.state !== 'settled')
    button(
      info.state === 'calculated' ? 'Submit position' : 'Confirm settlement',
      () => mutation('settlement', info.state === 'calculated' ? 'submit' : 'settle'),
      true
    )
  else button('Change two amounts', () => start('altered').then(() => $('operate').focus()))
}
function describe(event) {
  const d = event.details
  const values = []
  for (const [name, value] of Object.entries(d)) {
    if (
      [
        'worker',
        'lines',
        'posted',
        'linked',
        'confirmed',
        'kind',
        'qr',
        'destination',
        'differences',
        'expectedNet'
      ].includes(name) ||
      value === null ||
      (name === 'fee' && !value)
    )
      continue
    if (name === 'credited') values.push(value ? 'credit confirmed' : 'non-credit confirmed')
    else if (name === 'missing') values.push('no reply')
    else if (['amount', 'fee', 'gross', 'net'].includes(name))
      values.push(name + ' ' + money(value))
    else values.push(name + ' ' + value)
  }
  return values.join(' · ')
}
function history() {
  const list = document.createElement('ol')
  const events = records.trace
  const root = $('history')
  root.replaceChildren()
  if (!events.length) return
  const details = document.createElement('details')
  details.open = phase === 'paid' || isCycle()
  const summary = document.createElement('summary')
  summary.textContent = 'Observed events (' + events.length + ')'
  details.append(summary, list)
  root.append(details)
  for (const e of events) {
    const li = document.createElement('li')
    const title = document.createElement('b'),
      desc = document.createElement('div'),
      stamp = document.createElement('small')
    title.textContent = e.source + ' · ' + e.fact
    desc.textContent = describe(e)
    stamp.textContent =
      (e.audience ? roles[e.audience] + ' · ' : '') +
      'Seen ' +
      time(e.observed) +
      (e.occurred !== e.observed ? ' · Event ' + time(e.occurred) : '')
    li.append(title, desc, stamp)
    list.append(li)
  }
  if (role !== 'audit') return
  details.open = false
  summary.textContent = 'All observations (' + events.length + ')'
  const lanes = document.createElement('div')
  lanes.className = 'lanes'
  lanes.setAttribute('aria-label', 'Recorded events by participant')
  const groups = ['payer', 'issuer', 'switch', 'acquirer', 'merchant'].filter((group) =>
    events.some((e) => e.audience === group)
  )
  for (const name of groups) {
    const lane = document.createElement('div')
    const title = document.createElement('span')
    title.textContent = name === 'switch' ? 'NPSB' : roles[name]
    lane.append(title)
    events.forEach((event, i) => {
      const cell = document.createElement('i')
      if (event.audience === name) {
        cell.dataset.at = i
        cell.title = i + 1 + ' · ' + event.fact
      }
      lane.append(cell)
    })
    lanes.append(lane)
  }
  const controls = document.createElement('div')
  controls.className = 'row'
  const status = document.createElement('p')
  status.setAttribute('aria-live', 'polite')
  status.className = 'note'
  root.prepend(lanes, controls, status)
  let current = 0
  function seek(i) {
    current = Math.max(0, Math.min(i, events.length - 1))
    for (const [index, li] of [...list.children].entries()) {
      if (index === current) li.setAttribute('aria-current', 'step')
      else li.removeAttribute('aria-current')
    }
    for (const cell of lanes.querySelectorAll('[data-at]')) {
      cell.classList.toggle('reached', Number(cell.dataset.at) <= current)
      cell.classList.toggle('now', Number(cell.dataset.at) === current)
    }
    const event = events[current]
    $('screen').firstElementChild.textContent = 'Event ' + (current + 1) + ' of ' + events.length
    $('screen').querySelector('strong').textContent =
      event.audience === 'switch' ? 'NPSB' : roles[event.audience]
    $('screen').querySelector('small').textContent = event.fact
    $('feedback').textContent = describe(event) || 'Observation recorded'
    status.textContent =
      current +
      1 +
      ' / ' +
      events.length +
      ' · ' +
      roles[event.audience] +
      ' · ' +
      event.fact +
      ' · ' +
      describe(event)
    if (current === events.length - 1) pause()
  }
  function pause() {
    stop()
    play.textContent = 'Play'
  }
  button(
    'Previous',
    () => {
      pause()
      seek(current - 1)
    },
    false,
    controls
  )
  const play = button(
    'Play',
    () => {
      if (playback) {
        pause()
        return
      }
      if (current === events.length - 1) seek(0)
      play.textContent = 'Pause'
      playback = setInterval(() => seek(current + 1), 2500)
    },
    false,
    controls
  )
  button(
    'Next',
    () => {
      pause()
      seek(current + 1)
    },
    false,
    controls
  )
  seek(0)
}
function render() {
  const previousCredit = $('credit')?.value
  phone()
  $('actions').replaceChildren()
  $('message').textContent = ''
  const p = $('panel')
  if (role === 'payer') payer()
  if (role === 'issuer') issuer()
  if (role === 'merchant') {
    merchant()
    if (previousCredit && $('credit')) $('credit').value = previousCredit
  }
  if (role === 'settlement') cycle()
  if (role === 'switch' || role === 'acquirer') {
    p.innerHTML =
      role === 'switch'
        ? '<h3>Routing records</h3><p>The switch maps the issuer request to a retrieval reference (RRN) and trace number (STAN). Check each observed response.</p>'
        : '<h3>Receiving institution</h3><p>Compare the receiver’s posting reference with the merchant history. A posting can survive a lost reply.</p>'
    if (role === 'acquirer' && isTransfer())
      p.innerHTML =
        '<h3>Receiving institution</h3><p>Check the beneficiary credit separately from the sender fee.</p>'
    if (!records.trace.length) p.innerHTML += '<p class="note">No events on this route yet.</p>'
  }
  if (role === 'audit') {
    p.innerHTML =
      '<h3>Reconstruction</h3>' +
      records.journal
        .map((j) => line(j.owner + ' · ' + j.effect + ' · ' + j.payment, money(j.amount)))
        .join('') +
      '<p class="note">Each column marks one observation. Replay leaves the journals unchanged.</p>'
    if (records.decision.choice === 'unknown')
      p.innerHTML +=
        '<p>' +
        (records.journal.some((j) => j.effect === 'credit')
          ? 'The receiver posted the credit.'
          : 'No receiver credit was posted.') +
        ' The issuer could not see that result.</p>'
  }
  history()
}

$('case').onchange = () => {
  if (busy) {
    $('case').value = scenario
    return
  }
  start($('case').value)
}
$('role').onchange = () => {
  const selected = $('role').value
  $('role').value = role
  if (!busy)
    execute(async () => {
      await load(selected)
      if (selected === 'payer' && phase !== 'paid') $('operate').focus()
    })
}
$('reset').onclick = () => {
  if (!busy && run) start(scenario, options).then(() => $('operate').focus())
}
$('refresh').onclick = () => {
  if (!busy && run) execute(() => load(role, 'Records refreshed.'))
}
$('retry').onclick = () => {
  if (retry) execute(retry)
}
function configure() {
  if (busy || !run) return
  if (isCycle()) {
    start('alert')
    return
  }
  $('name').value = customer
  $('meal').value = meal
  $('qr').value = options.qr || qr
  $('destination').value = options.destination
  for (const id of ['meal', 'qr', 'destination']) $(id).parentElement.hidden = isTransfer()
  $('setupInfo').textContent = isTransfer()
    ? 'The transfer stays at ৳500. Starting a new run clears this case.'
    : 'Changing the setup starts a fresh payment. A same-institution route uses the normal response in this model.'
  $('settings').showModal()
}
$('edit').onclick = $('configure').onclick = configure
$('cancel').onclick = () => $('settings').close()
$('order').onsubmit = (e) => {
  e.preventDefault()
  if (!$('name').value.trim()) {
    $('name').focus()
    return
  }
  customer = $('name').value.trim()
  $('settings').close()
  if (isTransfer()) {
    start(scenario)
    return
  }
  meal = Number($('meal').value)
  qr = $('qr').value
  destination = $('destination').value
  const selected =
    destination !== 'external' || (scenario === 'bound' && qr !== 'bound') ? 'normal' : scenario
  start(selected)
}
start('alert')
