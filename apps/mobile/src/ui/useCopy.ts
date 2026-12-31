import { setStringAsync } from 'expo-clipboard'
import { useEffect, useState } from 'react'

/** Copies a text, and knows for a moment that it did: iPhones don't say so themselves. */
export function useCopy() {
  const [copied, setCopied] = useState<'no' | 'done' | 'failed'>('no')
  useEffect(() => {
    if (copied !== 'done') return
    const timer = setTimeout(() => setCopied('no'), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy(text: string) {
    try {
      await setStringAsync(text)
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }
  return { copied, copy: (text: string) => void copy(text) }
}
