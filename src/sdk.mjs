import { SubscriberClient } from '@google-cloud/pubsub/build/src/v1/subscriber_client.js'

export function createSubscriber(subscription, credentials, signal) {
  const api = new SubscriberClient({
    projectId: subscription.split('/')[1],
    credentials,
    universeDomain: 'googleapis.com',
    apiEndpoint: 'pubsub.googleapis.com',
    fallback: true
  })
  // Closing a GAX REST stub alone does not cancel an outstanding pull.
  const fetch = api.auth.fetch.bind(api.auth)
  api.auth.fetch = (url, init) =>
    fetch(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
    })
  return api
}
