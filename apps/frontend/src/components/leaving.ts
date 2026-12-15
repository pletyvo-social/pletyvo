import type { MouseEvent } from 'react'

/** Props for a link that leaves the form: while it saves, leaving would not stop the save, so the link does nothing. */
export function leaving(busy: boolean) {
  return {
    'aria-disabled': busy || undefined,
    tabIndex: busy ? -1 : undefined,
    onClick: (e: MouseEvent) => {
      if (busy) e.preventDefault()
    },
  }
}
