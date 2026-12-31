import { api } from '@pletyvo/api-client/api'
import { secret } from './secrets'

/** This phone's address for notifications, as its server knows it. */
const push = secret<{ endpoint: string }>('push')

/** Takes the address back from the server, while there is still a sign-in to do it with. */
export async function disablePush(): Promise<void> {
  const kept = await push.read()
  if (!kept) return
  await api<void>('/auth/app/push-subscription', { method: 'DELETE', body: { endpoint: kept.endpoint } })
  await push.write(null)
}
