import {
  decryptFile,
  deriveAccountKeys,
  encryptFile,
  generateFileKey,
  generateRootSecret,
  hybridSign,
  hybridVerify,
} from '@pletyvo/e2ee'

const RUNS = 15

/** How long the slow parts of the encryption take on this phone: the median of a few runs, in milliseconds. */
export async function measure(): Promise<Record<string, number>> {
  const keys = deriveAccountKeys(generateRootSecret())
  const message = crypto.getRandomValues(new Uint8Array(2048))
  const signature = hybridSign(keys, message)
  const fileKey = generateFileKey()
  const file = new Uint8Array(10 * 1024 * 1024)
  const sealed = await encryptFile(fileKey, file)

  const parts: Record<string, () => unknown> = {
    'making the keys of an account': () => deriveAccountKeys(generateRootSecret()),
    'signing a message': () => hybridSign(keys, message),
    'checking a signature': () => hybridVerify(keys.signing.publicKey, message, signature),
    'encrypting 10 MB': () => encryptFile(fileKey, file),
    'decrypting 10 MB': () => decryptFile(fileKey, sealed),
  }
  const medians: Record<string, number> = {}
  for (const [name, part] of Object.entries(parts)) {
    const times: number[] = []
    for (let run = 0; run < RUNS; run++) {
      const from = performance.now()
      await part()
      times.push(performance.now() - from)
    }
    medians[name] = Math.round(times.sort((a, b) => a - b)[RUNS >> 1])
  }
  return medians
}
