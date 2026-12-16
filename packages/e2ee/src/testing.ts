// Helpers for the tests of this package. Not exported from index.ts.

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

export function unhex(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** A copy of `bytes` with one bit of the byte at `index` changed. */
export function flip(bytes: Uint8Array, index: number): Uint8Array {
  const copy = bytes.slice();
  copy[index] ^= 0x01;
  return copy;
}

/** `from`, `from + 1`, ... as `length` bytes (wrapping at 256). */
export function counting(length: number, from = 0, step = 1): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => (from + i * step) & 0xff);
}

/** The code of the E2eeError `run` throws, or rejects with; null if none. */
export async function codeOf(run: () => unknown): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return (
      (error as { code?: string }).code ?? `not an E2eeError: ${String(error)}`
    );
  }
}
