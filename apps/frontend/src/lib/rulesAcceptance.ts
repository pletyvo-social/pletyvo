import { createContext } from 'react'

/**
 * How the sign-up form lets the links to the rules outside it accept them
 * too: it hands over what ticks its box, and null while there is nothing to
 * accept. AuthLayout provides it.
 */
export const OfferAcceptContext = createContext<(accept: (() => void) | null) => void>(() => undefined)
