import { useId } from 'react'

/**
 * The picture of a banned person, in place of their avatar: an unravelled
 * ball of yarn with crossed-out eyes. Its colours are theme tokens
 * (`--color-yarn*`, on the avatar's `--color-neutral`), so it follows the
 * colour scheme. Fills its avatar; the avatar clips it to its shape.
 */
export function BannedAvatar() {
  // An id for the ball's clip path that is valid inside url(#...).
  const ball = `yarn-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true" focusable="false">
      <path
        d="M69 71C76 77 72 85 79 87C84 88 87 84 84 81"
        stroke="var(--color-yarn)"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
      <clipPath id={ball}>
        <circle cx="48" cy="51" r="29" />
      </clipPath>
      <circle cx="48" cy="51" r="29" fill="var(--color-yarn)" />
      <g
        clipPath={`url(#${ball})`}
        stroke="var(--color-text-muted)"
        strokeWidth="2.4"
        fill="none"
        opacity="0.5"
        strokeLinecap="round"
      >
        <path d="M22 44A26 26 0 0 1 46 25" />
        <path d="M27 42A21 21 0 0 1 44 30" />
        <path d="M32 40A16 16 0 0 1 42 35" />
        <path d="M74 58A26 26 0 0 1 56 76" />
        <path d="M69 58A21 21 0 0 1 55 71" />
      </g>
      <path
        d="M33.7 47.7L42.3 56.3M42.3 47.7L33.7 56.3M53.7 47.7L62.3 56.3M62.3 47.7L53.7 56.3"
        stroke="var(--color-yarn-eyes)"
        strokeWidth="3.6"
        strokeLinecap="round"
      />
      <ellipse cx="48" cy="66" rx="3.4" ry="2.8" fill="var(--color-yarn-mouth)" />
    </svg>
  )
}
