import { NavigationContext } from 'expo-router/react-navigation'
import { use, useCallback } from 'react'
import { type Find, leadReader } from './reader'
import { InSheet } from './Text'

/** `leadReader()` for a page or a sheet. Whoever has gone on to another page by then stays there, and only hears what has come of it. */
export function useLead(): (to: Find | null, said?: string) => void {
  const page = use(NavigationContext)
  const inSheet = use(InSheet)
  return useCallback(
    (to, said) => {
      const here = page?.isFocused() ?? true
      if (here || said) leadReader(here ? to : null, said, inSheet)
    },
    [page, inSheet],
  )
}
