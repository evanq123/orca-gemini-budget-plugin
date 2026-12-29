import { z } from 'zod'

export const connectionSchema = z.object({
  project: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  subscription: z
    .string()
    .trim()
    .regex(
      /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/subscriptions\/[a-zA-Z][a-zA-Z0-9._~-]{2,254}$/
    ),
  billingAccount: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{6}(-[A-Z0-9]{6}){2}$/),
  budgetId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/),
  trackActivity: z.boolean()
})
const iso = z
  .string()
  .datetime()
  .refine((v) => /T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(v))
  .refine((v) => Number.isFinite(Date.parse(v)))
const payloadSchema = z.object({
  costAmount: z.number().min(-1e12).max(1e12),
  budgetAmount: z.number().positive().max(1e12),
  budgetAmountType: z.literal('SPECIFIED_AMOUNT'),
  currencyCode: z.literal('USD'),
  costIntervalStart: iso
})
export const ledgerSchema = z.object({
  version: z.literal(1),
  report: z
    .object({
      cost: z.number().min(-1e12).max(1e12),
      target: z.number().positive().max(1e12),
      currency: z.literal('USD'),
      interval: iso,
      published: iso,
      received: z.number().int().positive()
    })
    .optional(),
  ids: z.array(z.string().max(200)).max(128),
  lastReceipt: z.number().int().positive().optional(),
  repeat: z.boolean().optional(),
  activity: z
    .array(
      z.object({
        id: z.string().max(100),
        at: z.number().int().positive(),
        estimateUsd: z.number().finite().nonnegative().optional()
      })
    )
    .max(10000)
})

export const emptyLedger = () => ({ version: 1, ids: [], activity: [] })

const calendar = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
  timeZone: 'America/Los_Angeles'
})
function parts(ms) {
  const fields = Object.fromEntries(calendar.formatToParts(ms).map((x) => [x.type, x.value]))
  return { month: `${fields.year}-${fields.month}`, day: fields.day, hour: fields.hour }
}
export function thisMonth(report, now) {
  return parts(Date.parse(report.interval)).month === parts(now).month
}
const precision = (s) => s.slice(0, 19) + s.slice(19, -1).replace('.', '').padEnd(9, '0')
export function applyDelivery(old, config, d) {
  const { billingAccountId, budgetId, schemaVersion } = d.attributes
  if (
    billingAccountId !== config.billingAccount ||
    budgetId !== config.budgetId ||
    schemaVersion !== '1.0' ||
    typeof d.id !== 'string' ||
    !d.id ||
    d.id.length > 200 ||
    !iso.safeParse(d.published).success ||
    !Number.isSafeInteger(d.received) ||
    d.received <= 0 ||
    Buffer.byteLength(d.body) > 32768
  ) {
    return null
  }
  let raw
  try {
    raw = JSON.parse(d.body)
  } catch {
    return null
  }
  const parsed = payloadSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const {
    costIntervalStart: interval,
    costAmount: cost,
    budgetAmount: target,
    currencyCode: currency
  } = parsed.data
  const start = Date.parse(interval)
  const clock = parts(start)
  const pub = Date.parse(d.published)
  if (
    clock.day !== '01' ||
    clock.hour !== '00' ||
    start % 3600000 !== 0 ||
    start > pub ||
    start > d.received ||
    pub > d.received + 300000
  ) {
    return null
  }
  const previous = old.report
  const repeat =
    old.ids.includes(d.id) ||
    Boolean(
      previous &&
      (start < Date.parse(previous.interval) ||
        (start === Date.parse(previous.interval) &&
          precision(d.published) <= precision(previous.published)))
    )
  const next = {
    ...old,
    lastReceipt: d.received,
    repeat,
    ids: [d.id, ...old.ids.filter((id) => id !== d.id)].slice(0, 128)
  }
  if (repeat) {
    return next
  }
  return {
    ...next,
    report: { cost, target, currency, interval, published: d.published, received: d.received },
    activity: old.activity.filter((a) => a.at > pub)
  }
}
