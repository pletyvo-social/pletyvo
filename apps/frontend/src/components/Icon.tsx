import { type IconName, icons, type IconShape } from '@pletyvo/core/icons'
import type { SVGProps } from 'react'

export type { IconName }

function Shape({ shape }: { shape: IconShape }) {
  if ('d' in shape) return <path {...shape} />
  return 'r' in shape ? <circle {...shape} /> : <rect {...shape} />
}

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
      {icons[name].map((shape, index) => (
        <Shape key={index} shape={shape} />
      ))}
    </svg>
  )
}
