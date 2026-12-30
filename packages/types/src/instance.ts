/** `GET /api/v1/instance`, as the backend serves it. */
export type InstanceResponse = {
  name: string
  domain: string
  /** How much of the API the server has; servers from before the phone app leave it out. */
  apiLevel?: number
  registrationOpen: boolean
  captcha: { provider: 'hcaptcha'; siteKey: string } | null
  /** The VAPID key for Web Push and the phone app's pushes; null with push off on the server. */
  push: { publicKey: string } | null
  video: VideoLimits
  rules: string[]
}

/** The largest and the longest video a post takes. */
export type VideoLimits = { maxBytes: number; maxSeconds: number }
