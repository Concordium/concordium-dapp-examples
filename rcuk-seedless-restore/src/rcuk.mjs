// SPDX-License-Identifier: MPL-2.0
// Reference rCuK (Retained-Factor Seedless Restore) Cryptography & Policy Commitment.
// Implements nested AES-256-GCM authenticated encryption (K -> U -> T) with domain-separated
// AAD, compare-and-set on-chain policy epoch commitment, and independent trustee release.
// NOTE: Reference test example only — complete an independent cryptographic review before
// handling production keys.

import crypto from 'node:crypto';

export const RCUK_PROTOCOL_VERSION = 'rcuk-ref-v1';

function sha256Hex(input) {
    return crypto.createHash('sha256').update(input).digest('hex');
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

function aesGcmEncrypt(keyBuf, plaintextBuf, aadString) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    cipher.setAAD(Buffer.from(aadString, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
        iv: iv.toString('base64url'),
        ciphertext: ciphertext.toString('base64url'),
        tag: tag.toString('base64url'),
    };
}

function aesGcmDecrypt(keyBuf, envelope, aadString) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, Buffer.from(envelope.iv, 'base64url'));
    decipher.setAAD(Buffer.from(aadString, 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]);
}

function buildLayerAad({ layerPurpose, recoveryHandle, genesisHash, policyEpoch, archiveId, archiveDigest }) {
    return canonicalJson({
        archiveDigest: archiveDigest ?? null,
        archiveId,
        genesisHash,
        layerPurpose,
        policyEpoch,
        recoveryHandle,
        version: RCUK_PROTOCOL_VERSION,
    });
}

/**
 * Minimal on-chain commitment contract model keyed by an opaque random recovery handle.
 * Stores ONLY epoch, disabled state, and salted policy commitment (zero PII, zero keys).
 */
export class LocalPolicyCommitmentContract {
    constructor({ genesisHash = 'localnet-p10-test-genesis' } = {}) {
        this.genesisHash = genesisHash;
        this.records = new Map();
    }

    commitPolicy({ recoveryHandle, expectedPreviousEpoch, newEpoch, policyCommitment }) {
        const existing = this.records.get(recoveryHandle);
        if (!existing) {
            if (expectedPreviousEpoch !== 0 || newEpoch !== 1) {
                throw new Error('Initial policy commitment must advance epoch 0 -> 1');
            }
            this.records.set(recoveryHandle, { epoch: newEpoch, disabled: false, policyCommitment });
            return;
        }
        if (existing.disabled) {
            throw new Error('Cannot update a disabled recovery handle');
        }
        if (existing.epoch !== expectedPreviousEpoch || newEpoch !== existing.epoch + 1) {
            throw new Error('Stale or non-monotonic epoch (compare-and-set failed)');
        }
        existing.epoch = newEpoch;
        existing.policyCommitment = policyCommitment;
    }

    disableHandle(recoveryHandle) {
        const existing = this.records.get(recoveryHandle);
        if (!existing) throw new Error('Unknown recovery handle');
        existing.disabled = true;
    }

    getState(recoveryHandle) {
        const rec = this.records.get(recoveryHandle);
        return rec ? { ...rec } : null;
    }
}

/**
 * Independent trustee service holding wrapping key T in its own keystore.
 * Releases ONLY the inner user-encrypted envelope Enc_U(K) after verifying
 * finalized on-chain policy, factor proof of possession, and single-use challenge.
 */
export class IndependentTrusteeService {
    constructor({
        commitmentContract,
        genesisHash = 'localnet-p10-test-genesis',
        now = () => Math.floor(Date.now() / 1000),
    }) {
        this.commitmentContract = commitmentContract;
        this.genesisHash = genesisHash;
        this.now = now;
        this.wrappingKeyT = crypto.randomBytes(32);
        this.approvalKeys = crypto.generateKeyPairSync('ed25519');
        this.enrollments = new Map();
        this.challenges = new Map();
    }

    getApprovalPublicKeyPem() {
        return this.approvalKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    }

    enrollOuterLayer({
        recoveryHandle,
        policyEpoch,
        archiveId,
        archiveDigest,
        accountAddress,
        userFactorPublicKeyPem,
        innerEnvelope,
    }) {
        const aadOuter = buildLayerAad({
            layerPurpose: 'outer-trustee-wrap',
            recoveryHandle,
            genesisHash: this.genesisHash,
            policyEpoch,
            archiveId,
            archiveDigest,
        });
        const outerEnvelope = aesGcmEncrypt(
            this.wrappingKeyT,
            Buffer.from(JSON.stringify(innerEnvelope), 'utf8'),
            aadOuter,
        );
        this.enrollments.set(recoveryHandle, {
            recoveryHandle,
            policyEpoch,
            archiveId,
            archiveDigest,
            accountAddress,
            userFactorPublicKeyPem,
            outerEnvelope,
        });
        return { outerEnvelope, trusteeApprovalPublicKeyPem: this.getApprovalPublicKeyPem() };
    }

    issueRestoreChallenge({ recoveryHandle, targetDevicePublicKeyHex, ttlSeconds = 180 }) {
        const enrolled = this.enrollments.get(recoveryHandle);
        if (!enrolled) {
            return { ok: false, code: 'UNKNOWN_RECOVERY_HANDLE' };
        }
        const nowSec = this.now();
        const challenge = {
            challengeId: crypto.randomUUID(),
            nonce: crypto.randomBytes(24).toString('base64url'),
            recoveryHandle,
            genesisHash: this.genesisHash,
            policyEpoch: enrolled.policyEpoch,
            accountAddress: enrolled.accountAddress,
            archiveDigest: enrolled.archiveDigest,
            targetDevicePublicKeyHex,
            issuedAt: nowSec,
            expiresAt: nowSec + ttlSeconds,
            consumed: false,
        };
        this.challenges.set(challenge.challengeId, challenge);
        return { ok: true, challenge };
    }

    releaseInnerEnvelope({
        challengeId,
        userFactorSignatureBase64Url,
        expectedTargetDevicePublicKeyHex,
        expectedGenesisHash,
    }) {
        const ch = this.challenges.get(challengeId);
        if (!ch) return { ok: false, code: 'UNKNOWN_CHALLENGE' };
        if (ch.consumed) return { ok: false, code: 'CHALLENGE_REPLAYED' };
        if (ch.expiresAt <= this.now()) return { ok: false, code: 'CHALLENGE_EXPIRED' };
        if (expectedGenesisHash !== this.genesisHash) return { ok: false, code: 'GENESIS_MISMATCH' };
        if (expectedTargetDevicePublicKeyHex !== ch.targetDevicePublicKeyHex) {
            return { ok: false, code: 'TARGET_DEVICE_MISMATCH' };
        }

        const enrolled = this.enrollments.get(ch.recoveryHandle);
        const onChain = this.commitmentContract.getState(ch.recoveryHandle);
        if (!onChain || onChain.disabled) {
            return { ok: false, code: 'POLICY_DISABLED_OR_MISSING' };
        }
        if (onChain.epoch !== enrolled.policyEpoch || onChain.epoch !== ch.policyEpoch) {
            return { ok: false, code: 'STALE_POLICY_EPOCH' };
        }

        // Verify mandatory user-factor proof of possession over the bound challenge.
        const factorMsg = canonicalJson({
            accountAddress: ch.accountAddress,
            archiveDigest: ch.archiveDigest,
            challengeId: ch.challengeId,
            genesisHash: ch.genesisHash,
            nonce: ch.nonce,
            policyEpoch: ch.policyEpoch,
            recoveryHandle: ch.recoveryHandle,
            targetDevicePublicKeyHex: ch.targetDevicePublicKeyHex,
        });
        const factorPub = crypto.createPublicKey(enrolled.userFactorPublicKeyPem);
        const factorOk = crypto.verify(
            null,
            Buffer.from(factorMsg, 'utf8'),
            factorPub,
            Buffer.from(userFactorSignatureBase64Url, 'base64url'),
        );
        if (!factorOk) {
            return { ok: false, code: 'INVALID_USER_FACTOR_PROOF' };
        }

        ch.consumed = true;

        const aadOuter = buildLayerAad({
            layerPurpose: 'outer-trustee-wrap',
            recoveryHandle: enrolled.recoveryHandle,
            genesisHash: this.genesisHash,
            policyEpoch: enrolled.policyEpoch,
            archiveId: enrolled.archiveId,
            archiveDigest: enrolled.archiveDigest,
        });
        const innerJson = aesGcmDecrypt(this.wrappingKeyT, enrolled.outerEnvelope, aadOuter).toString('utf8');
        const innerEnvelope = JSON.parse(innerJson);

        const responsePayload = {
            challengeId: ch.challengeId,
            recoveryHandle: ch.recoveryHandle,
            policyEpoch: enrolled.policyEpoch,
            targetDevicePublicKeyHex: ch.targetDevicePublicKeyHex,
            innerEnvelope,
        };
        const trusteeSignature = crypto
            .sign(null, Buffer.from(canonicalJson(responsePayload), 'utf8'), this.approvalKeys.privateKey)
            .toString('base64url');

        return { ok: true, responsePayload, trusteeSignature };
    }
}

/**
 * Local signer helper: creates a nested encrypted rCuK backup package and user recovery kit.
 */
export function enrollRcukBackup({
    walletArchive,
    accountAddress,
    genesisHash = 'localnet-p10-test-genesis',
    commitmentContract,
    trusteeService,
}) {
    const recoveryHandle = crypto.randomBytes(24).toString('hex');
    const archiveId = crypto.randomUUID();
    const policyEpoch = 1;

    const archiveKeyK = crypto.randomBytes(32);
    const userWrapKeyU = crypto.randomBytes(32);
    const userFactorAuthKeys = crypto.generateKeyPairSync('ed25519');
    const userFactorPublicKeyPem = userFactorAuthKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const aadArchive = buildLayerAad({
        layerPurpose: 'wallet-archive',
        recoveryHandle,
        genesisHash,
        policyEpoch,
        archiveId,
    });
    const encryptedArchive = aesGcmEncrypt(archiveKeyK, Buffer.from(JSON.stringify(walletArchive), 'utf8'), aadArchive);
    const archiveDigest = sha256Hex(canonicalJson(encryptedArchive));

    const aadInner = buildLayerAad({
        layerPurpose: 'inner-user-wrap',
        recoveryHandle,
        genesisHash,
        policyEpoch,
        archiveId,
        archiveDigest,
    });
    const innerEnvelope = aesGcmEncrypt(userWrapKeyU, archiveKeyK, aadInner);

    const { outerEnvelope, trusteeApprovalPublicKeyPem } = trusteeService.enrollOuterLayer({
        recoveryHandle,
        policyEpoch,
        archiveId,
        archiveDigest,
        accountAddress,
        userFactorPublicKeyPem,
        innerEnvelope,
    });

    const policySalt = crypto.randomBytes(16).toString('hex');
    const policyCommitment = sha256Hex(
        canonicalJson({
            accountAddress,
            archiveDigest,
            genesisHash,
            policyEpoch,
            policySalt,
            recoveryHandle,
            trusteeApprovalPublicKeyPem,
            userFactorPublicKeyPem,
        }),
    );
    commitmentContract.commitPolicy({
        recoveryHandle,
        expectedPreviousEpoch: 0,
        newEpoch: policyEpoch,
        policyCommitment,
    });

    return {
        // Stored in customer-managed ciphertext store (cannot be decrypted by trustee or storage alone)
        backupPackage: {
            recoveryHandle,
            archiveId,
            policyEpoch,
            genesisHash,
            encryptedArchive,
            archiveDigest,
            outerEnvelope,
        },
        // Stored on user-controlled encrypted removable volume (no seed phrase entered)
        userRecoveryKit: {
            recoveryHandle,
            archiveId,
            policyEpoch,
            genesisHash,
            accountAddress,
            archiveDigest,
            userWrapKeyUHex: userWrapKeyU.toString('hex'),
            userFactorPrivateKeyPem: userFactorAuthKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
            trusteeApprovalPublicKeyPem,
        },
    };
}

/**
 * Clean-device restore helper: verifies trustee signature, unwraps K using U,
 * verifies archive digest integrity, and decrypts the wallet archive locally.
 */
export function restoreFromRcukBackup({ backupPackage, userRecoveryKit, trusteeRelease, targetDevicePublicKeyHex }) {
    // Verify trustee response signature & target device binding
    const trusteePub = crypto.createPublicKey(userRecoveryKit.trusteeApprovalPublicKeyPem);
    const sigOk = crypto.verify(
        null,
        Buffer.from(canonicalJson(trusteeRelease.responsePayload), 'utf8'),
        trusteePub,
        Buffer.from(trusteeRelease.trusteeSignature, 'base64url'),
    );
    if (!sigOk) {
        throw new Error('Invalid trustee approval signature');
    }
    if (trusteeRelease.responsePayload.targetDevicePublicKeyHex !== targetDevicePublicKeyHex) {
        throw new Error('Trustee release is bound to a different target device');
    }

    // Verify encrypted archive integrity against committed digest before decrypting
    const recomputedDigest = sha256Hex(canonicalJson(backupPackage.encryptedArchive));
    if (recomputedDigest !== userRecoveryKit.archiveDigest) {
        throw new Error('Corrupt or tampered backup archive detected');
    }

    const aadInner = buildLayerAad({
        layerPurpose: 'inner-user-wrap',
        recoveryHandle: userRecoveryKit.recoveryHandle,
        genesisHash: userRecoveryKit.genesisHash,
        policyEpoch: userRecoveryKit.policyEpoch,
        archiveId: userRecoveryKit.archiveId,
        archiveDigest: userRecoveryKit.archiveDigest,
    });
    const archiveKeyK = aesGcmDecrypt(
        Buffer.from(userRecoveryKit.userWrapKeyUHex, 'hex'),
        trusteeRelease.responsePayload.innerEnvelope,
        aadInner,
    );

    const aadArchive = buildLayerAad({
        layerPurpose: 'wallet-archive',
        recoveryHandle: userRecoveryKit.recoveryHandle,
        genesisHash: userRecoveryKit.genesisHash,
        policyEpoch: userRecoveryKit.policyEpoch,
        archiveId: userRecoveryKit.archiveId,
    });
    const restoredPlaintext = aesGcmDecrypt(archiveKeyK, backupPackage.encryptedArchive, aadArchive).toString('utf8');
    const restoredArchive = JSON.parse(restoredPlaintext);

    return {
        restoredArchive,
        // Report account signing, identity-object readiness, and key rotation separately
        capabilities: {
            accountSigningRestored: Boolean(restoredArchive.accountSigningKeyHex),
            identityObjectPresent: Boolean(restoredArchive.identityObject),
            oldDeviceKeysRevokedOnChain: false,
        },
    };
}

export function signRestoreChallenge(challenge, userFactorPrivateKeyPem) {
    const msg = canonicalJson({
        accountAddress: challenge.accountAddress,
        archiveDigest: challenge.archiveDigest,
        challengeId: challenge.challengeId,
        genesisHash: challenge.genesisHash,
        nonce: challenge.nonce,
        policyEpoch: challenge.policyEpoch,
        recoveryHandle: challenge.recoveryHandle,
        targetDevicePublicKeyHex: challenge.targetDevicePublicKeyHex,
    });
    return crypto
        .sign(null, Buffer.from(msg, 'utf8'), crypto.createPrivateKey(userFactorPrivateKeyPem))
        .toString('base64url');
}
