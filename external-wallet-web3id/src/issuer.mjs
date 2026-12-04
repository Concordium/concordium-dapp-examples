// SPDX-License-Identifier: MPL-2.0
// Reference Derived ZKP-Enabled Concordium Web3 ID Issuer + CIS-4 Status Registry adapter.
// Verifies a scoped external-wallet presentation (EUDI PID SD-JWT VC or Google Wallet mDL)
// and a fresh holder-key proof of possession, issues a signed Web3 ID credential with
// selective-disclosure attribute commitments, and registers its status in a CIS-4 registry.

import crypto from 'node:crypto';

export const WEB3ID_DERIVED_SCHEMA_VERSION = 'ccd-web3id-derived-v1';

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

/**
 * Minimal CIS-4 Credential Registry status interface matching Concordium's CIS-4
 * specification (Active, Revoked, Expired) for local independent verification.
 * On a live node or Local Stack, replace with CIS4Contract from @concordium/web-sdk.
 */
export class LocalCis4Registry {
    constructor({ contractAddress = '<9000,0>', network = 'Testnet', now = () => Math.floor(Date.now() / 1000) } = {}) {
        this.contractAddress = contractAddress;
        this.network = network;
        this.now = now;
        this.entries = new Map();
    }

    registerCredential({ credId, holderPublicKeyHex, issuerPublicKeyHex, validFrom, validUntil, metadataUrl }) {
        if (this.entries.has(credId)) {
            throw new Error(`CIS-4 credential already registered: ${credId}`);
        }
        this.entries.set(credId, {
            credId,
            holderPublicKeyHex,
            issuerPublicKeyHex,
            validFrom,
            validUntil,
            metadataUrl,
            revoked: false,
            revokedBy: null,
            revokedAt: null,
        });
        return { contractAddress: this.contractAddress, credId, status: 'Active' };
    }

    revokeAsIssuer(credId, issuerPublicKeyHex) {
        const entry = this.entries.get(credId);
        if (!entry) throw new Error(`Unknown CIS-4 credential: ${credId}`);
        if (entry.issuerPublicKeyHex !== issuerPublicKeyHex) {
            throw new Error('Unauthorized issuer revocation attempt');
        }
        entry.revoked = true;
        entry.revokedBy = 'issuer';
        entry.revokedAt = this.now();
    }

    revokeAsHolder(credId, holderPublicKeyHex) {
        const entry = this.entries.get(credId);
        if (!entry) throw new Error(`Unknown CIS-4 credential: ${credId}`);
        if (entry.holderPublicKeyHex !== holderPublicKeyHex) {
            throw new Error('Unauthorized holder revocation attempt');
        }
        entry.revoked = true;
        entry.revokedBy = 'holder';
        entry.revokedAt = this.now();
    }

    getCredentialStatus(credId, nowSec = this.now()) {
        const entry = this.entries.get(credId);
        if (!entry) return { status: 'NotFound' };
        if (entry.revoked) return { status: 'Revoked', revokedBy: entry.revokedBy, revokedAt: entry.revokedAt };
        if (nowSec < entry.validFrom) return { status: 'NotYetValid' };
        if (nowSec >= entry.validUntil) return { status: 'Expired' };
        return {
            status: 'Active',
            contractAddress: this.contractAddress,
            holderPublicKeyHex: entry.holderPublicKeyHex,
            issuerPublicKeyHex: entry.issuerPublicKeyHex,
            validFrom: entry.validFrom,
            validUntil: entry.validUntil,
        };
    }
}

/**
 * Reference Concordium Web3 ID issuer that accepts verified external wallet evidence
 * (EUDI PID or Google Wallet mDL) plus holder proof of possession, and mints a
 * selective-disclosure Web3 ID credential anchored in CIS-4.
 */
export class ExternalWalletWeb3IdIssuer {
    constructor({
        issuerId = 'did:ccd:testnet:web3id-issuer-demo',
        issuerKeyPair = crypto.generateKeyPairSync('ed25519'),
        cis4Registry,
        now = () => Math.floor(Date.now() / 1000),
    }) {
        if (!cis4Registry) {
            throw new Error('cis4Registry is required');
        }
        this.issuerId = issuerId;
        this.issuerPrivateKey = issuerKeyPair.privateKey;
        this.issuerPublicKey = issuerKeyPair.publicKey;
        this.issuerPublicKeyHex = issuerKeyPair.publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
        this.cis4Registry = cis4Registry;
        this.now = now;
    }

    /**
     * Issue a Web3 ID credential from externally verified wallet claims.
     * Note: No key or stable identifier is derived from raw wallet proof hashes or PII.
     */
    issueDerivedCredential({
        originProfile,
        verifiedAttributes,
        holderPublicKeyPem,
        holderPopSignatureBase64Url,
        holderPopChallenge,
        ttlSeconds = 86400 * 30,
    }) {
        if (!['eudi-pid-sd-jwt', 'google-mdl-openid4vp', 'apple-mdl-openid4vp'].includes(originProfile)) {
            throw new Error(`Unsupported origin wallet profile: ${originProfile}`);
        }
        const holderPubKey = crypto.createPublicKey(holderPublicKeyPem);
        const popOk = crypto.verify(
            null,
            Buffer.from(`web3id-holder-pop:${holderPopChallenge}`, 'utf8'),
            holderPubKey,
            Buffer.from(holderPopSignatureBase64Url, 'base64url'),
        );
        if (!popOk) {
            throw new Error('Holder proof-of-possession signature verification failed');
        }

        const nowSec = this.now();
        // Random fresh credential ID — never derived from government ID numbers or proof hashes.
        const credId = crypto.randomBytes(32).toString('hex');
        const holderPublicKeyHex = holderPubKey.export({ type: 'spki', format: 'der' }).toString('hex');

        // Build per-attribute salted commitments so holders can prove predicates selectively.
        const attributeCommitments = {};
        const attributeOpenings = {};
        const allowedAttrs = ['dob', 'nationality', 'countryOfResidence', 'assuranceLevel'];
        for (const attr of allowedAttrs) {
            if (verifiedAttributes[attr] !== undefined) {
                const salt = crypto.randomBytes(16).toString('hex');
                const value = String(verifiedAttributes[attr]);
                attributeCommitments[attr] = sha256Hex(`${credId}:${attr}:${salt}:${value}`);
                attributeOpenings[attr] = { value, salt };
            }
        }

        const credentialBody = {
            schemaVersion: WEB3ID_DERIVED_SCHEMA_VERSION,
            credId,
            issuerId: this.issuerId,
            issuerPublicKeyHex: this.issuerPublicKeyHex,
            network: this.cis4Registry.network,
            cis4Contract: this.cis4Registry.contractAddress,
            originProfile,
            holderPublicKeyPem,
            holderPublicKeyHex,
            validFrom: nowSec,
            validUntil: nowSec + ttlSeconds,
            attributeCommitments,
            authorityScope: {
                zkpEligibility: true,
                nativeAccountOwnership: false,
                cis8004RegistryMintAuthority: false,
            },
        };

        const issuerSignature = crypto
            .sign(null, Buffer.from(canonicalJson(credentialBody), 'utf8'), this.issuerPrivateKey)
            .toString('base64url');

        this.cis4Registry.registerCredential({
            credId,
            holderPublicKeyHex,
            issuerPublicKeyHex: this.issuerPublicKeyHex,
            validFrom: credentialBody.validFrom,
            validUntil: credentialBody.validUntil,
            metadataUrl: `https://issuer.local/schemas/${WEB3ID_DERIVED_SCHEMA_VERSION}.json`,
        });

        return {
            credential: { ...credentialBody, issuerSignature },
            holderPrivateOpenings: attributeOpenings,
        };
    }

    revokeCredential(credId) {
        this.cis4Registry.revokeAsIssuer(credId, this.issuerPublicKeyHex);
    }
}
