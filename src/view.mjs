import { thisMonth } from './notification.mjs'
export function presentBudget(settings, ledger, connected, error, now) {
  if (!settings?.enabled) {
    return error ? { status: 'error', error } : { status: 'off' }
  }
  const report = ledger.report && thisMonth(ledger.report, now) ? ledger.report : undefined
  const cutoff = report && Date.parse(report.published)
  const recent =
    cutoff !== undefined && settings.connection.trackActivity
      ? ledger.activity.filter((a) => a.at > cutoff)
      : undefined
  const priced = recent?.filter((a) => a.estimateUsd !== undefined)
  const stale = report && (!connected || error || now - Date.parse(report.published) > 86400000)
  return {
    status: report
      ? stale
        ? 'stale'
        : 'ready'
      : error
        ? 'error'
        : connected
          ? 'waiting'
          : 'connecting',
    report,
    error,
    lastReceipt: ledger.lastReceipt,
    repeat: ledger.repeat,
    turns: recent?.length,
    pricedTurns: priced?.length,
    estimatedUsd: priced?.length
      ? priced.reduce((sum, a) => sum + (a.estimateUsd ?? 0), 0)
      : undefined
  }
}
