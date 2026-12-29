import { z } from 'zod'
import { connectionSchema, ledgerSchema } from './notification.mjs'

const schema = z.object({
  version: z.literal(1),
  connection: connectionSchema,
  ledger: ledgerSchema,
  slot: z.literal(1).optional(),
  bank: z.literal(1).optional(),
  pages: z.int().min(1).max(10).optional()
})
const pageSchema = ledgerSchema.shape.activity.min(1).max(1000)
const pageKey = (bank, i) => ['activity', bank ?? 0, i].join('.')
const isPage = (key) => /^activity\.[01]\.[0-9]$/.test(key)
export const secretKey = (state) => (state?.slot ? 'subscriber-next' : 'subscriber')

export async function restore(storage) {
  const saved = await storage.get('budget')
  if (saved === null) return null
  const state = schema.parse(saved)
  if (state.pages) {
    if (state.ledger.activity.length) throw new Error('Ambiguous activity ledger')
    for (let i = 0; i < state.pages; i++) {
      const page = pageSchema.parse(await storage.get(pageKey(state.bank, i)))
      if (i < state.pages - 1 && page.length !== 1000) throw new Error('Incomplete activity page')
      state.ledger.activity.push(...page)
    }
  }
  return state
}

export async function save(storage, next) {
  // The budget record is the commit point. Stage overflow in the inactive bank.
  const { bank, pages, ...state } = next
  const record = { ...state }
  const { activity } = state.ledger
  if (Buffer.byteLength(JSON.stringify(record)) > 240 * 1024) {
    record.ledger = { ...state.ledger, activity: [] }
    if (!bank) record.bank = 1
    record.pages = Math.ceil(activity.length / 1000)
    for (let i = 0; i < record.pages; i++) {
      await storage.set(pageKey(record.bank, i), activity.slice(1000 * i, 1000 * (i + 1)))
    }
  }
  await storage.set('budget', record)
  for (let i = 0; i < (pages ?? 0); i++) {
    await storage.delete(pageKey(bank, i)).catch(() => {})
  }
  return { ...record, ledger: state.ledger }
}

export async function forget(orca) {
  for (const key of ['subscriber', 'subscriber-next']) {
    await orca.secrets.delete(key)
    if ((await orca.secrets.get(key)) !== null) throw new Error('Credential was not removed')
  }
  await orca.storage.delete('budget')
  for (const key of await orca.storage.keys()) {
    if (isPage(key)) await orca.storage.delete(key)
  }
  if ((await orca.storage.keys()).some((key) => key === 'budget' || isPage(key))) {
    throw new Error('Budget data was not removed')
  }
}
