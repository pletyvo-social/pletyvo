import type { Platform as Handed } from '@pletyvo/api-client/platform'
import { Platform } from 'react-native'

/**
 * React Native counts each byte twice on Android (ProgressRequestBody.kt in
 * 0.89.1). Once it doesn't, device-tests/device.test.ts fails, and this can go.
 */
const countedTimes = () => (Platform.OS === 'android' ? 2 : 1)

/** Sends a form with a file, or the file alone (`asFile` in files.ts): the phone reads it from its disk as it goes. */
export const upload: Handed['upload'] = ({ method, url, headers, body, onProgress, signal }) =>
  new Promise((resolve, reject) => {
    const stopped = () => reject(new DOMException('The upload was stopped', 'AbortError'))
    if (signal?.aborted) return stopped()
    const request = new XMLHttpRequest()
    request.open(method, url)
    const named = new Headers(headers)
    // A browser says by itself what kind of file it sends. Android refuses to send one without.
    if (!(body instanceof FormData) && !named.has('Content-Type')) named.set('Content-Type', body.type || 'application/octet-stream')
    named.forEach((value, name) => request.setRequestHeader(name, value))
    request.upload.onprogress = ({ loaded, total, lengthComputable }) =>
      onProgress?.(loaded / countedTimes(), lengthComputable ? total : undefined)
    // A 204 with a body, even an empty one, is no Response.
    request.onload = () => resolve(new Response(request.status === 204 ? null : request.responseText, { status: request.status }))
    // React Native puts the reason where the answer would be.
    request.onerror = () => reject(new TypeError('The upload failed', { cause: request.responseText }))
    request.onabort = stopped
    signal?.addEventListener('abort', () => request.abort(), { once: true })
    request.send(body)
  })
