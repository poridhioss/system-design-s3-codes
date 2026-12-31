const $ = (id) => document.getElementById(id)
const params = [
  ['arrival', 'New payments', 10, 40, '/s'],
  ['pub', 'Publishers', 4, 10, 'workers'],
  ['ver', 'Verifiers', 3, 10, 'workers'],
  ['retry', 'Retry load', 0, 20, '/s']
]
let timer, second, queue, history, done, entered
for (const [id, title, start, max, unit] of params) {
  const box = document.createElement('div')
  box.innerHTML =
    '<label for="' +
    id +
    '">' +
    title +
    '<output id="' +
    id +
    'Value"></output></label><input type="range" min="0" id="' +
    id +
    '" max="' +
    max +
    '" value="' +
    start +
    '">'
  $('sliders').append(box)
  $(id).oninput = render
}
const val = (id) => +$(id).value
function tick() {
  second++
  const n = val('arrival')
  entered += n
  for (let i = 0; i < n; i++) queue[0].push(second)
  queue[1].push(...queue[0].splice(0, Math.max(0, val('pub') * 5 - val('retry'))))
  done += queue[1].splice(0, val('ver') * 5).length
  history.push(queue.map((q) => q.length))
  if (second >= 300) pauseModel()
}
function render() {
  for (const [id, , , , unit] of params) $(id + 'Value').textContent = val(id) + ' ' + unit
  $('seconds').textContent = second + ' s'
  $('totals').innerHTML = ['Provider', 'Merchant', 'Verified']
    .map((l, i) => '<div>' + l + '<b>' + [queue[0].length, queue[1].length, done][i] + '</b></div>')
    .join('')
  const max = Math.max(600, ...history.flat())
  const x = (i) => 50 + (536 * i) / Math.max(60, second)
  const y = (v) => 152 - (135 * v) / max
  const paths = ['var(--teal)', 'var(--red)'].map(
    (color, k) =>
      '<polyline fill="none" stroke="' +
      color +
      '" stroke-width="4" ' +
      (k ? 'stroke-dasharray="9 4"' : '') +
      ' points="' +
      history.map((pair, i) => x(i) + ',' + y(pair[k])).join(' ') +
      '"/><circle fill="' +
      color +
      '" cx="' +
      x(second) +
      '" cy="' +
      y(history.at(-1)[k]) +
      '" r="5"/>'
  )
  $('chart').innerHTML =
    '<path d="M50 17H586M50 152H586" stroke="var(--line)"/><g font-size="15" fill="currentColor"><text x="1" y="22">' +
    max +
    '</text><text x="25" y="155">0</text><text x="50" y="175">0s</text><text x="586" y="175" text-anchor="end">' +
    Math.max(60, second) +
    's</text></g>' +
    paths.join('')
  const age = Math.max(0, ...queue.map((q) => second - (q[0] ?? second)))
  const supply = Math.max(0, val('pub') * 5 - val('retry')),
    service = val('ver') * 5
  const gap = Math.min(supply, service) - val('arrival')
  $('finding').textContent =
    'Oldest waiting: ' +
    age +
    ' s. ' +
    done +
    ' of ' +
    entered +
    ' verified. ' +
    (gap > 0
      ? 'Spare capacity: ' + gap + '/s.'
      : gap === 0
        ? 'No spare capacity.'
        : 'Demand exceeds capacity by ' + -gap + '/s.') +
    ' ' +
    (supply < service
      ? 'Publishers limit delivery.'
      : supply > service
        ? 'Verification limits completion.'
        : 'Both services have equal capacity.')
  $('go').disabled = $('step').disabled = second >= 300
}
export function pauseModel() {
  clearInterval(timer)
  timer = null
  $('go').textContent = 'Run model'
}
$('go').onclick = () => {
  if (timer) return pauseModel()
  $('go').textContent = 'Pause'
  timer = setInterval(() => {
    tick()
    render()
  }, 250)
}
$('step').onclick = () => {
  pauseModel()
  for (let i = 0; i < 10 && second < 300; i++) tick()
  render()
}
function reset() {
  pauseModel()
  queue = [Array(600).fill(0), []]
  second = done = 0
  entered = 600
  history = [[600, 0]]
  render()
}
$('clear').onclick = () => {
  for (const [id, , start] of params) $(id).value = start
  reset()
}
reset()
