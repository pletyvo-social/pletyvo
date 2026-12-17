import type { ButtonHTMLAttributes, Ref } from 'react'
import { buttonClassName, type ButtonSize, type ButtonVariant } from './buttonClassName'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  ref?: Ref<HTMLButtonElement>
}

export function Button({ variant = 'primary', size = 'md', className, type = 'button', ...rest }: Props) {
  return <button type={type} className={buttonClassName(variant, size, className)} {...rest} />
}
