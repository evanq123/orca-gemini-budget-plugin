import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { BudgetService } from '../src/service.mjs'
import { connection, credential, now, delivery, event, memory } from './fixtures.mjs'
import activate, { deactivate } from '../dist/worker.mjs'

const connect = { action: 'connect', connection, credential: JSON.stringify(credential) }
const item = {
  ackId: 'ack-1',
  message: {
    messageId: delivery.id,
    attributes: delivery.attributes,
    data: Buffer.from(delivery.body),
    publishTime: { seconds: '1784019600', nanos: 1 }
  }
}

function harness(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const storage = memory()
  const secrets = memory()
  const saved = { enabled: true, trackActivity: false }
  const data = {
    storage,
    secrets,
    saved,
    keyring: true,
    views: [],
    posts: [],
    reads: [],
    revision: 0,
    events: [],
    clients: []
  }
  let changed, handle
  const orca = {
    storage,
    secrets,
    settings: {
      get: async () => ({ ...saved }),
      set: async (key, value) => {
        saved[key] = value
        changed?.({ key })
      },
      onDidChange: (fn) => {
        changed = fn
        return {
          dispose() {
            changed = undefined
          }
        }
      }
    },
    panels: {
      handle(name, fn) {
        handle = fn
        return {
          dispose() {
            handle = undefined
          }
        }
      },
      post(name, payload) {
        data.posts.push(payload)
      }
    },
    host: {
      call: async (method, params) => {
        switch (method) {
          case 'secrets.protection':
            return { status: data.keyring ? 'os-keyring' : 'unavailable' }
          case 'usage.publishBudget':
            data.views.push(params)
            return { ok: true }
          case 'usage.readActivity':
            data.reads.push({ ...params, status: data.views.at(-1)?.status })
            return {
              revision: data.revision,
              cursor: params.after + data.events.length,
              events: data.events.splice(0)
            }
          default:
            throw new Error('Unexpected host method')
        }
      }
    }
  }
  const factory = () => {
    const client = {
      acks: [],
      testIamPermissions: async () => [{ permissions: ['pubsub.subscriptions.consume'] }],
      pull: () => {
        client.pending = Promise.withResolvers()
        return client.pending.promise
      },
      acknowledge: async ({ ackIds }) => {
        client.acks.push({ ackIds, stored: await storage.get('budget') })
        return [{}]
      },
      close: async () => {
        client.closed = true
      }
    }
    data.clients.push(client)
    return client
  }
  data.orca = orca
  data.request = async (input) => handle(input, { signal: new AbortController().signal })
  data.tick = async (n) => {
    t.mock.timers.tick(n)
    await flush()
  }
  data.restart = async () => {
    await data.service?.close()
    data.service = new BudgetService(orca, factory)
    await data.service.start()
    await flush()
  }
  t.after(async () => data.service?.close())
  return data
}

test('refuses an unprotected vault, strips extra credential fields and never publishes connection details', async (t) => {
  const h = harness(t)
  await h.restart()
  h.keyring = false
  assert.ok((await h.request(connect)).actionError)
  assert.equal(h.secrets.values.size, 0)
  assert.equal(h.storage.values.size, 0)
  h.keyring = true
  const result = await h.request({
    ...connect,
    credential: JSON.stringify({ ...credential, token_uri: 'https://example.invalid' })
  })
  assert.equal(result.view.status, 'connecting')
  await flush()
  assert.deepEqual(JSON.parse(await h.secrets.get('subscriber')), credential)
  assert.doesNotMatch(
    JSON.stringify([h.posts, result, await h.storage.get('budget')]),
    /fixture-only|refresh_token|client_secret/
  )
  assert.deepEqual(h.views.at(-1), { provider: 'gemini', status: 'waiting' })
  assert.equal(h.reads.length, 0)
  const oldSet = h.storage.set
  h.storage.set = async () => {
    throw new Error('fixture-only')
  }
  const replacement = await h.request({
    ...connect,
    connection: { ...connection, budgetId: 'other' }
  })
  assert.ok(replacement.actionError)
  assert.equal(replacement.connection.budgetId, 'demo')
  assert.equal(await h.secrets.get('subscriber-next'), null)
  h.storage.set = oldSet
  await h.request({ ...connect, connection: { ...connection, budgetId: 'other' } })
  assert.equal(await h.secrets.get('subscriber'), null)
  assert.deepEqual(JSON.parse(await h.secrets.get('subscriber-next')), credential)
  await h.restart()
  assert.equal((await h.request({ action: 'get' })).connection.budgetId, 'other')
})

test('commits before ack, reopens the ledger on restart and fences paused or disconnected pulls', async (t) => {
  const h = harness(t)
  await h.restart()
  await h.request(connect)
  await flush()
  const [client] = h.clients
  client.pending.resolve([{ receivedMessages: [item] }])
  await flush()
  assert.equal(client.acks[0].stored.ledger.report.cost, 3.42)
  assert.deepEqual(client.acks[0].ackIds, ['ack-1'])
  assert.equal(h.views.at(-1).status, 'ready')
  assert.doesNotMatch(JSON.stringify(h.views), /connection|quota|test-project|fixture-only/)
  await h.restart()
  assert.equal(client.closed, true)
  assert.equal(h.views.at(-2).status, 'stale')
  assert.equal(h.views.at(-1).report.cost, 3.42)
  const next = h.clients.at(-1)
  await h.request({ action: 'disable' })
  next.pending.resolve([{ receivedMessages: [item] }])
  await flush()
  assert.deepEqual(next.acks, [])
  assert.deepEqual(h.views.at(-1), { provider: 'gemini', status: 'off' })
  assert.equal((await h.storage.get('budget')).ledger.repeat, false)
  await h.restart()
  assert.equal((await h.request({ action: 'get' })).enabled, false)
  await h.request({ action: 'enable' })
  await flush()
  assert.equal(h.views.at(-1).status, 'ready')
  await h.request({ action: 'disconnect' })
  assert.equal(h.secrets.values.size, 0)
  assert.equal(h.storage.values.size, 0)
  assert.equal(h.views.at(-1).status, 'off')
})

test('never acknowledges an uncommitted delivery, automatically retries and handles malformed batches safely', async (t) => {
  const h = harness(t)
  await h.restart()
  await h.request(connect)
  await flush()
  const [first] = h.clients
  const write = h.storage.set
  h.storage.set = async () => {
    throw new Error('fixture-only')
  }
  first.pending.resolve([{ receivedMessages: [item] }])
  await flush()
  assert.deepEqual(first.acks, [])
  assert.equal(first.closed, true)
  assert.equal(h.views.at(-1).status, 'error')
  assert.doesNotMatch(JSON.stringify(h.posts), /fixture-only/)
  h.storage.set = write
  await h.tick(3000)
  const second = h.clients.at(-1)
  second.pending.resolve([
    {
      receivedMessages: [
        item,
        { ackId: 'bad', message: { ...item.message, data: Buffer.from([255]) } }
      ]
    }
  ])
  await flush()
  assert.deepEqual(second.acks[0].ackIds, ['ack-1', 'bad'])
  assert.equal(h.views.at(-1).report.cost, 3.42)
  await h.request({ action: 'retry' })
  await flush()
  assert.equal(second.closed, true)
  assert.equal(h.views.at(-1).status, 'ready')
})

test('only polls on opt-in after publication, commits the cursor with the ledger, and revokes consent on revision change', async (t) => {
  const h = harness(t)
  await h.restart()
  await h.request(connect)
  await flush()
  h.clients[0].pending.resolve([{ receivedMessages: [item] }])
  await flush()
  await h.tick(45000)
  assert.deepEqual(h.reads, [])
  h.events.push(event, event)
  await h.orca.settings.set('trackActivity', true)
  await flush()
  assert.deepEqual(h.reads, [{ provider: 'gemini', after: 0, status: 'ready' }])
  assert.equal(h.views.at(-1).estimatedUsd, 0.0393)
  assert.equal(h.views.at(-1).turns, 1)
  assert.deepEqual((await h.storage.get('budget')).ledger.activity, [
    { id: event.id, at: now, estimateUsd: 0.0393 }
  ])
  await h.tick(15000)
  assert.equal(h.reads.at(-1).after, 2)
  await h.restart()
  assert.equal(h.reads.at(-1).after, 0)
  assert.equal(h.views.at(-1).estimatedUsd, 0.0393)
  h.revision = 1
  h.events.push({ ...event, id: 'unexpected' })
  await h.tick(15000)
  assert.equal(h.saved.trackActivity, false)
  assert.equal(h.views.at(-2).status, 'off')
  assert.equal(h.views.at(-1).turns, undefined)
  assert.deepEqual((await h.storage.get('budget')).ledger.activity, [])
  const last = h.reads.length
  await h.tick(60000)
  assert.equal(h.reads.length, last)
})

test('packaged worker refuses a damaged ledger without opening the SDK or replacing private data', async (t) => {
  const h = harness(t)
  await h.storage.set('budget', { version: 2 })
  await activate(h.orca)
  try {
    const result = await h.request(connect)
    assert.ok(result.actionError)
    assert.equal(result.damaged, true)
    assert.deepEqual(await h.storage.get('budget'), { version: 2 })
    assert.equal(h.secrets.values.size, 0)
    await h.request({ action: 'disconnect' })
    assert.equal(await h.storage.get('budget'), null)
  } finally {
    await deactivate()
  }
})
