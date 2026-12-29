import { setTimeout as wait } from 'node:timers/promises'

export function decodeDelivery(message, received) {
  const time = message?.publishTime
  if (!message?.messageId || !time?.seconds || !message.data || message.data.length > 43692)
    return null
  const nanos = time.nanos ?? 0
  if (!Number.isInteger(nanos) || nanos < 0 || nanos > 999999999) return null
  try {
    const bytes =
      typeof message.data === 'string' ? Buffer.from(message.data, 'base64') : message.data
    if (bytes.length > 32768) return null
    const seconds = new Date(Number(time.seconds) * 1000).toISOString().slice(0, 19)
    return {
      id: message.messageId,
      received,
      published: seconds + '.' + String(nanos).padStart(9, '0') + 'Z',
      attributes: message.attributes ?? {},
      body: new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
  } catch {
    return null
  }
}

export function subscriberError(error) {
  switch (error?.code) {
    case 7:
    case 16:
    case 401:
    case 403:
      return 'Check the subscriber credential, subscription path and Pub/Sub Subscriber role.'
    case 5:
    case 404:
      return 'Subscription not found. Check the full subscription path.'
    case 'storage':
      return 'Cannot save the billing report. Delivery will be retried.'
    default:
      return 'Pub/Sub connection interrupted. Retrying automatically.'
  }
}

async function bounded(call, signal, ms) {
  signal.throwIfAborted()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(ms)])
  let abort
  const cancel = new Promise((_, reject) => {
    abort = () => reject(deadline.reason)
    deadline.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([call, cancel])
  } finally {
    deadline.removeEventListener('abort', abort)
  }
}

export async function subscribe(api, subscription, signal, ready, receive) {
  const permission = 'pubsub.subscriptions.consume'
  const [access] = await bounded(
    api.testIamPermissions(
      { resource: subscription, permissions: [permission] },
      { timeout: 12000 }
    ),
    signal,
    25000
  )
  if (!access.permissions?.includes(permission))
    throw Object.assign(new Error('Cannot consume'), { code: 7 })
  signal.throwIfAborted()
  await ready()
  while (!signal.aborted) {
    const [response] = await bounded(
      api.pull({ subscription, maxMessages: 8 }, { timeout: 85000 }),
      signal,
      120000
    )
    signal.throwIfAborted()
    const received = Date.now()
    const batch = (response.receivedMessages ?? []).filter((item) => item.ackId)
    if (!batch.length) {
      await wait(1500, undefined, { signal })
      continue
    }
    // The subscription is dedicated. Drop malformed messages, but retry the whole batch on write failure.
    await receive(batch.map((item) => decodeDelivery(item.message, received)))
    signal.throwIfAborted()
    await bounded(
      api.acknowledge(
        { subscription, ackIds: batch.map((item) => item.ackId) },
        { timeout: 12000 }
      ),
      signal,
      25000
    )
  }
}
