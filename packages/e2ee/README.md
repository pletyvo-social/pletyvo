# @pletyvo/e2ee

End-to-end encryption for Pletyvo's private messages, as plain functions over bytes. No UI, no storage, no network: the same code runs in a browser and in Node.

- Key agreement: ML-KEM-768 together with X25519.
- Signatures: Ed25519 together with ML-DSA-65; both must verify.
- Everything else: HKDF-SHA-256 and AES-256-GCM (WebCrypto).

The design, and what it does and does not protect, is in [`docs/superpowers/specs/2026-12-16-e2ee-messages-design.md`](../../docs/superpowers/specs/2026-12-16-e2ee-messages-design.md).

```sh
pnpm --filter @pletyvo/e2ee test
pnpm --filter @pletyvo/e2ee typecheck
pnpm --filter @pletyvo/e2ee lint
```

`src/vectors.json` pins the byte formats. A stored vector is never regenerated: a test that stops matching one means the format changed, and messages already stored would no longer open.
