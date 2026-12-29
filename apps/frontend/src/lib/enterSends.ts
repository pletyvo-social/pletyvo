/** Enter sends on a keyboard; on touch screens it's a new line, and the button sends. */
export const enterSends = () => typeof matchMedia === 'undefined' || !matchMedia('(pointer: coarse)').matches
