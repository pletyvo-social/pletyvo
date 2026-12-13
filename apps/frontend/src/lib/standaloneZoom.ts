/**
 * The installed app is a fixed-size app, not a page to pinch: no zoom there. An ordinary browser
 * tab keeps pinch zoom, which people rely on to read.
 *
 * Android honours `user-scalable=no` in the viewport; iOS ignores it in Safari and only partly in
 * a home-screen app, so the iOS-only `gesturestart` (pinch) is cancelled as well.
 */
export function lockZoomWhenInstalled(): void {
  const installed =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  if (!installed) return
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      'content',
      'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover',
    )
  document.addEventListener('gesturestart', (e) => e.preventDefault())
}
