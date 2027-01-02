import { useState } from 'react'

/** What a sheet of the page is about: it stays that while the sheet slides away, so that its words don't change by then. */
export function useAbout<T>() {
  const [about, setAbout] = useState<T | null>(null)
  const [open, setOpen] = useState(false)
  return {
    about,
    open,
    setOpen,
    openFor(next: T) {
      setAbout(() => next)
      setOpen(true)
    },
  }
}
