import { generateKeyPair } from 'node:crypto';
import type { KeyAlgorithm } from './actor-key.entity.js';

export interface KeyPairPem {
  algorithm: KeyAlgorithm;
  publicKeyPem: string;
  privateKeyPem: string;
}

const encoding = {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
} as const;

/**
 * A new local actor's key pairs: RSA-2048 and Ed25519. Generated on the
 * libuv thread pool, so the event loop isn't blocked; call it before opening
 * a transaction.
 */
export function generateActorKeys(): Promise<KeyPairPem[]> {
  return Promise.all([generate('rsa'), generate('ed25519')]);
}

function generate(algorithm: KeyAlgorithm): Promise<KeyPairPem> {
  return new Promise((resolve, reject) => {
    const done = (
      error: Error | null,
      publicKeyPem: string,
      privateKeyPem: string,
    ) =>
      error
        ? reject(error)
        : resolve({ algorithm, publicKeyPem, privateKeyPem });
    if (algorithm === 'rsa') {
      generateKeyPair(
        'rsa',
        { modulusLength: 2048, publicExponent: 0x10001, ...encoding },
        done,
      );
    } else {
      generateKeyPair('ed25519', encoding, done);
    }
  });
}
