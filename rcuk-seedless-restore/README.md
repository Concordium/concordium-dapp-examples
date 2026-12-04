# rCuK Retained-Factor Seedless Restore Reference Example

> **Reference example only:** Demonstrates a seed-phrase-free local wallet restore flow using nested AES-256-GCM authenticated encryption, a user-held recovery kit, an independent trustee, and a minimal on-chain policy epoch commitment. Contains **no production secrets**, makes **no claim of official wallet import/export compatibility**, and requires an independent cryptographic review before handling real keys.

## Design Overview

- **Nested authenticated encryption (`K -> U -> T`)**:
  - A random archive key `K` encrypts the local wallet archive with AES-256-GCM.
  - The user's recovery kit key `U` (kept on user-controlled encrypted storage) wraps `K` into an inner envelope.
  - An independent trustee wraps the inner envelope under `T` so neither the trustee nor the backup store can decrypt the wallet archive without `U`, and `U` alone cannot unwrap the outer layer without trustee policy verification.
- **Minimal on-chain policy commitment**:
  - Tracks only an opaque random `recoveryHandle`, monotonic compare-and-set `policyEpoch`, `disabled` kill switch, and salted policy commitment (zero PII or ciphertext on-chain).
- **Separate capability reporting**:
  - Explicitly distinguishes restored account signing keys, identity-object availability, and on-chain old-device key revocation (`oldDeviceKeysRevokedOnChain: false` until rotated on-chain).

## Running the Tests

Requires Node.js >= 20 (zero external dependencies):

```bash
node --test rcuk-seedless-restore/test/rcuk.test.mjs
```
