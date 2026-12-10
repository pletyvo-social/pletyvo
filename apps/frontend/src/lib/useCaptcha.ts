import type HCaptcha from '@hcaptcha/react-hcaptcha'
import { useRef, useState } from 'react'

/**
 * The widget's token for one form. Tokens are single-use: `reset()` after
 * every attempt the server saw, so the next one gets a fresh token.
 */
export function useCaptcha() {
  const ref = useRef<HCaptcha>(null)
  const [token, setToken] = useState<string | null>(null)
  function reset() {
    ref.current?.resetCaptcha()
    setToken(null)
  }
  return { ref, token, setToken, reset }
}
