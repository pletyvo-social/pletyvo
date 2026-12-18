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
  /**
   * Runs the widget now (an invisible one shows a challenge only when it
   * must) and resolves with a fresh token; rejects when it is closed.
   */
  async function execute(): Promise<string> {
    if (!ref.current) throw new Error('The captcha is not ready')
    const { response } = await ref.current.execute({ async: true })
    return response
  }
  return { ref, token, setToken, reset, execute }
}
