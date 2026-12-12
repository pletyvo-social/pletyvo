import { createContext, useContext } from 'react'
import { api } from './api'

/** `GET /api/v1/instance`, as the backend serves it. */
type InstanceResponse = {
  name: string
  domain: string
  registrationOpen: boolean
  captcha: { provider: 'hcaptcha'; siteKey: string } | null
  /** The VAPID key for Web Push; null with push off on the server. */
  push: { publicKey: string } | null
}

/** What this server says about itself before sign-in. */
export type InstanceInfo = {
  name: string
  /** INSTANCE_DOMAIN: handles are `@name@host`. */
  host: string
  /** The admin can close sign-ups for the whole server. */
  registrationOpen: boolean
  /** Set when sign-up and sign-in need an hCaptcha token. */
  captcha: InstanceResponse['captcha']
  /** Set when the server can push notifications to closed browsers. */
  pushKey: string | null
  // Not served by the backend yet: shown once it is.
  /** Optional note from the admin, shown when sign-ups are closed. Not translated. */
  registrationClosedMessage?: string
  /** Optional admin-written description of the server. Not translated. */
  description?: string
  userCount?: number
  /** Admin-written server rules, shown at /rules. Not translated. */
  rules: string[]
}

let request: Promise<InstanceInfo> | null = null

/** Fetched once per page load; a failure is forgotten, so a retry fetches again. */
export function loadInstance(): Promise<InstanceInfo> {
  request ??= api<InstanceResponse>('/instance', { auth: false }).then(
    ({ name, domain, registrationOpen, captcha, push }) => ({
      name,
      host: domain,
      registrationOpen,
      captcha,
      pushKey: push?.publicKey ?? null,
      rules: [],
    }),
    (error: unknown) => {
      request = null
      throw error
    },
  )
  return request
}

export const InstanceContext = createContext<InstanceInfo | null>(null)

/**
 * Server info for the signed-out pages, under `<InstanceGate>`.
 *
 * In development `?registration=closed` (or `open`) overrides the server's
 * answer, so both states of the sign-up page can be checked without
 * restarting the backend.
 */
export function useInstance(): InstanceInfo {
  const info = useContext(InstanceContext)
  if (!info) throw new Error('useInstance must be used inside <InstanceGate>')
  if (import.meta.env.DEV) {
    const flag = new URLSearchParams(window.location.search).get('registration')
    if (flag === 'closed' || flag === 'open') return { ...info, registrationOpen: flag === 'open' }
  }
  return info
}

/** Where this server's rules are shown. */
export const RULES_PATH = '/rules'
