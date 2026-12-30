import { aloneHere } from '@pletyvo/api-client/platform'
import type { DeviceRoot, RootStore } from '@pletyvo/core/messages/platform'
import { fromBase64Url, toBase64Url } from '@pletyvo/e2ee'
import { secret } from './secrets'

/** The root secret of each account's private messages, by the account's actor URI. All are one secret of the phone's. */
type Kept = Record<string, { keyVersion: number; root: string; recoveryConfirmed: boolean }>

const kept = secret<Kept>('messageKeys')
const inTurn = aloneHere()

/** Writes what `next` makes of the kept roots: one change after another, so none is lost. Null changes nothing. */
const change = (next: (all: Kept) => Kept | null) =>
  inTurn('messageKeys', async () => {
    const changed = next((await kept.read()) ?? {})
    if (changed) await kept.write(Object.keys(changed).length > 0 ? changed : null)
  })

/** Keeps those of the accounts that `stays` names. */
const keepOnly = (stays: (actor: string) => boolean) =>
  change((all) => {
    const left = Object.entries(all).filter(([actor]) => stays(actor))
    return left.length < Object.keys(all).length ? Object.fromEntries(left) : null
  })

export const roots: RootStore = {
  read: async (actor): Promise<DeviceRoot | null> => {
    const found = (await kept.read())?.[actor]
    return found ? { ...found, actor, root: fromBase64Url(found.root) } : null
  },
  write: ({ actor, keyVersion, root, recoveryConfirmed }) =>
    change((all) => ({ ...all, [actor]: { keyVersion, root: toBase64Url(root), recoveryConfirmed } })),
  confirm: (actor, keyVersion, recoveryConfirmed) =>
    change((all) => (all[actor]?.keyVersion === keyVersion ? { ...all, [actor]: { ...all[actor], recoveryConfirmed } } : null)),
  remove: (actor) => keepOnly((each) => each !== actor),
  removeOthers: (actor) => keepOnly((each) => each === actor),
  removeAll: () => inTurn('messageKeys', () => kept.write(null)),
}
