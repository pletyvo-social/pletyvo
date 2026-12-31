import { hide, preventAutoHideAsync, setOptions } from 'expo-splash-screen'
import { useEffect } from 'react'

/** A server that is slow to answer doesn't leave the person before a bare picture for longer than this. */
const LONGEST_MS = 1000

void preventAutoHideAsync()
setOptions({ fade: true, duration: 200 })

/** The first page is there. */
export function useSplashOver(): void {
  useEffect(hide, [])
}

export function useSplashLimit(): void {
  useEffect(() => {
    const timer = setTimeout(hide, LONGEST_MS)
    return () => clearTimeout(timer)
  }, [])
}
