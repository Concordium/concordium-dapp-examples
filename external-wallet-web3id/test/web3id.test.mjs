// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ExternalWalletWeb3IdIssuer, LocalCis4Registry } from '../src/issuer.mjs';
import { IndependentWeb3IdVerifier, buildHolderPresentation } from '../src/verifier.mjs';

function setupEnv() {
    let nowSec = 1_780_000_000; // 2026-05-28
    const now = () => nowSec;
    const issuerKeyPair = crypto.generateKeyPairSync('ed25519');
    const issuerPublicKeyPem = issuerKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const cis4 = new LocalCis4Registry({ contractAddress: '<9000,0>', network: 'Testnet', now });
    const issuer = new ExternalWalletWeb3IdIssuer({ issuerKeyPair, cis4Registry: cis4, now });
    const verifier = new IndependentWeb3IdVerifier({
        trustedIssuerPublicKeyPem: issuerPublicKeyPem,
        cis4StatusReader: cis4,
        audience: 'https://shop.example',
        expectedNetwork: 'Testnet',
        now,
    });
    return {
        cis4,
        issuer,
        verifier,
        advanceTime: (sec) => {
            nowSec += sec;
        },
    };
}

function makeHolderAndPop() {
    const holderKeyPair = crypto.generateKeyPairSync('ed25519');
    const holderPublicKeyPem = holderKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const popChallenge = crypto.randomBytes(16).toString('base64url');
    const holderPopSignatureBase64Url = crypto
        .sign(null, Buffer.from(`web3id-holder-pop:${popChallenge}`, 'utf8'), holderKeyPair.privateKey)
        .toString('base64url');
    return { holderKeyPair, holderPublicKeyPem, popChallenge, holderPopSignatureBase64Url };
}

test('happy path: EUDI PID derived Web3 ID + CIS-4 proves EU nationality and age>=18 independently', () => {
    const { issuer, verifier } = setupEnv();
    const holder = makeHolderAndPop();

    const issued = issuer.issueDerivedCredential({
        originProfile: 'eudi-pid-sd-jwt',
        verifiedAttributes: {
            dob: '1992-04-15',
            nationality: 'DK',
            countryOfResidence: 'DK',
            assuranceLevel: 'high',
        },
        holderPublicKeyPem: holder.holderPublicKeyPem,
        holderPopSignatureBase64Url: holder.holderPopSignatureBase64Url,
        holderPopChallenge: holder.popChallenge,
    });

    const challenge = verifier.createVerificationChallenge({
        statements: [
            { type: 'minAge', attribute: 'dob', minAge: 18 },
            { type: 'inSet', attribute: 'nationality', allowed: ['DK', 'DE', 'FR', 'NL', 'SE'] },
        ],
    });

    const presentation = buildHolderPresentation({
        credential: issued.credential,
        holderPrivateOpenings: issued.holderPrivateOpenings,
        holderPrivateKey: holder.holderKeyPair.privateKey,
        challenge,
    });

    const verdict = verifier.verifyPresentation(presentation);
    assert.equal(verdict.ok, true);
    assert.equal(verdict.cis4Status, 'Active');
    assert.equal(verdict.verifiedPredicates.length, 2);
    assert.equal(verdict.nativeAccountOwnership, false);
    assert.equal(verdict.cis8004RegistryMintAuthority, false);

    // Replaying the same challenge must fail.
    const replay = verifier.verifyPresentation(presentation);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'CHALLENGE_REPLAYED');
});

test('happy path: Google Wallet mDL (US) derived Web3 ID proves age>=21 and US residency', () => {
    const { issuer, verifier } = setupEnv();
    const holder = makeHolderAndPop();

    const issued = issuer.issueDerivedCredential({
        originProfile: 'google-mdl-openid4vp',
        verifiedAttributes: {
            dob: '1988-11-02',
            nationality: 'US',
            countryOfResidence: 'US',
            assuranceLevel: 'high',
        },
        holderPublicKeyPem: holder.holderPublicKeyPem,
        holderPopSignatureBase64Url: holder.holderPopSignatureBase64Url,
        holderPopChallenge: holder.popChallenge,
    });

    const challenge = verifier.createVerificationChallenge({
        statements: [
            { type: 'minAge', attribute: 'dob', minAge: 21 },
            { type: 'inSet', attribute: 'countryOfResidence', allowed: ['US'] },
        ],
    });

    const presentation = buildHolderPresentation({
        credential: issued.credential,
        holderPrivateOpenings: issued.holderPrivateOpenings,
        holderPrivateKey: holder.holderKeyPair.privateKey,
        challenge,
    });

    const verdict = verifier.verifyPresentation(presentation);
    assert.equal(verdict.ok, true);
    assert.equal(verdict.originProfile, 'google-mdl-openid4vp');
});

test('rejects CIS-4 issuer revocation, expiry, wrong holder signature, and supports clean reissue on key rotation', () => {
    const { issuer, verifier, advanceTime } = setupEnv();
    const holder1 = makeHolderAndPop();

    const issued1 = issuer.issueDerivedCredential({
        originProfile: 'eudi-pid-sd-jwt',
        verifiedAttributes: { dob: '1990-01-01', nationality: 'DE', assuranceLevel: 'high' },
        holderPublicKeyPem: holder1.holderPublicKeyPem,
        holderPopSignatureBase64Url: holder1.holderPopSignatureBase64Url,
        holderPopChallenge: holder1.popChallenge,
        ttlSeconds: 3600,
    });

    // Wrong holder key signature fails
    const attackerKeys = crypto.generateKeyPairSync('ed25519');
    const chWrongHolder = verifier.createVerificationChallenge({
        statements: [{ type: 'minAge', attribute: 'dob', minAge: 18 }],
    });
    const forgedPres = buildHolderPresentation({
        credential: issued1.credential,
        holderPrivateOpenings: issued1.holderPrivateOpenings,
        holderPrivateKey: attackerKeys.privateKey,
        challenge: chWrongHolder,
    });
    const wrongHolderRes = verifier.verifyPresentation(forgedPres);
    assert.equal(wrongHolderRes.ok, false);
    assert.equal(wrongHolderRes.code, 'INVALID_HOLDER_SIGNATURE');

    // Issuer revokes via CIS-4 -> immediately fails
    issuer.revokeCredential(issued1.credential.credId);
    const chAfterRevoke = verifier.createVerificationChallenge({
        statements: [{ type: 'minAge', attribute: 'dob', minAge: 18 }],
    });
    const revokedPres = buildHolderPresentation({
        credential: issued1.credential,
        holderPrivateOpenings: issued1.holderPrivateOpenings,
        holderPrivateKey: holder1.holderKeyPair.privateKey,
        challenge: chAfterRevoke,
    });
    const revokedRes = verifier.verifyPresentation(revokedPres);
    assert.equal(revokedRes.ok, false);
    assert.equal(revokedRes.code, 'CIS4_STATUS_REVOKED');

    // Reissue to rotated holder key succeeds while old cred stays revoked
    const holder2 = makeHolderAndPop();
    const issued2 = issuer.issueDerivedCredential({
        originProfile: 'eudi-pid-sd-jwt',
        verifiedAttributes: { dob: '1990-01-01', nationality: 'DE', assuranceLevel: 'high' },
        holderPublicKeyPem: holder2.holderPublicKeyPem,
        holderPopSignatureBase64Url: holder2.holderPopSignatureBase64Url,
        holderPopChallenge: holder2.popChallenge,
        ttlSeconds: 3600,
    });
    const chRotated = verifier.createVerificationChallenge({
        statements: [{ type: 'minAge', attribute: 'dob', minAge: 18 }],
    });
    const rotatedPres = buildHolderPresentation({
        credential: issued2.credential,
        holderPrivateOpenings: issued2.holderPrivateOpenings,
        holderPrivateKey: holder2.holderKeyPair.privateKey,
        challenge: chRotated,
    });
    assert.equal(verifier.verifyPresentation(rotatedPres).ok, true);

    // Expiry fails after TTL
    advanceTime(4000);
    const chExpired = verifier.createVerificationChallenge({
        statements: [{ type: 'minAge', attribute: 'dob', minAge: 18 }],
    });
    const expiredPres = buildHolderPresentation({
        credential: issued2.credential,
        holderPrivateOpenings: issued2.holderPrivateOpenings,
        holderPrivateKey: holder2.holderKeyPair.privateKey,
        challenge: chExpired,
    });
    const expiredRes = verifier.verifyPresentation(expiredPres);
    assert.equal(expiredRes.ok, false);
    assert.equal(expiredRes.code, 'CREDENTIAL_EXPIRED');
});
