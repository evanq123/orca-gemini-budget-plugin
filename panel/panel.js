const byId = (id) => document.getElementById(id)
const fields = {
  project: 'projectId',
  subscription: 'subscription',
  billingAccount: 'billingAccount',
  budgetId: 'budgetId'
}
const labels = {
  off: 'Paused',
  connecting: 'Connecting…',
  waiting: 'Waiting for report',
  ready: 'Current',
  stale: 'Stale',
  error: 'Needs attention'
}
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
const stamp = (value) =>
  new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
let current
let busy = false
function show(id, visible) {
  byId(id).hidden = !visible
}
function text(id, value) {
  byId(id).textContent = value ?? ''
  show(id, Boolean(value))
}

function render(next) {
  const { connection, enabled, tracking, view, warning, damaged } = next
  const { report } = view
  const configured = Boolean(connection)
  text('status', configured || damaged ? labels[view.status] : 'Not connected')
  text('project', connection?.project)
  show('report', Boolean(report))
  if (report) {
    const ratio = (100 * report.cost) / report.target
    const balance = report.target - report.cost
    text('cost', usd.format(report.cost))
    text('target', 'of ' + usd.format(report.target))
    text('percent', Math.round(ratio) + '% used')
    byId('meter').value = Math.max(0, Math.min(100, ratio))
    byId('meter').classList.toggle('over', balance < 0)
    text('balance', usd.format(Math.abs(balance)) + (balance < 0 ? ' over budget' : ' remaining'))
    text('issued', stamp(report.published))
    text('received', stamp(report.received))
    text(
      'repeat',
      view.repeat ? 'Repeat or older report received ' + stamp(view.lastReceipt) + '.' : ''
    )
    const turns = view.turns ?? 0
    const estimate = view.pricedTurns
      ? ' About $' +
        view.estimatedUsd.toFixed(4) +
        ' estimated for ' +
        view.pricedTurns +
        ' of ' +
        turns +
        '.'
      : turns
        ? ' No estimate available.'
        : ''
    const label = turns === 1 ? ' local turn' : ' local turns'
    text('activity', tracking ? turns + label + ' since publication.' + estimate : '')
  }
  const waiting =
    view.status === 'waiting' ? 'Connected. Waiting for this month’s first matching report.' : ''
  text(
    'message',
    view.error ||
      waiting ||
      (configured && !enabled
        ? 'Updates are paused. Your last report and credential are saved.'
        : '')
  )
  text('warning', warning)
  show('controls', configured || damaged)
  text('pause', enabled ? 'Pause' : 'Resume')
  show('pause', configured && !damaged)
  show('retry', enabled || damaged)
  show('estimates', enabled)
  byId('track').checked = tracking
  show('setup', !damaged)
  text('setupTitle', configured ? 'Update connection' : 'Connect a budget')
  text('connect', configured ? 'Replace and connect' : 'Connect')
  show('replace', configured)
  show('remove', configured || damaged)
  if (!current || JSON.stringify(current.connection) !== JSON.stringify(connection)) {
    for (const [key, id] of Object.entries(fields)) byId(id).value = connection?.[key] ?? ''
    byId('setup').open = !configured
    byId('remove').open = false
    byId('credential').value = ''
  }
  current = next
}

async function request(input) {
  if (busy) return
  busy = true
  text('error', '')
  show('reload', false)
  const controls = document.querySelectorAll('button,input')
  for (const control of controls) control.disabled = true
  try {
    const next = await window.orca.plugin.request('budget', input)
    render(next)
    text('error', next.actionError)
    if (input.action === 'connect' && !next.actionError) byId('setup').open = false
  } catch {
    text('error', 'Cannot reach the budget worker. Check plugin access and reload.')
    show('reload', true)
    if (current) render(current)
  } finally {
    for (const control of controls) control.disabled = false
    busy = false
  }
}

byId('config').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (busy) return
  const file = byId('credential').files[0]
  byId('credential').value = ''
  if (!file || !file.size || file.size > 65536) {
    text('error', 'Choose a nonempty JSON file up to 64 KiB.')
    return
  }
  const connection = Object.fromEntries(
    Object.entries(fields).map(([key, id]) => [key, byId(id).value])
  )
  try {
    const credential = JSON.stringify(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    )
    const input = { action: 'connect', connection, credential }
    if (new TextEncoder().encode(JSON.stringify(input)).length > 60 * 1024) {
      text(
        'error',
        'This credential is too large for the panel. Choose a smaller subscriber JSON file.'
      )
      return
    }
    await request(input)
  } catch {
    text('error', 'Could not read this file as UTF-8 JSON.')
  }
})
byId('pause').onclick = () => request({ action: current.enabled ? 'disable' : 'enable' })
byId('retry').onclick = () => request({ action: 'retry' })
byId('track').onchange = () => request({ action: 'track', value: byId('track').checked })
byId('disconnect').onclick = () => request({ action: 'disconnect' })
byId('cancel').onclick = () => {
  byId('remove').open = false
}
byId('reload').onclick = () => request({ action: 'get' })
window.orca.plugin.on('budget.changed', render)
void request({ action: 'get' })
