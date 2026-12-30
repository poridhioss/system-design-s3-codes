// The schedule is illustrative. Only the separate API log uses browser measurements.
const el = (id) => document.getElementById(id)
const make = (tag, content, style) => {
  const element = document.createElement(tag)
  if (content != null) element.textContent = content
  if (style) element.className = style
  return element
}
function header(duration) {
  const scale = make('div', null, 'scale')
  for (const n of [0, duration / 2, duration])
    scale.append(make('span', Math.round(n) + (n === duration ? ' ms' : '')))
  const row = make('div', null, 'water titles')
  row.append(make('span', 'Name'), make('span', 'Status'), scale)
  return row
}
function row(label, status, start, first, end, extent, onPick) {
  const line = make('button', null, 'water')
  const bar = make('span', null, 'ruler')
  const fill = make('span', null, 'fill')
  fill.style.left = (start / extent) * 100 + '%'
  fill.style.width = ((end - start) / extent) * 100 + '%'
  const segment = make('span')
  segment.style.width = ((first - start) / Math.max(end - start, 0.01)) * 100 + '%'
  fill.append(segment)
  bar.append(fill)
  line.append(make('span', label), make('span', String(status)), bar)
  line.onclick = onPick
  return line
}
const descriptions = {
  saved: [
    'Open checkout',
    'G17',
    'Merchant → Provider',
    'M42 and P17 are saved. The checkout session exists. No payment has been verified.'
  ],
  sent: [
    'Submit',
    'Sent',
    'Browser → Provider',
    'The instruction leaves the browser. This tells us nothing about capture.'
  ],
  transit: [
    'Disconnect',
    'Offline',
    'Browser',
    'The connection drops in flight. The provider can still receive P17.'
  ],
  captured: [
    'Capture',
    'Paid',
    'Provider',
    'The provider records C801 for 50,000 poisha. The merchant still needs to verify it.'
  ],
  before: [
    'Disconnect',
    'Unsent',
    'Browser',
    'No instruction leaves the browser. G17 is only a checkout session.'
  ],
  lost: [
    'Return',
    'Lost',
    'Provider → Browser',
    'The browser receives no usable confirmation. Query the existing reference.'
  ],
  pending: [
    'Processing',
    'Waiting',
    'Provider',
    'The provider still has an open operation. A new charge would be unsafe.'
  ],
  inquiry: [
    'Inquire',
    'Next',
    'Merchant → Provider',
    'Ask about G17. Check the returned order, payee, amount, currency and transaction state before release.'
  ]
}
let events = [],
  selectStep
const locations = {
  saved: [2, 1],
  sent: [0, 1],
  transit: [0, 0],
  before: [0, 0],
  captured: [1, 1],
  pending: [1, 1],
  lost: [1, 0],
  inquiry: [2, 1]
}
export function buildTrace(key, schedule, jump) {
  selectStep = jump
  const arrows = el('arrows')
  arrows.replaceChildren()
  el('seek').max = schedule.length - 1
  el('seek').oninput = () => jump(+el('seek').value)
  events = schedule.map(([caption, pos], index) => {
    let [label, status, route, detail] = descriptions[pos]
    if (key === 'decline' && pos === 'lost')
      detail = 'The provider rejected P17. The merchant must still verify the failure.'
    if (key === 'hold' && pos === 'lost')
      detail = 'The provider authorized funds. Capture is outstanding.'
    const [from, to] = locations[pos]
    const arrow = make('button', null, 'arrow')
    arrow.setAttribute('aria-label', label + ' · ' + route)
    const line = make('span', label, from === to ? 'local' : from < to ? 'right' : 'left')
    line.style.left = (from === to ? from * 33.333 : 16.667 + Math.min(from, to) * 33.333) + '%'
    arrow.append(line)
    arrow.onclick = () => jump(index)
    arrows.append(arrow)
    return { pos, label, status, route, detail, caption }
  })
  el('delayLabel').hidden = key === 'before'
  draw()
}
function draw() {
  const d = +el('delay').value
  const capture = events.some((e) => e.pos === 'captured')
  const finish = events.some((e) => e.pos === 'before')
    ? 230
    : 300 + d + (events.some((e) => e.pos === 'lost') ? 60 : 0)
  const times = {
    saved: [0, 120],
    sent: [150, 300],
    before: [145, 170],
    transit: [215, 240],
    captured: [300, 300 + d],
    pending: [300, 300 + d],
    lost: [300 + d, finish],
    inquiry: [finish + 50, finish + 190]
  }
  el('delayValue').textContent = d + ' ms'
  const panel = el('barsModel')
  panel.replaceChildren(header(finish + 190))
  events.forEach((event, i) => {
    const [start, end] = times[event.pos]
    event.start = start
    event.end = end
    if (event.pos === 'inquiry')
      event.detail =
        descriptions.inquiry[3] + (capture ? ' Capture has completed in this model.' : '')
    const button = row(event.label, event.status, start, end, end, finish + 190, () =>
      selectStep(i)
    )
    button.classList.toggle('lost', ['before', 'transit', 'lost'].includes(event.pos))
    panel.append(button)
  })
}
el('delay').oninput = () => {
  draw()
  selectStep(+el('seek').value)
}
export function highlight(i) {
  el('seek').value = i
  const event = events[i]
  el('seek').setAttribute(
    'aria-valuetext',
    event.label + ', step ' + (i + 1) + ' of ' + events.length
  )
  for (const id of ['barsModel', 'arrows']) {
    el(id)
      .querySelectorAll('button')
      .forEach((button, index) => button.setAttribute('aria-pressed', index === i))
  }
  el('info').replaceChildren(
    make('strong', event.route + ' · ' + event.start + ' to ' + event.end + ' ms'),
    make('p', event.detail)
  )
}

let log = [],
  selected
export function clearLog() {
  log = []
  selected = null
  el('method').value = 'All'
  render()
}
el('method').onchange = render
el('clear').onclick = clearLog
export function record(entry) {
  log.push(entry)
  if (log.length > 30) log.shift()
  selected = entry
  render()
}
function render() {
  const container = el('requests')
  const filtered = log.filter((x) => ['All', x.method].includes(el('method').value))
  container.replaceChildren()
  el('inspect').replaceChildren()
  if (!filtered.length) {
    container.textContent = 'No matching calls yet. Refresh the order or check payment.'
    return
  }
  const zero = filtered[0].start
  const span = Math.max(1, filtered.at(-1).end - zero)
  container.append(header(span))
  function pick(item) {
    selected = item
    container
      .querySelectorAll('button')
      .forEach((b, i) => b.setAttribute('aria-pressed', item === filtered[i]))
    const seconds = (t) => t.toFixed(1) + ' ms'
    const payload = make('details')
    payload.append(
      make('summary', 'Request and response'),
      make('pre', JSON.stringify({ request: item.body ?? null, response: item.result }, null, 2))
    )
    el('inspect').replaceChildren(
      make('strong', item.method + ' ' + item.path),
      make(
        'p',
        'Total ' +
          seconds(item.end - item.start) +
          ' · ' +
          (item.first
            ? 'Headers ' +
              seconds(item.first - item.start) +
              ' · Body and JSON ' +
              seconds(item.end - item.first)
            : 'No response headers')
      ),
      payload
    )
  }
  for (const item of filtered) {
    const button = row(
      item.method + ' ' + item.name,
      item.status,
      item.start - zero,
      (item.first ?? item.end) - zero,
      item.end - zero,
      span,
      () => pick(item)
    )
    if (item.status !== '200' && item.status !== '201') button.classList.add('lost')
    container.append(button)
  }
  pick(filtered.includes(selected) ? selected : filtered.at(-1))
}
