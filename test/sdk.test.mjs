import test from 'node:test'
import assert from 'node:assert/strict'
import { createSubscriber } from '../dist/sdk.mjs'
import { decodeDelivery } from '../src/subscriber.mjs'
import { connection, credential, delivery, now } from './fixtures.mjs'

test('packaged SDK builds IAM, pull and ack requests and preserves Pub/Sub nanoseconds offline', async () => {
  const { subscription } = connection
  const controller = new AbortController()
  const api = createSubscriber(subscription, credential, controller.signal)
  const auth = await api.auth.getClient()
  const requests = []
  auth.fetch = async (url, options) => {
    const endpoint = new URL(url)
    assert.equal(endpoint.origin, 'https://pubsub.googleapis.com')
    requests.push([endpoint.pathname, JSON.parse(options.body)])
    if (endpoint.pathname.endsWith(':testIamPermissions'))
      return Response.json({ permissions: ['pubsub.subscriptions.consume'] })
    if (endpoint.pathname.endsWith(':pull'))
      return Response.json({
        receivedMessages: [
          {
            ackId: 'ack',
            message: {
              messageId: 'one',
              attributes: delivery.attributes,
              data: Buffer.from(delivery.body).toString('base64'),
              publishTime: delivery.published
            }
          }
        ]
      })
    return Response.json({})
  }
  try {
    await api.testIamPermissions({
      resource: subscription,
      permissions: ['pubsub.subscriptions.consume']
    })
    const [result] = await api.pull({ subscription, maxMessages: 8 })
    assert.deepEqual(decodeDelivery(result.receivedMessages[0].message, now), delivery)
    await api.acknowledge({ subscription, ackIds: ['ack'] })
    assert.deepEqual(requests, [
      [
        '/v1/projects/test-project/subscriptions/notifications:testIamPermissions',
        { permissions: ['pubsub.subscriptions.consume'] }
      ],
      ['/v1/projects/test-project/subscriptions/notifications:pull', { maxMessages: 8 }],
      ['/v1/projects/test-project/subscriptions/notifications:acknowledge', { ackIds: ['ack'] }]
    ])
  } finally {
    controller.abort()
    await api.close()
  }
})
