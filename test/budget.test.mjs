import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { connection, credential, now, body, delivery, event, memory } from './fixtures.mjs'
import { parseCredential } from '../src/credentials.mjs'
import { applyDelivery, connectionSchema, emptyLedger } from '../src/notification.mjs'
import { presentBudget } from '../src/view.mjs'
import { recordActivity, estimate } from '../src/estimate.mjs'
import { save, restore } from '../src/store.mjs'

const settings = { enabled: true, connection: { ...connection, trackActivity: true } }
const first = applyDelivery(emptyLedger(), connection, delivery)
const update = (patch = {}, payload = {}) =>
  applyDelivery(first, connection, {
    ...delivery,
    id: 'two',
    body: JSON.stringify({ ...body, ...payload }),
    ...patch
  })

test('repeats and delayed reports never replace a newer publication, even with a later receipt', () => {
  for (const patch of [{ id: 'one' }, { published: '2026-07-14T08:00:00Z' }, {}]) {
    const result = update({ ...patch, received: now + 1000 })
    assert.deepEqual(result.report, first.report)
    assert.equal(result.repeat, true)
    assert.equal(result.lastReceipt, now + 1000)
  }
  for (const costAmount of [0, -0.25, 2.31]) {
    const next = update({ published: '2026-07-14T09:00:00.000000002Z' }, { costAmount })
    assert.equal(next.report.cost, costAmount)
    assert.equal(next.repeat, false)
  }
})

test('filters by account, budget, schema, Pacific month boundary and currency', () => {
  for (const patch of [
    { costIntervalStart: '2026-07-01T08:00:00Z' },
    { costIntervalStart: 'invalid' },
    { budgetAmount: 0 },
    { currencyCode: 'EUR' },
    { budgetAmountType: 'LAST_MONTH_COST' },
    { costAmount: '2.40' }
  ])
    assert.equal(update({}, patch), null)
  for (const patch of [
    { published: 'invalid' },
    { published: '2026-07-14T10:05:01Z' },
    { body: '{' },
    { body: 'x'.repeat(32769) },
    ...[{ budgetId: 'other' }, { billingAccountId: 'other' }, { schemaVersion: '2.0' }].map(
      (attributes) => ({
        attributes: { ...delivery.attributes, ...attributes }
      })
    )
  ])
    assert.equal(update(patch), null)
  assert.equal(
    connectionSchema.safeParse({ ...connection, subscription: 'https://example.invalid' }).success,
    false
  )
  assert.equal(connectionSchema.safeParse({ ...connection, project: 'bad/project' }).success, false)
})

test('expires at Pacific midnight, handles winter and refuses a republished prior period', () => {
  const view = (time, connected = true, error) =>
    presentBudget(settings, first, connected, error, time)
  assert.equal(view(now).status, 'ready')
  assert.equal(view(now, false, 'error').status, 'stale')
  assert.equal(view(Date.parse('2026-08-01T06:59:59Z')).status, 'stale')
  assert.equal(view(Date.parse('2026-08-01T07:00:00Z')).report, undefined)
  const newer = { published: '2026-12-01T09:00:00Z', received: Date.parse('2026-12-01T11:00:00Z') }
  const winter = update(newer, { costIntervalStart: '2026-12-01T08:00:00Z' })
  assert.equal(winter.report.interval, '2026-12-01T08:00:00Z')
  assert.deepEqual(
    applyDelivery(winter, connection, {
      ...delivery,
      ...newer,
      id: 'late',
      published: '2026-12-01T10:00:00Z'
    }).report,
    winter.report
  )
})

test('allowlists credentials, drops overridden endpoints, rejects executable sources and validates keys', () => {
  const parse = (c) => parseCredential(JSON.stringify(c))
  assert.deepEqual(
    parse({
      ...credential,
      token_uri: 'https://example.invalid',
      source_credentials: { ...credential.source_credentials, token_url: 'https://example.invalid' }
    }),
    credential
  )
  for (const bad of [
    { type: 'external_account', credential_source: { executable: { command: 'invalid' } } },
    { type: 'authorized_user' },
    { ...credential, service_account_impersonation_url: 'https://example.invalid' },
    { ...credential, source_credentials: { ...credential.source_credentials, client_id: 'other' } },
    { ...credential, extra: 'x'.repeat(65536) }
  ])
    assert.equal(parse(bad), null)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = {
    type: 'service_account',
    client_email: 'reader@test-project.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  }
  assert.deepEqual(parse({ ...account, universe_domain: 'example.invalid' }), account)
  assert.equal(parse({ ...account, private_key: '-----BEGIN PRIVATE KEY-----fixture' }), null)
})

test('prefers reconciled token totals and omits inconsistent totals or incomplete steps', () => {
  const step = {
    model: 'gemini-4-carbon:low',
    steps: [
      { chars: 0, used: 10000 },
      { chars: 4, used: 10001 }
    ]
  }
  assert.equal(estimate(step), 0.04002)
  assert.equal(
    estimate({
      ...step,
      totalTokens: 1100,
      inputTokens: 1000,
      outputTokens: 80,
      thoughtTokens: 20
    }),
    0.006
  )
  assert.equal(estimate({ ...step, steps: [...step.steps, { chars: 5, used: 0 }] }), undefined)
  assert.equal(estimate({ ...event, cachedReadTokens: 11000 }), undefined)
  assert.equal(estimate({ ...event, totalTokens: 999 }), undefined)
  assert.equal(estimate({ ...event, totalTokens: 11005, steps: step.steps }), undefined)
  assert.equal(estimate({ ...event, model: 'unknown' }), undefined)
  assert.equal(estimate(event), 0.0393)
  assert.equal(
    estimate({ ...event, inputTokens: 8000, outputTokens: 900, thoughtTokens: 100 }),
    0.0393
  )
  const pro = {
    model: 'gemini-3.1-pro-preview',
    inputTokens: 200000,
    outputTokens: 1,
    totalTokens: 200001
  }
  assert.equal(estimate(pro), 0.400012)
  assert.equal(estimate({ ...pro, inputTokens: 200001, totalTokens: 200002 }), 0.800022)
})

test('retains intervening activity without adding it to billing and deduplicates legacy IDs', () => {
  const before = recordActivity(
    emptyLedger(),
    [
      { ...event, id: 'early', at: now - 7200000 },
      event,
      { ...event, id: 'unknown', model: 'unpriced' }
    ],
    now
  )
  const ledger = applyDelivery(before, connection, delivery)
  const duplicate = recordActivity(
    ledger,
    [event, { ...event, id: 'late', at: now - 7200000 }],
    now
  )
  const view = presentBudget(settings, duplicate, true, undefined, now)
  assert.deepEqual(duplicate.activity, [
    { id: event.id, at: now, estimateUsd: 0.0393 },
    { id: 'unknown', at: now }
  ])
  assert.equal(view.estimatedUsd, 0.0393)
  assert.equal(view.turns, 2)
  assert.equal(view.pricedTurns, 1)
  assert.equal(view.report.cost, 3.42)
  assert.equal(
    presentBudget({ enabled: true, connection }, duplicate, true, undefined, now).turns,
    undefined
  )
  const next = applyDelivery(ledger, connection, {
    ...delivery,
    id: 'next',
    published: new Date(now).toISOString()
  })
  assert.deepEqual(next.activity, [])
})

test('preserves a paged migration through an interrupted update and rejects lost or damaged pages', async () => {
  const storage = memory()
  const activity = Array.from({ length: 2401 }, (_, i) => ({
    id: i.toString().padStart(64, '0'),
    at: now,
    estimateUsd: 0.04
  }))
  await storage.set('budget', { version: 1, connection, ledger: first, pages: 3 })
  for (let i = 0; i < 3; i++)
    await storage.set('activity.0.' + i, activity.slice(i * 1000, (i + 1) * 1000))
  const old = await restore(storage)
  assert.deepEqual(old.ledger.activity, activity)
  const next = { ...old, ledger: { ...old.ledger, activity: activity.slice(1) } }
  await assert.rejects(
    save(
      {
        ...storage,
        set: async (key, value) => {
          if (key === 'budget') throw new Error('interrupted')
          await storage.set(key, value)
        }
      },
      next
    ),
    /interrupted/
  )
  assert.deepEqual((await restore(storage)).ledger.activity, activity)
  await save(storage, next)
  assert.deepEqual((await restore(storage)).ledger.activity, activity.slice(1))
  await storage.delete('activity.1.2')
  await assert.rejects(restore(storage), { name: 'ZodError' })
  await storage.set('budget', { version: 1, connection, ledger: { version: 2 } })
  await assert.rejects(restore(storage), { name: 'ZodError' })
})
