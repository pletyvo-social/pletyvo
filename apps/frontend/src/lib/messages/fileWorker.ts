import { encryptFileStream } from '@pletyvo/e2ee'

/*
 * Encrypts a large file off the page's thread, a chunk at a time, and
 * hands back the ciphertext. The key comes with the request and stays in
 * this browser.
 */

type Request = { file: Blob; key: Uint8Array }

const scope = self as unknown as {
  onmessage: ((event: { data: Request }) => void) | null
  postMessage: (message: unknown) => void
}

scope.onmessage = async ({ data }) => {
  try {
    const blob = await new Response(data.file.stream().pipeThrough(encryptFileStream(data.key))).blob()
    scope.postMessage({ blob })
  } catch (error) {
    scope.postMessage({ error: (error as { code?: string }).code ?? 'failed' })
  }
}
