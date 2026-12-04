// SPDX-License-Identifier: MPL-2.0
// Independent Web3 ID Verifier for Derived ZKP-Enabled Credentials.
// Deliberately shares ZERO code or state with issuer.mjs: validates only against the
// trusted issuer public key and an independent CIS-4 status reader.

import crypto from 'node:crypto';

function sha256Hex(data) {
    return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function canonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
    }
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function computeAgeYears(dobYyyyMmDd, nowDate) {
    const clean = dobYyyyMmDd.replace(/-/g, '');
    const year = Number(clean.slice(0, 4));
    const month = Number(clean.slice(4, 6));
    const day = Number(clean.slice(6, 8));
    let age = nowDate.getUTCFullYear() - year;
    const mDiff = nowDate.getUTCMonth() + 1 - month;
    if (mDiff < 0 || (mDiff === 0 && nowDate.getUTCDate() < day)) {
        age -= 1;
    }
    return age;
}

/**
 * Holder-side helper producing a challenge-bound presentation proving only the
 * requested predicates (selective disclosure — never sending raw origin wallet payloads).
 */
export function buildHolderPresentation({ credential, holderPrivateOpenings, holderPrivateKey, challenge }) {
    const disclosedPredicates = {};
    for (const stmt of challenge.statements) {
        const opening = holderPrivateOpenings[stmt.attribute];
        if (!opening) {
            throw new Error(`Holder lacks attribute opening for ${stmt.attribute}`);
        }
        disclosedPredicates[stmt.attribute] = opening;
    }

    const presentationBody = {
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
        audience: challenge.audience,
        credId: credential.credId,
        credential,
        disclosedPredicates,
    };

    const holderSignature = crypto
        .sign(null, Buffer.from(canonicalJson(presentationBody), 'utf8'), holderPrivateKey)
        .toString('base64url');

    return {
        ...presentationBody,
        holderSignature,
    };
}

export class IndependentWeb3IdVerifier {
    constructor({
        trustedIssuerPublicKeyPem,
        cis4StatusReader,
        audience,
        expectedNetwork = 'Testnet',
        now = () => Math.floor(Date.now() / 1000),
    }) {
        this.trustedIssuerPublicKey = crypto.createPublicKey(trustedIssuerPublicKeyPem);
        this.trustedIssuerPublicKeyHex = this.trustedIssuerPublicKey
            .export({ type: 'spki', format: 'der' })
            .toString('hex');
        this.cis4StatusReader = cis4StatusReader;
        this.audience = audience;
        this.expectedNetwork = expectedNetwork;
        this.now = now;
        this.challenges = new Map();
    }

    createVerificationChallenge({ statements, ttlSeconds = 180 }) {
        const nowSec = this.now();
        const challenge = {
            challengeId: crypto.randomUUID(),
            nonce: crypto.randomBytes(24).toString('base64url'),
            audience: this.audience,
            network: this.expectedNetwork,
            statements,
            issuedAt: nowSec,
            expiresAt: nowSec + ttlSeconds,
            consumed: false,
        };
        this.challenges.set(challenge.challengeId, challenge);
        return challenge;
    }

    verifyPresentation(presentation) {
        const nowSec = this.now();
        const challenge = this.challenges.get(presentation.challengeId);
        if (!challenge) {
            return { ok: false, code: 'UNKNOWN_CHALLENGE' };
        }
        if (challenge.consumed) {
            return { ok: false, code: 'CHALLENGE_REPLAYED' };
        }
        if (challenge.expiresAt <= nowSec) {
            return { ok: false, code: 'CHALLENGE_EXPIRED' };
        }
        if (presentation.nonce !== challenge.nonce || presentation.audience !== this.audience) {
            return { ok: false, code: 'CHALLENGE_BINDING_MISMATCH' };
        }

        const cred = presentation.credential;
        if (!cred || cred.network !== this.expectedNetwork) {
            return { ok: false, code: 'NETWORK_MISMATCH' };
        }

        // 1. Verify issuer signature over credential body.
        const { issuerSignature, ...credentialBody } = cred;
        const issuerSigOk = crypto.verify(
            null,
            Buffer.from(canonicalJson(credentialBody), 'utf8'),
            this.trustedIssuerPublicKey,
            Buffer.from(issuerSignature, 'base64url'),
        );
        if (!issuerSigOk || cred.issuerPublicKeyHex !== this.trustedIssuerPublicKeyHex) {
            return { ok: false, code: 'INVALID_ISSUER_SIGNATURE' };
        }

        // 2. Check validity window.
        if (nowSec < cred.validFrom || nowSec >= cred.validUntil) {
            return { ok: false, code: 'CREDENTIAL_EXPIRED' };
        }

        // 3. Check live CIS-4 on-chain status (no callback to origin EUDI/Google issuer).
        const cis4 = this.cis4StatusReader.getCredentialStatus(cred.credId, nowSec);
        if (cis4.status !== 'Active') {
            return { ok: false, code: `CIS4_STATUS_${cis4.status.toUpperCase()}` };
        }
        if (cis4.holderPublicKeyHex !== cred.holderPublicKeyHex) {
            return { ok: false, code: 'CIS4_HOLDER_KEY_MISMATCH' };
        }

        // 4. Verify holder signature over challenge-bound presentation.
        const { holderSignature, ...presentationBody } = presentation;
        const holderPubKey = crypto.createPublicKey(cred.holderPublicKeyPem);
        const holderSigOk = crypto.verify(
            null,
            Buffer.from(canonicalJson(presentationBody), 'utf8'),
            holderPubKey,
            Buffer.from(holderSignature, 'base64url'),
        );
        if (!holderSigOk) {
            return { ok: false, code: 'INVALID_HOLDER_SIGNATURE' };
        }

        // 5. Evaluate requested statements against committed attributes.
        const nowDate = new Date(nowSec * 1000);
        const verifiedPredicates = [];
        for (const stmt of challenge.statements) {
            const committed = cred.attributeCommitments[stmt.attribute];
            const opening = presentation.disclosedPredicates?.[stmt.attribute];
            if (!committed || !opening) {
                return { ok: false, code: 'MISSING_ATTRIBUTE_OPENING' };
            }
            const recomputed = sha256Hex(`${cred.credId}:${stmt.attribute}:${opening.salt}:${opening.value}`);
            if (recomputed !== committed) {
                return { ok: false, code: 'COMMITMENT_MISMATCH' };
            }

            if (stmt.type === 'minAge') {
                const age = computeAgeYears(opening.value, nowDate);
                if (age < stmt.minAge) {
                    return { ok: false, code: 'PREDICATE_AGE_NOT_SATISFIED' };
                }
                verifiedPredicates.push({
                    attribute: stmt.attribute,
                    predicate: `age>=${stmt.minAge}`,
                    satisfied: true,
                });
            } else if (stmt.type === 'inSet') {
                if (!stmt.allowed.includes(opening.value)) {
                    return { ok: false, code: 'PREDICATE_SET_NOT_SATISFIED' };
                }
                verifiedPredicates.push({
                    attribute: stmt.attribute,
                    predicate: `inSet(${stmt.allowed.join(',')})`,
                    satisfied: true,
                });
            } else {
                return { ok: false, code: 'UNSUPPORTED_STATEMENT' };
            }
        }

        challenge.consumed = true;

        return {
            ok: true,
            credId: cred.credId,
            originProfile: cred.originProfile,
            cis4Status: cis4.status,
            verifiedPredicates,
            // Explicitly preserves native-account boundary per Concordium Web3 ID architecture
            nativeAccountOwnership: false,
            cis8004RegistryMintAuthority: false,
        };
    }
}
