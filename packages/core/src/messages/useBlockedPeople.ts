import type { Blocked } from '@pletyvo/types'
import { useList } from '../query/useList'
import { listBlocks } from './api'

/** How many people are read at a time. */
const PAGE = 20

/** The people the person blocked, newest first. */
export const useBlockedPeople = () =>
  useList<Blocked>(['blocked people'], {
    first: () => listBlocks(PAGE),
    next: (cursor) => listBlocks(PAGE, cursor),
    idOf: ({ actor }) => actor.id,
  })
