import decoderUrl from 'heic-to/csp?url'

/**
 * Decodes a HEIC picture with libheif (WebAssembly, in a worker of its own),
 * for browsers that can't. The decoder is megabytes, so it is served as a
 * file of its own, loaded the first time it is needed. By its address, not
 * `import('heic-to')`: Vite reports a failed import as `vite:preloadError`,
 * which reloads the page (lib/appUpdate.ts) and would lose the draft.
 */
export async function decodeHeic(file: Blob): Promise<ImageBitmap> {
  const { heicTo } = (await import(/* @vite-ignore */ decoderUrl)) as typeof import('heic-to/csp')
  return heicTo({ blob: file, type: 'bitmap' })
}
