// Standard text USD per million tokens, from Orca's 2026-12-23 pricing snapshot.
function rates(model, input) {
  switch (model.replace(/[-:](none|minimal|low|medium|high|xhigh|max)$/, '')) {
    case 'gemini-4-carbon':
      return [4, 20, 0.2]
    case 'gemini-4-neon':
      return [3, 15, 0.15]
    case 'gemini-helium':
    case 'gemini-4-hydrogen':
      return [1.5, 7.5, 0.075]
    case 'gemini-3.5-flash-lite':
      return [0.3, 2.5, 0.03]
    case 'gemini-3.1-flash-lite':
      return [0.25, 1.5, 0.025]
    case 'gemini-3.1-pro':
    case 'gemini-3.1-pro-preview':
      return input > 200000 ? [4, 18, 0.4] : [2, 12, 0.2]
    case 'gemini-3-flash':
    case 'gemini-3-flash-preview':
      return [0.5, 3, 0.05]
  }
}

const count = (n) => Number.isSafeInteger(n) && n >= 0

function price(model, input, output, cached = 0) {
  const rate = rates(model, input)
  if (!rate || ![input, output, cached].every(count) || input + output === 0 || cached > input)
    return
  return ((input - cached) * rate[0] + output * rate[1] + cached * rate[2]) / 1_000_000
}

export function estimate(event) {
  const {
    model,
    totalTokens,
    steps,
    cachedReadTokens: cached = 0,
    thoughtTokens: thought = 0
  } = event
  if (totalTokens !== undefined && totalTokens !== 0) {
    let { inputTokens: input, outputTokens: output } = event
    if (![input, output, cached, thought, totalTokens].every(count)) return
    // Some agents already include thought and cached tokens in the subtotals.
    const extra = totalTokens - input - output
    if (extra !== 0) {
      if (extra === cached + thought) {
        input += cached
        output += thought
      } else if (extra === thought) {
        output += thought
      } else if (extra === cached) {
        input += cached
      } else return
    }
    if (thought > output) return
    return price(model, input, output, cached)
  }
  let subtotal = 0
  for (const { used, chars } of steps ?? []) {
    if (!count(used) || !count(chars)) return
    if (!chars) continue
    if (!used) return
    const output = Math.ceil(chars / 4)
    const usd = price(model, Math.max(0, used - output), output)
    if (usd === undefined) return
    subtotal += usd
  }
  return subtotal || undefined
}

export function recordActivity(ledger, events, now) {
  const cutoff = ledger.report ? Date.parse(ledger.report.published) : 0
  const earliest = now - 32 * 86400000
  const activity = ledger.activity.filter((row) => row.at > earliest && row.at > cutoff)
  const seen = new Set(activity.map((row) => row.id))
  let changed = activity.length !== ledger.activity.length
  for (const event of events) {
    const { id, at } = event
    if (at <= cutoff || at <= earliest || seen.has(id)) continue
    seen.add(id)
    // The host already hashed the session and turn ID with the legacy ledger algorithm.
    const estimateUsd = estimate(event)
    activity.push(estimateUsd === undefined ? { id, at } : { id, at, estimateUsd })
    changed = true
  }
  return changed ? { ...ledger, activity: activity.slice(-10000) } : ledger
}
