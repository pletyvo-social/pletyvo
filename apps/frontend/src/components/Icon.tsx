import type { SVGProps } from 'react'

const paths = {
  feed: <path d="M4 6h16M4 12h16M4 18h10" />,
  groups: (
    <>
      <circle cx="9" cy="9" r="3" />
      <circle cx="17" cy="10" r="2.5" />
      <path d="M3 19c1-3 3.5-4.5 6-4.5s5 1.5 6 4.5M15 15c2.5 0 4.5 1.2 5.5 3.5" />
    </>
  ),
  friends: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 19.5c.9-3.6 3.4-5.5 6.5-5.5s5.6 1.9 6.5 5.5M15 4.8a3.5 3.5 0 0 1 0 6.4M17.5 14.4c2 .7 3.4 2.4 4 5.1" />
    </>
  ),
  messages: <path d="M4 5h16v11H9l-5 4z" />,
  bell: <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />,
  bellOff: <path d="M6 16v-5a6 6 0 0 1 9.5-4.9M18 11v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0M4 3l16 18" />,
  me: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-4-4" />
    </>
  ),
  heart: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />,
  smile: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 14.5q3.5 3 7 0M9.5 9.5v.5M14.5 9.5v.5" />
    </>
  ),
  comment: <path d="M5 5h14v10H10l-5 4z" />,
  pin: <path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" />,
  send: <path d="M4 12l16-8-6 16-3-7zM11 13l9-9" />,
  share: <path d="M14 5l6 6-6 6M20 11H9a5 5 0 0 0-5 5v3" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M4 12h16M12 4c2.5 2.5 3.5 5 3.5 8s-1 5.5-3.5 8c-2.5-2.5-3.5-5-3.5-8s1-5.5 3.5-8z" />
    </>
  ),
  shield: <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v5M12 16h.01" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M4 4l16 16M10 6c.6-.1 1.3-.5 2-.5 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.3 7.6A17 17 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M20.5 16l-5-5-8.5 8" />
    </>
  ),
  play: <path d="M8 5.5v13l11-6.5z" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  video: (
    <>
      <rect x="3" y="6.5" width="12.5" height="11" rx="2.5" />
      <path d="M15.5 11l5.5-3.5v9L15.5 13" />
    </>
  ),
  /* The same camera, in the round frame of what it records. */
  roundVideo: (
    <>
      <circle cx="12" cy="12" r="9.2" />
      <rect x="6.6" y="9" width="6.6" height="6" rx="1.6" />
      <path d="M13.2 11.4l3.8-2.2v5.6l-3.8-2.2" />
    </>
  ),
  soundOff: <path d="M4 9.5v5h3.5L12 18V6L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" />,
  switchCamera: <path d="M4.5 10.5A8 8 0 0 1 19 8.5M19.5 4.5v4h-4M19.5 13.5A8 8 0 0 1 5 15.5M4.5 19.5v-4h4" />,
  again: <path d="M5 12a7 7 0 1 0 2.2-5.1M4.5 4.5v4h4" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  more: (
    <>
      <circle cx="5.5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="18.5" cy="12" r="1" />
    </>
  ),
  trash: <path d="M4.5 7h15M10 4h4M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" />,
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  signOut: <path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" />,
  chevronLeft: <path d="M15 5l-7 7 7 7" />,
  chevronRight: <path d="M9 5l7 7-7 7" />,
  chevronDown: <path d="M5 9l7 7 7-7" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  pencil: <path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-4-4L4 16zM14 6l4 4" />,
  userPlus: (
    <>
      <circle cx="10" cy="8" r="4" />
      <path d="M3 20c1.4-3.8 4-5.6 7-5.6s5.6 1.8 7 5.6M18 6v6M15 9h6" />
    </>
  ),
  userMinus: (
    <>
      <circle cx="10" cy="8" r="4" />
      <path d="M3 20c1.4-3.8 4-5.6 7-5.6s5.6 1.8 7 5.6M15 9h6" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M17 6l3 3M15 8l2 2" />
    </>
  ),
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5H5V6h5" />,
  link: (
    <path d="M10.5 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M13.5 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" />
  ),
  repost: <path d="M16 3.5L19.5 7 16 10.5M4.5 11.5V10a3 3 0 0 1 3-3h12M8 20.5L4.5 17 8 13.5M19.5 12.5V14a3 3 0 0 1-3 3h-12" />,
}

export type IconName = keyof typeof paths

type Props = SVGProps<SVGSVGElement> & { name: IconName; size?: number; filled?: boolean }

/** Stroke icons drawn in the current text colour. Decorative by default. */
export function Icon({ name, size = 22, filled = false, ...rest }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths[name]}
    </svg>
  )
}
