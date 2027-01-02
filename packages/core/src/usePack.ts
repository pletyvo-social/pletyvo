import { api, errorText } from '@pletyvo/api-client/api'
import type { Pack } from '@pletyvo/types'
import { useState } from 'react'
import { useResource } from './useResource'

type Options = {
  /** The sticker it was opened from. */
  selected?: string
  /** The pack was collected, taken out of the collection or taken down: where it is listed, that is old now. */
  changed?: () => void
}

/** One sticker pack, read at `path`: `/sticker-packs/:id`, or `/stickers/:id` for the pack of a sticker someone sent. */
export function usePack(path: string, { selected, changed }: Options) {
  const { loaded, retry, update, refresh } = useResource<Pack>(path)
  const [picked, choose] = useState(selected)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pack = loaded.status === 'ready' ? loaded.data : null

  async function ask(url: string, options: { method: 'DELETE' | 'PUT'; body?: unknown }): Promise<boolean> {
    setError('')
    setBusy(true)
    try {
      await api(url, options)
      changed?.()
      return true
    } catch (failure) {
      setError(errorText(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  return {
    loaded,
    retry,
    /** The id of the sticker that is looked at, also in a pack that doesn't open. */
    picked,
    /** That sticker, as the pack has it. */
    chosen: pack?.stickers.find(({ id }) => id === picked),
    choose,
    busy,
    error,
    /** Forgets the error: what it was about isn't asked for any more. */
    quiet: () => setError(''),
    /** Adds the pack to one's collection, or takes it out: true once that is done. */
    async collect(): Promise<boolean> {
      if (!pack || busy) return false
      const inCollection = !pack.inCollection
      if (!(await ask(`/sticker-packs/${pack.id}/collection`, { method: inCollection ? 'PUT' : 'DELETE' }))) return false
      update((now) => ({ ...now, inCollection }))
      void refresh()
      return true
    },
    /** For an administrator: deletes the picked sticker, or the whole pack, for good. True once it is gone. */
    async takeDown(what: 'sticker' | 'pack', reason: string): Promise<boolean> {
      const id = what === 'sticker' ? picked : pack?.id
      if (!id || busy) return false
      return ask(what === 'sticker' ? `/admin/stickers/${id}` : `/admin/sticker-packs/${id}`, { method: 'DELETE', body: { reason } })
    },
  }
}
