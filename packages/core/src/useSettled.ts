import { useEffect, useState } from 'react'

/**
 * `value` once it has stayed the same for `delay` ms, null until then and as
 * soon as it changes: for searching as someone types, where an answer about
 * what was typed before is not wanted any more.
 */
export function useSettled<T>(value: T, delay: number): T | null {
  const [settled, setSettled] = useState<{ value: T } | null>(null)
  const still = settled !== null && Object.is(settled.value, value)
  // Changed back at once, it waits anew.
  if (settled && !still) setSettled(null)
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ value }), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return still ? value : null
}
