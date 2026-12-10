import { instance, type InstanceInfo } from '../mocks/data'

/**
 * Server info for the sign-in and sign-up pages. Mocked for now; swap the
 * body for a fetch once the backend exposes it.
 *
 * In development `?registration=closed` (or `open`) overrides the mock, so
 * both states of the sign-up page can be checked without editing code.
 */
export function useInstance(): InstanceInfo {
  if (import.meta.env.DEV) {
    const flag = new URLSearchParams(window.location.search).get('registration')
    if (flag === 'closed' || flag === 'open') return { ...instance, registrationOpen: flag === 'open' }
  }
  return instance
}

/** Where this server's rules are shown. */
export const RULES_PATH = '/rules'
