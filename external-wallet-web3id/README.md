# External Wallet to Derived Concordium Web3 ID (CIS-4) Example

This example demonstrates a **Derived ZKP-Enabled Concordium Web3 ID Credential** issued from verified external wallet evidence (such as an **EUDI PID SD-JWT VC** in the EU or a **Google Wallet mDL** in the US), anchored for revocation/status in a **CIS-4 Credential Registry**, and verified by a completely independent verifier.

## Why This Matters

- Enables users with an existing EUDI Wallet or Google Wallet mDL to obtain a reusable, selectively disclosable Concordium Web3 ID credential **without waiting on production DTS native IDP integration** and with **zero per-presentation callbacks** to the origin wallet issuer.
- Keeps raw identity payloads off-chain; credential identifiers are freshly generated random handles (never derived from government document numbers or proof hashes).
- Clearly documents the authority boundary: a derived Web3 ID credential satisfies Concordium ZKP eligibility/access checks immediately, whereas native Concordium account ownership and CIS-8004 Agent Registry minting remain separate native-account operations.

## Architecture

- [`src/issuer.mjs`](./src/issuer.mjs): Validates origin wallet profile + holder proof of possession, commits to selectively disclosable attributes (`dob`, `nationality`, `countryOfResidence`, `assuranceLevel`), signs the Web3 ID credential, and registers it in a CIS-4 status registry (`LocalCis4Registry` for standalone tests; swap with `CIS4Contract` from `@concordium/web-sdk` on Testnet/Localnet).
- [`src/verifier.mjs`](./src/verifier.mjs): **Independent of `issuer.mjs`**. Verifies issuer signature, validity window, live CIS-4 active status, holder proof of possession, single-use challenge nonce/audience binding, and requested predicates (`minAge`, `inSet`).
- [`test/web3id.test.mjs`](./test/web3id.test.mjs): Standalone Node.js test suite covering EUDI PID, Google Wallet mDL, CIS-4 revocation, expiry, wrong-holder rejection, challenge replay rejection, and key-rotation reissuance.

## Running the Example Tests

Requires Node.js >= 20 (zero external dependencies):

```bash
node --test external-wallet-web3id/test/web3id.test.mjs
```
