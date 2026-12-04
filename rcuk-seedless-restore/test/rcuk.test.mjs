// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
    IndependentTrusteeService,
    LocalPolicyCommitmentContract,
    enrollRcukBackup,
    restoreFromRcukBackup,
    signRestoreChallenge,
} from '../src/rcuk.mjs';

function setupRcuk() {
    const genesisHash = 'localnet-p10-test-genesis';
    const contract = new LocalPolicyCommitmentContract({ genesisHash });
    const trustee = new IndependentTrusteeService({ commitmentContract: contract, genesisHash });
    const accountAddress = '3kBx2h5Y2veb4hZgAJWPrr8GvQjmarutQkcasGMGUdebWr5wZ7';
    const originalArchive = {
        accountAddress,
        accountSigningKeyHex: crypto.randomBytes(32).toString('hex'),
        identityObject: { version: 1, label: 'synthetic-test-id-object' },
    };
    const enrolled = enrollRcukBackup({
        walletArchive: originalArchive,
        accountAddress,
        genesisHash,
        commitmentContract: contract,
        trusteeService: trustee,
    });
    return { genesisHash, contract, trustee, accountAddress, originalArchive, ...enrolled };
}

test('happy path: clean device restores original signing keys without entering a seed phrase', () => {
    const { genesisHash, trustee, originalArchive, backupPackage, userRecoveryKit } = setupRcuk();
    const newDevicePubHex = crypto.randomBytes(32).toString('hex');

    const chRes = trustee.issueRestoreChallenge({
        recoveryHandle: userRecoveryKit.recoveryHandle,
        targetDevicePublicKeyHex: newDevicePubHex,
    });
    assert.equal(chRes.ok, true);

    const factorSig = signRestoreChallenge(chRes.challenge, userRecoveryKit.userFactorPrivateKeyPem);
    const release = trustee.releaseInnerEnvelope({
        challengeId: chRes.challenge.challengeId,
        userFactorSignatureBase64Url: factorSig,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(release.ok, true);

    const restored = restoreFromRcukBackup({
        backupPackage,
        userRecoveryKit,
        trusteeRelease: release,
        targetDevicePublicKeyHex: newDevicePubHex,
    });

    assert.equal(restored.restoredArchive.accountAddress, originalArchive.accountAddress);
    assert.equal(restored.restoredArchive.accountSigningKeyHex, originalArchive.accountSigningKeyHex);
    assert.equal(restored.capabilities.accountSigningRestored, true);
    assert.equal(restored.capabilities.identityObjectPresent, true);
    assert.equal(restored.capabilities.oldDeviceKeysRevokedOnChain, false);

    // Replaying the same challenge must fail.
    const replay = trustee.releaseInnerEnvelope({
        challengeId: chRes.challenge.challengeId,
        userFactorSignatureBase64Url: factorSig,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'CHALLENGE_REPLAYED');
});

test('negative vectors: rejects trustee-only access, wrong target device, wrong genesis, disabled policy, stale epoch, and corrupt archive', () => {
    const { genesisHash, contract, trustee, backupPackage, userRecoveryKit } = setupRcuk();
    const newDevicePubHex = crypto.randomBytes(32).toString('hex');

    // 1. Trustee alone (without user factor proof) cannot release or decrypt archive
    const ch1 = trustee.issueRestoreChallenge({
        recoveryHandle: userRecoveryKit.recoveryHandle,
        targetDevicePublicKeyHex: newDevicePubHex,
    });
    const wrongFactorKeys = crypto.generateKeyPairSync('ed25519');
    const fakeFactorSig = signRestoreChallenge(
        ch1.challenge,
        wrongFactorKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    );
    const trusteeOnly = trustee.releaseInnerEnvelope({
        challengeId: ch1.challenge.challengeId,
        userFactorSignatureBase64Url: fakeFactorSig,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(trusteeOnly.ok, false);
    assert.equal(trusteeOnly.code, 'INVALID_USER_FACTOR_PROOF');

    // 2. Wrong target device rejected
    const legitSig1 = signRestoreChallenge(ch1.challenge, userRecoveryKit.userFactorPrivateKeyPem);
    const wrongDevice = trustee.releaseInnerEnvelope({
        challengeId: ch1.challenge.challengeId,
        userFactorSignatureBase64Url: legitSig1,
        expectedTargetDevicePublicKeyHex: crypto.randomBytes(32).toString('hex'),
        expectedGenesisHash: genesisHash,
    });
    assert.equal(wrongDevice.ok, false);
    assert.equal(wrongDevice.code, 'TARGET_DEVICE_MISMATCH');

    // 3. Wrong genesis rejected
    const wrongGenesis = trustee.releaseInnerEnvelope({
        challengeId: ch1.challenge.challengeId,
        userFactorSignatureBase64Url: legitSig1,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: 'wrong-mainnet-genesis',
    });
    assert.equal(wrongGenesis.ok, false);
    assert.equal(wrongGenesis.code, 'GENESIS_MISMATCH');

    // 4. Corrupt archive rejected on client restore
    const validRelease = trustee.releaseInnerEnvelope({
        challengeId: ch1.challenge.challengeId,
        userFactorSignatureBase64Url: legitSig1,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(validRelease.ok, true);
    const tamperedPackage = {
        ...backupPackage,
        encryptedArchive: { ...backupPackage.encryptedArchive, ciphertext: 'AAAA_TAMPERED' },
    };
    assert.throws(
        () =>
            restoreFromRcukBackup({
                backupPackage: tamperedPackage,
                userRecoveryKit,
                trusteeRelease: validRelease,
                targetDevicePublicKeyHex: newDevicePubHex,
            }),
        /Corrupt or tampered backup archive/,
    );

    // 5. Stale epoch (policy rolled forward on chain) rejected
    contract.commitPolicy({
        recoveryHandle: userRecoveryKit.recoveryHandle,
        expectedPreviousEpoch: 1,
        newEpoch: 2,
        policyCommitment: 'new-epoch-commitment',
    });
    const ch2 = trustee.issueRestoreChallenge({
        recoveryHandle: userRecoveryKit.recoveryHandle,
        targetDevicePublicKeyHex: newDevicePubHex,
    });
    const sig2 = signRestoreChallenge(ch2.challenge, userRecoveryKit.userFactorPrivateKeyPem);
    const staleEpochRes = trustee.releaseInnerEnvelope({
        challengeId: ch2.challenge.challengeId,
        userFactorSignatureBase64Url: sig2,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(staleEpochRes.ok, false);
    assert.equal(staleEpochRes.code, 'STALE_POLICY_EPOCH');

    // 6. Disabled policy rejected
    contract.disableHandle(userRecoveryKit.recoveryHandle);
    const disabledRes = trustee.releaseInnerEnvelope({
        challengeId: ch2.challenge.challengeId,
        userFactorSignatureBase64Url: sig2,
        expectedTargetDevicePublicKeyHex: newDevicePubHex,
        expectedGenesisHash: genesisHash,
    });
    assert.equal(disabledRes.ok, false);
    assert.equal(disabledRes.code, 'POLICY_DISABLED_OR_MISSING');
});
