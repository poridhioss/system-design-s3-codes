// Logical links describe responsibilities, not a capture of NPCI wire messages.
const names = [
  'Payment app',
  'Payer PSP',
  'UPI switch',
  'Remitter bank',
  'Payee PSP',
  'Receiving bank',
  'Merchant',
  'Booking'
]
const tasks = [
  ['Check the selected account', 'Send the approved instruction', 'Display the observed result'],
  ['Associate the app with a handle', 'Send the original reference', 'Request an update'],
  ['Identify participants', 'Route debit and credit requests', 'Correlate replies'],
  ['Verify authority', 'Check the available balance', 'Commit a local debit'],
  ['Resolve the destination', 'Validate the merchant', 'Deliver the credit notice'],
  ['Check the destination', 'Post the credit', 'Report the result'],
  ['Read the incoming receipt', 'Validate the terms', 'Check the binding'],
  ['Lock the booking', 'Allocate one receipt', 'Preserve any surplus']
]
const links = [
  [0, 1, 'Submit'],
  [1, 2, 'Route'],
  [2, 3, 'Debit'],
  [2, 4, 'Resolve'],
  [2, 5, 'Credit'],
  [5, 4, 'Report'],
  [4, 6, 'Notify'],
  [6, 7, 'Allocate']
]
const routes = {
  Request: [0, 1, 3, -4, 2, -3, 4, 5, 6, 7],
  Reply: [-5, -2, -1],
  Inquiry: [0, 1, 4, -5, -2, -1]
}
const icon = [
  'M-8 -13h16v26H-8zM-2 9h4',
  'M-13 0h26m-6 -6l6 6 -6 6M-8 -9v18',
  'M-14 -8h6l14 16h8m-28 0h6L6 -8h8',
  'M-14 -5L0 -14L14 -5ZM-10 0v9m10 -9v9m10 -9v9M-14 13h28',
  'M-12 -10h17v20h-17zM-6 0h19M8 -5l5 5 -5 5',
  'M-14 -5L0 -14L14 -5ZM-10 0v9m10 -9v9m10 -9v9M-14 13h28',
  'M-13 -3h26L9 -12H-9ZM-10 -3v15h20V-3M-5 12V4h7v8',
  'M-13 -9h26v18h-26ZM-6 0l4 4 9 -9'
]
let zoom = 1,
  dx = 0,
  dy = 0,
  layer = false,
  kind = 'Request',
  picked = 2,
  edge = -1,
  hop = -1,
  play
export function network(path, payment, details, event) {
  if (event) {
    edge = hop = -1
    kind = 'Request'
    picked =
      {
        device: 0,
        PhonePe: 0,
        Paytm: 0,
        psp: 1,
        switch: 2,
        remitter: 3,
        beneficiary: 5,
        provider: 4,
        merchant: 6
      }[event.source] ?? 2
    if (event.action === 'receipt observed') picked = 6
    if (event.action === 'allocate') picked = 7
  }
  const labels = [
    path.app,
    path.payerPSP,
    'NPCI',
    path.remitter,
    path.payeePSP,
    path.beneficiary,
    path.merchant === 'M17' ? 'Godhuli' : 'Wrong payee',
    'O17'
  ]
  const coords = layer
    ? [
        [130, 64],
        [130, 196],
        [442, 330],
        [130, 462],
        [754, 196],
        [754, 462],
        [754, 64],
        [442, 64]
      ]
    : [
        [124, 104],
        [124, 298],
        [438, 298],
        [438, 86],
        [754, 298],
        [438, 510],
        [754, 510],
        [754, 104]
      ]
  const wrap = document.createElement('section')
  wrap.className = 'network panel'
  const tool = (id, label) => `<button data-map="${id}">${label}</button>`
  wrap.innerHTML = `<div class="row tools">${tool('layer', layer ? 'Network' : 'Hierarchy')}${Object.keys(
    routes
  )
    .map((k) => tool(k, k))
    .join(
      ''
    )}${tool('play', 'Follow flow')}${tool('next', 'Next link')}<span class="grow"></span>${tool('minus', '−')}${tool('plus', '+')}${tool('fit', 'Fit')}${tool('full', 'Full screen')}</div>
 <div class="mapGrid"><svg viewBox="0 0 880 600" tabindex="0" aria-label="Payment map. Arrow keys pan. Plus and minus zoom. Tab to inspect a participant or link.">
 <defs><marker id="tip" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" refX="11" refY="6" orient="auto"><path d="M0 0L12 6L0 12Z" fill="var(--accent)"/></marker></defs>
 <g id="plane">
 ${layer ? ['Apps and booking', 'PSP banks', 'Routing', 'Account banks'].map((v, i) => `<text text-anchor="middle" x="440" y="${[124, 176, 254, 460][i]}" class="layerLabel">${v}</text>`).join('') : ''}
 ${links
   .map(([a, b, desc], i) => {
     let [x, y] = coords[a],
       [X, Y] = coords[b]
     const bend = !layer && i === 7 ? [870, 298] : null
     const mid = bend || [(x + X) / 2, (y + Y) / 2]
     const clip = (u, v) => {
       const r = 1 / Math.max(Math.abs(mid[0] - u) / 106, Math.abs(mid[1] - v) / 40)
       return [u + (mid[0] - u) * r, v + (mid[1] - v) * r]
     }
     const start = clip(x, y),
       end = clip(X, Y)
     const pts = bend
       ? [
           [860, 510],
           [870, 510],
           [870, 104],
           [860, 104]
         ]
       : [start, end]
     return `<g data-edge="${i}" role="button" tabindex="0" aria-label="${names[a]} to ${names[b]}, ${desc}">
  <path class="wire" d="M${pts.join(' L')}"/><path class="reverse" d="M${pts.slice().reverse().join(' L')}"/>
  <path class="hit" d="M${pts.join(' L')}"/></g>`
   })
   .join('')}
 ${coords.map(([x, y], i) => `<g data-node="${i}" role="button" tabindex="0" aria-label="${names[i]} ${labels[i]}" transform="translate(${x} ${y})"><rect x="-103" y="-38" width="206" height="76" rx="13"/><path transform="translate(-76 0)" d="${icon[i]}"/><text x="-50" y="-6">${names[i]}</text><text x="-50" y="18" class="strong">${labels[i]}</text></g>`).join('')}
 </g></svg><aside class="inspector" aria-live="polite"></aside></div>
 <div class="row keylist">${names.map((n, i) => tool('n' + i, n)).join('')}</div>`
  const $ = (s) => wrap.querySelector(s),
    svg = $('svg'),
    info = $('aside')
  const transform = () => {
    $('#plane').setAttribute(
      'transform',
      `translate(${dx + 440} ${dy + 300}) scale(${zoom}) translate(-440 -300)`
    )
  }
  const scale = (f) => {
    zoom = Math.min(3.6, Math.max(0.55, zoom * f))
    transform()
  }
  const reset = () => {
    dx = dy = 0
    zoom = 1
    transform()
  }
  function paint() {
    const reversed = hop >= 0 && routes[kind][hop] < 0
    wrap
      .querySelectorAll('[data-node]')
      .forEach((n) => n.classList.toggle('focus', +n.dataset.node === picked))
    wrap.querySelectorAll('[data-edge]').forEach((n, i) => {
      n.classList.toggle('focus', i === edge)
      n.classList.toggle('back', i === edge && reversed)
    })
    Object.keys(routes).forEach((k) =>
      $('[data-map="' + k + '"]').setAttribute('aria-pressed', String(kind === k))
    )
    const pair = edge < 0 ? null : links[edge],
      from = pair?.[reversed ? 1 : 0],
      to = pair?.[reversed ? 0 : 1]
    const ref =
      (payment ? payment.network + ' · ' + payment.payment : 'Route preview') +
      (pair ? ' · Model flow' : '')
    info.innerHTML = `<span class="eyebrow">${ref}</span><h2>${pair ? labels[from] + ' → ' + labels[to] : labels[picked]}</h2>
  ${pair ? `<p>${kind} · ${reversed ? 'Return status' : kind === 'Inquiry' ? 'Check original reference' : pair[2]}. ${names[from]} sends to ${names[to].toLowerCase()}.</p><p>${['Check the app history for acceptance.', 'Check the original network reference.', 'A missing reply leaves the debit uncertain.', 'Resolve the merchant before submitting a debit.', 'Use a receiving-bank inquiry if confirmation is missing.', 'A committed credit can precede its report.', 'The merchant feed can lag behind the credit.', 'Keep the receipt if allocation fails.'][edge]}</p>` : ''}
  <b>${names[picked]} internals</b><ol>${tasks[picked].map((t) => '<li>' + t + '</li>').join('')}</ol>
  <small>Simulated responsibilities · ${path.address}</small><p>${details}</p>`
  }
  function stop() {
    clearInterval(play)
    play = null
    $('[data-map=play]').textContent = 'Follow flow'
  }
  function choose(i) {
    stop()
    picked = i
    edge = hop = -1
    if (svg.clientWidth < 540) {
      zoom = 2.2
      dx = (440 - coords[i][0]) * zoom
      dy = (300 - coords[i][1]) * zoom
      transform()
    }
    paint()
  }
  function step() {
    hop = (hop + 1) % routes[kind].length
    const index = routes[kind][hop]
    edge = index < 0 ? -index - 1 : index
    picked = links[edge][index < 0 ? 0 : 1]
    if (svg.clientWidth < 540 && zoom > 1) {
      const [a, b] = links[edge]
      dx = (440 - (coords[a][0] + coords[b][0]) / 2) * zoom
      dy = (300 - (coords[a][1] + coords[b][1]) / 2) * zoom
      transform()
    }
    paint()
    if (hop === routes[kind].length - 1) stop()
  }
  wrap.querySelector('[data-map=minus]').setAttribute('aria-label', 'Zoom out')
  wrap.querySelector('[data-map=plus]').setAttribute('aria-label', 'Zoom in')
  wrap.addEventListener('click', (e) => {
    const el = e.target.closest('[data-node],[data-edge],[data-map]')
    if (!el || (moved && svg.contains(el))) return
    if (el.dataset.node) return choose(+el.dataset.node)
    if (el.dataset.edge) {
      stop()
      edge = +el.dataset.edge
      hop = -1
      kind = 'Request'
      picked = links[edge][1]
      paint()
      return
    }
    const id = el.dataset.map
    if (id.startsWith('n') && id !== 'next') return choose(+id.slice(1))
    if (routes[id]) {
      stop()
      kind = id
      hop = -1
      step()
    }
    if (id === 'play') {
      if (play) return stop()
      hop = -1
      step()
      play = setInterval(step, 1900)
      el.textContent = 'Pause'
    }
    if (id === 'next') {
      stop()
      step()
    }
    if (id === 'fit') reset()
    if (id === 'plus' || id === 'minus') scale(id === 'plus' ? 1.22 : 1 / 1.22)
    if (id === 'full') {
      if (wrap.classList.contains('full')) wrap.classList.remove('full')
      else if (document.fullscreenElement) document.exitFullscreen()
      else if (wrap.requestFullscreen)
        wrap.requestFullscreen().catch(() => wrap.classList.toggle('full'))
      else wrap.classList.toggle('full')
    }
    if (id === 'layer') {
      stop()
      layer = !layer
      reset()
      const wasFull = document.fullscreenElement === wrap || wrap.classList.contains('full')
      const updated = network(path, payment, details)
      wrap.replaceWith(updated)
      if (wasFull) updated.classList.add('full')
      updated.querySelector('button').focus()
    }
  })
  svg.addEventListener('keydown', (e) => {
    if (e.target !== svg && ['Enter', ' '].includes(e.key)) {
      e.preventDefault()
      moved = false
      e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return
    }
    if (e.key === '+' || e.key === '=') scale(1.2)
    if (e.key === '-') scale(0.83)
    if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      dx += e.key === 'ArrowLeft' ? 32 : e.key === 'ArrowRight' ? -32 : 0
      dy += e.key === 'ArrowUp' ? 32 : e.key === 'ArrowDown' ? -32 : 0
      transform()
    }
  })
  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      scale(e.deltaY < 0 ? 1.1 : 0.91)
    },
    { passive: false }
  )
  const pointers = new Map()
  let moved = false,
    dist = 0
  const spacing = () => {
    const [a, b] = [...pointers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  svg.onpointerdown = (e) => {
    moved = false
    pointers.set(e.pointerId, e)
    if (pointers.size === 2) dist = spacing()
  }
  svg.onpointermove = (e) => {
    const a = pointers.get(e.pointerId)
    if (!a) return
    if (!moved && Math.hypot(e.x - a.x, e.y - a.y) < 5) return
    moved = true
    svg.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, e)
    if (pointers.size === 2) {
      const d = spacing()
      if (dist) scale(d / dist)
      dist = d
    } else {
      const s = svg.getScreenCTM().a
      dx += (e.x - a.x) / s
      dy += (e.y - a.y) / s
      transform()
    }
  }
  svg.onpointerup = svg.onpointercancel = (e) => pointers.delete(e.pointerId)
  transform()
  paint()
  return wrap
}
export function stopMap() {
  clearInterval(play)
  play = null
}
