export type Sticker = { id: string; /** None of a pack on another server. */ packId: string | null; url: string; smallUrl: string; caption: string | null }

export type Pack = {
  id: string
  name: string
  owner: string
  visibility: 'public' | 'friends' | 'private' | 'members'
  mine: boolean
  canEdit: boolean
  inCollection: boolean
  available: boolean
  deleted: boolean
  stickers: Sticker[]
}

export type Packs = { limit: number; packs: Pack[] }
