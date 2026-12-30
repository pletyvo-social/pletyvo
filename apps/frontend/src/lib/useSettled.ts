import { useEffect, useState } from 'react'

/** `value` once it has stayed the same for `delay` ms, and the one before until then: for searching as someone types. */
export function useSettled<T>(value: T, delay: number, initial: T): T {
  const [settled, setSettled] = useState(initial)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}
