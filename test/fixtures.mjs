export const connection = {
  project: 'test-project',
  subscription: 'projects/test-project/subscriptions/notifications',
  billingAccount: 'AAAAAA-BBBBBB-CCCCCC',
  budgetId: 'demo',
  trackActivity: false
}
export const credential = {
  type: 'impersonated_service_account',
  service_account_impersonation_url:
    'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/reader@test-project.iam.gserviceaccount.com:generateAccessToken',
  source_credentials: {
    type: 'authorized_user',
    client_id: 'fixture.apps.googleusercontent.com',
    client_secret: 'fixture-only',
    refresh_token: 'fixture-only'
  }
}
export const now = Date.parse('2026-07-14T10:00:00Z')
export const body = {
  costIntervalStart: '2026-07-01T07:00:00Z',
  costAmount: 3.42,
  budgetAmount: 15,
  currencyCode: 'USD',
  budgetAmountType: 'SPECIFIED_AMOUNT'
}
export const delivery = {
  id: 'one',
  received: now,
  published: '2026-07-14T09:00:00.000000001Z',
  attributes: {
    schemaVersion: '1.0',
    billingAccountId: connection.billingAccount,
    budgetId: connection.budgetId
  },
  body: JSON.stringify(body)
}
export const event = {
  id: 'a'.repeat(64),
  at: now,
  model: 'gemini-4-neon-high',
  totalTokens: 11000,
  inputTokens: 10000,
  outputTokens: 1000,
  cachedReadTokens: 2000
}

export function memory() {
  const values = new Map()
  return {
    values,
    get: async (key) => structuredClone(values.get(key) ?? null),
    set: async (key, value) => {
      if (Buffer.byteLength(JSON.stringify(value)) > 256 * 1024) throw new Error('Oversize')
      values.set(key, structuredClone(value))
    },
    keys: async () => Array.from(values.keys()),
    delete: async (key) => {
      values.delete(key)
    }
  }
}
