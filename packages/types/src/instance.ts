/** `GET /api/v1/instance`, as the backend serves it. */
export type InstanceResponse = {
  name: string
  domain: string
  registrationOpen: boolean
  captcha: { provider: 'hcaptcha'; siteKey: string } | null
  /** The VAPID key for Web Push; null with push off on the server. */
  push: { publicKey: string } | null
  video: VideoLimits
  rules: string[]
}

/** The largest and the longest video a post takes. */
export type VideoLimits = { maxBytes: number; maxSeconds: number }
