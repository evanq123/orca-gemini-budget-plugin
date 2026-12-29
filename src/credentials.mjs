import { z } from 'zod'
import { createPrivateKey } from 'node:crypto'

const secret = z.string().min(1).max(16384)
export const credentialSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('service_account'),
    client_email: z.string().email().endsWith('.iam.gserviceaccount.com'),
    private_key: secret
      .regex(
        /^-----BEGIN PRIVATE KEY-----\r?\n[a-zA-Z0-9+/=\r\n]+-----END PRIVATE KEY-----(?:\r?\n)?$/
      )
      .refine((key) => {
        try {
          return createPrivateKey(key).asymmetricKeyType === 'rsa'
        } catch {
          return false
        }
      })
  }),
  z.object({
    type: z.literal('impersonated_service_account'),
    service_account_impersonation_url: z
      .string()
      .max(256)
      .regex(
        /^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com:generateAccessToken$/
      ),
    source_credentials: z.object({
      type: z.literal('authorized_user'),
      client_id: secret.endsWith('.apps.googleusercontent.com'),
      client_secret: secret,
      refresh_token: secret
    })
  })
])

export function parseCredential(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536) return null
  try {
    return credentialSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

export async function protectedVault(orca) {
  const protection = await orca.host.call('secrets.protection', {})
  if (protection.status !== 'os-keyring') throw new Error('OS keyring unavailable')
  return orca.secrets
}
