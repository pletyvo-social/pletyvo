/**
 * Does this once the phone has what has just been rendered: two frames later.
 * The next frame may have begun before an Android was told of it.
 */
export function onceDrawn(act: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(act)
  })
  return () => cancelAnimationFrame(frame)
}
