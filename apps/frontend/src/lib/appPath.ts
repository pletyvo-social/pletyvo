/**
 * A path of this app (`/u/olena`), not an address elsewhere: `//host` and
 * `/\host` are read by browsers as another site. For paths that come
 * from the service worker or a pushed notification.
 */
export function isAppPath(path: string): boolean {
  return /^\/(?![/\\])/.test(path)
}
