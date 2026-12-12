/**
 * Waits for `promise` to settle, fulfilled or rejected, but no longer than
 * `ms`: for cleanup that mustn't hold up what comes after it. Never rejects.
 */
export function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    promise.then(done, done)
  })
}
