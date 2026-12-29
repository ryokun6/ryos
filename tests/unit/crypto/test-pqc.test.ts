import { describe, expect, test } from "bun:test";
import {
  CURRENT_ENVELOPE_VERSION,
  CURRENT_SIGNATURE_VERSION,
  ENVELOPE_WIRE_PREFIX,
  base64UrlToBytes,
  bytesToBase64Url,
  generateHybridKemKeyPair,
  generateHybridSignKeyPair,
  generateLegacyEd25519KeyPair,
  generateLegacyX25519KeyPair,
  generateMlDsa65KeyPair,
  isSerializedEnvelope,
  needsEnvelopeMigration,
  needsSignatureMigration,
  openEnvelope,
  openEnvelopeText,
  parseEnvelope,
  reencryptEnvelope,
  sealHybrid,
  sealLegacyX25519,
  sealSymmetricAes256Gcm,
  serializeEnvelope,
  signHybrid,
  signLegacyEd25519,
  signMlDsa65,
  verifySignature,
  type HybridCipherEnvelopeV2,
  type HybridSignatureV2,
} from "../../../src/shared/crypto/pqc";

function flipByteInBase64Url(encoded: string, index = 0): string {
  const bytes = base64UrlToBytes(encoded);
  bytes[index % bytes.length] ^= 0xff;
  return bytesToBase64Url(bytes);
}

describe("pqc hybrid KEM + AES-256-GCM envelopes", () => {
  test("round-trips UTF-8 text and binary payloads with X25519 + ML-KEM-768", async () => {
    const kp = generateHybridKemKeyPair("pq-test-1");
    expect(kp.alg).toBe("x25519-mlkem768");
    expect(base64UrlToBytes(kp.publicKey).byteLength).toBe(1216);
    expect(base64UrlToBytes(kp.secretKey).byteLength).toBe(32);

    const secretText = "ya29.super-secret-oauth-token-with-unicode-日本語";
    const env = await sealHybrid(secretText, kp.publicKey, {
      kid: kp.kid,
      aad: "user:alice:accessToken",
    });

    expect(env.v).toBe(CURRENT_ENVELOPE_VERSION);
    expect(env.alg).toBe("x25519-mlkem768-aes256gcm");
    expect(env.kid).toBe("pq-test-1");
    expect(base64UrlToBytes(env.kemCt).byteLength).toBe(1120);
    expect(base64UrlToBytes(env.iv).byteLength).toBe(12);
    expect(needsEnvelopeMigration(env, kp.kid)).toBe(false); // pragma: allowlist secret

    const wire = serializeEnvelope(env);
    expect(wire.startsWith(`${ENVELOPE_WIRE_PREFIX}v2:`)).toBe(true);
    expect(isSerializedEnvelope(wire)).toBe(true);
    expect(parseEnvelope(wire)).toEqual(env);

    const decrypted = await openEnvelopeText(
      wire,
      { hybridSecretKeys: { [kp.kid]: kp.secretKey } },
      { aad: "user:alice:accessToken" }
    );
    expect(decrypted).toBe(secretText);

    // Binary payload round-trip
    const rawBytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const binEnv = await sealHybrid(rawBytes, kp.publicKey, { kid: kp.kid });
    const decryptedBytes = await openEnvelope(binEnv, {
      defaultHybridSecretKey: kp.secretKey,
    });
    expect(Array.from(decryptedBytes)).toEqual(Array.from(rawBytes));
  });

  test("rejects tampered ciphertext, tampered KEM ciphertext, wrong AAD, wrong kid, and wrong key", async () => {
    const kp1 = generateHybridKemKeyPair("k1");
    const kp2 = generateHybridKemKeyPair("k2");
    const env = await sealHybrid("top-secret", kp1.publicKey, {
      kid: kp1.kid,
      aad: "scope:a",
    });
    const keyring = { hybridSecretKeys: { [kp1.kid]: kp1.secretKey } };

    // Wrong AAD
    await expect(
      openEnvelopeText(env, keyring, { aad: "scope:b" })
    ).rejects.toThrow();

    // Missing AAD
    await expect(openEnvelopeText(env, keyring)).rejects.toThrow();

    // Tampered ciphertext
    const badCt: HybridCipherEnvelopeV2 = {
      ...env,
      ct: flipByteInBase64Url(env.ct, 0),
    };
    await expect(
      openEnvelopeText(badCt, keyring, { aad: "scope:a" })
    ).rejects.toThrow();

    // Tampered KEM ciphertext (implicit rejection yields wrong shared secret -> GCM tag failure)
    const badKemCt: HybridCipherEnvelopeV2 = {
      ...env,
      kemCt: flipByteInBase64Url(env.kemCt, 10),
    };
    await expect(
      openEnvelopeText(badKemCt, keyring, { aad: "scope:a" })
    ).rejects.toThrow();

    // Tampered kid (bound in AAD)
    const badKid: HybridCipherEnvelopeV2 = { ...env, kid: "k2" };
    await expect(
      openEnvelopeText(
        badKid,
        { hybridSecretKeys: { k2: kp1.secretKey } },
        { aad: "scope:a" }
      )
    ).rejects.toThrow();

    // Wrong decryption key
    await expect(
      openEnvelopeText(
        env,
        { hybridSecretKeys: { [kp1.kid]: kp2.secretKey } },
        { aad: "scope:a" }
      )
    ).rejects.toThrow();
  });

  test("decrypts legacy v1 X25519 and v0 AES-256-GCM envelopes and migrates them to v2 hybrid PQ", async () => {
    const legacyX = await generateLegacyX25519KeyPair("legacy-x1");
    const symKey = new Uint8Array(32).fill(0x42);
    const pqKp = generateHybridKemKeyPair("pq-new");

    const v1 = await sealLegacyX25519("legacy-x25519-secret", legacyX.publicKey, {
      kid: legacyX.kid,
      aad: "record:1",
    });
    expect(v1.v).toBe(1);
    expect(v1.alg).toBe("x25519-aes256gcm");
    expect(needsEnvelopeMigration(v1)).toBe(true);

    const v0 = await sealSymmetricAes256Gcm("legacy-sym-secret", symKey, {
      kid: "sym-0",
      aad: "record:2",
    });
    expect(v0.v).toBe(0);
    expect(v0.alg).toBe("aes256gcm");
    expect(needsEnvelopeMigration(v0)).toBe(true);

    const keyring = {
      legacyX25519SecretKeys: { [legacyX.kid]: legacyX.secretKey },
      symmetricKeys: { "sym-0": symKey },
      hybridSecretKeys: { [pqKp.kid]: pqKp.secretKey },
    };

    expect(
      await openEnvelopeText(serializeEnvelope(v1), keyring, {
        aad: "record:1",
      })
    ).toBe("legacy-x25519-secret");
    expect(
      await openEnvelopeText(serializeEnvelope(v0), keyring, {
        aad: "record:2",
      })
    ).toBe("legacy-sym-secret");

    // Migrate v1 -> v2 hybrid PQ
    const upgradedV1 = await reencryptEnvelope(
      serializeEnvelope(v1),
      keyring,
      pqKp.publicKey,
      { kid: pqKp.kid, aad: "record:1" }
    );
    expect(upgradedV1.v).toBe(2);
    expect(upgradedV1.alg).toBe("x25519-mlkem768-aes256gcm");
    expect(needsEnvelopeMigration(upgradedV1, pqKp.kid)).toBe(false); // pragma: allowlist secret
    expect(
      await openEnvelopeText(upgradedV1, keyring, { aad: "record:1" })
    ).toBe("legacy-x25519-secret");

    // Migrate v0 -> v2 hybrid PQ
    const upgradedV0 = await reencryptEnvelope(
      serializeEnvelope(v0),
      keyring,
      pqKp.publicKey,
      { kid: pqKp.kid, aad: "record:2" }
    );
    expect(upgradedV0.v).toBe(2);
    expect(
      await openEnvelopeText(upgradedV0, keyring, { aad: "record:2" })
    ).toBe("legacy-sym-secret");
  });

  test("flags key-rotated v2 envelopes and plaintext strings for migration", async () => {
    const oldKp = generateHybridKemKeyPair("pq-old");
    const newKp = generateHybridKemKeyPair("pq-new");
    const env = await sealHybrid("payload", oldKp.publicKey, {
      kid: oldKp.kid,
    });

    expect(needsEnvelopeMigration("plain-unencrypted-token")).toBe(true);
    expect(needsEnvelopeMigration(env, "pq-old")).toBe(false); // pragma: allowlist secret
    expect(needsEnvelopeMigration(env, "pq-new")).toBe(true);

    const rotated = await reencryptEnvelope(
      env,
      { hybridSecretKeys: { [oldKp.kid]: oldKp.secretKey } },
      newKp.publicKey,
      { kid: newKp.kid }
    );
    expect(rotated.kid).toBe("pq-new");
    expect(
      await openEnvelopeText(rotated, {
        hybridSecretKeys: { [newKp.kid]: newKp.secretKey },
      })
    ).toBe("payload");
  });
});

describe("pqc hybrid digital signatures (Ed25519 + ML-DSA-65)", () => {
  test("signs and verifies hybrid Ed25519 + ML-DSA-65 and rejects tampering of either half", async () => {
    const kp = await generateHybridSignKeyPair("sig-v2");
    const message = "ryos-signed-manifest-v2";

    const sig = await signHybrid(message, kp.secretKey, {
      kid: kp.kid,
      context: "manifest",
    });
    expect(sig.v).toBe(CURRENT_SIGNATURE_VERSION);
    expect(sig.alg).toBe("ed25519-mldsa65");
    expect(needsSignatureMigration(sig, kp.kid)).toBe(false); // pragma: allowlist secret

    const keyring = { hybridPublicKeys: { [kp.kid]: kp.publicKey } };
    const verified = await verifySignature(message, sig, keyring, {
      context: "manifest",
    });
    expect(verified).toEqual({
      valid: true,
      alg: "ed25519-mldsa65",
      version: 2,
      legacy: false, // pragma: allowlist secret
      kid: "sig-v2",
    });

    // Wrong message
    expect(
      (await verifySignature("tampered", sig, keyring, { context: "manifest" }))
        .valid
    ).toBe(false); // pragma: allowlist secret

    // Wrong domain context
    expect(
      (await verifySignature(message, sig, keyring, { context: "other" })).valid
    ).toBe(false); // pragma: allowlist secret

    // Tampered Ed25519 half alone MUST fail verification
    const badEd: HybridSignatureV2 = {
      ...sig,
      ed25519Sig: flipByteInBase64Url(sig.ed25519Sig, 0),
    };
    expect(
      (await verifySignature(message, badEd, keyring, { context: "manifest" }))
        .valid
    ).toBe(false); // pragma: allowlist secret

    // Tampered ML-DSA-65 half alone MUST fail verification
    const badDsa: HybridSignatureV2 = {
      ...sig,
      mldsa65Sig: flipByteInBase64Url(sig.mldsa65Sig, 10),
    };
    expect(
      (await verifySignature(message, badDsa, keyring, { context: "manifest" }))
        .valid
    ).toBe(false); // pragma: allowlist secret
  });

  test("supports pure ML-DSA-65 and backward-compatible legacy v1 Ed25519 verification", async () => {
    const dsaKp = generateMlDsa65KeyPair("dsa-1");
    const legacyEdKp = await generateLegacyEd25519KeyPair("ed-legacy-1");

    const dsaSig = signMlDsa65("pq-only-payload", dsaKp.secretKey, {
      kid: dsaKp.kid,
      context: "audit",
    });
    const legacySig = await signLegacyEd25519(
      "legacy-payload",
      legacyEdKp.secretKey,
      { kid: legacyEdKp.kid, context: "audit" }
    );

    expect(needsSignatureMigration(dsaSig, dsaKp.kid)).toBe(false); // pragma: allowlist secret
    expect(needsSignatureMigration(legacySig)).toBe(true);

    const keyring = {
      mldsa65PublicKeys: { [dsaKp.kid]: dsaKp.publicKey },
      legacyEd25519PublicKeys: { [legacyEdKp.kid]: legacyEdKp.publicKey },
    };

    const dsaRes = await verifySignature("pq-only-payload", dsaSig, keyring, {
      context: "audit",
    });
    expect(dsaRes.valid).toBe(true);
    expect(dsaRes.legacy).toBe(false); // pragma: allowlist secret

    const legacyAllowed = await verifySignature(
      "legacy-payload",
      legacySig,
      keyring,
      { context: "audit", allowLegacy: true }
    );
    expect(legacyAllowed.valid).toBe(true);
    expect(legacyAllowed.legacy).toBe(true);

    // Enforcing PQ-only rejects legacy v1 signatures cleanly
    const legacyBlocked = await verifySignature(
      "legacy-payload",
      legacySig,
      keyring,
      { context: "audit", allowLegacy: false } // pragma: allowlist secret
    );
    expect(legacyBlocked.valid).toBe(false); // pragma: allowlist secret
    expect(legacyBlocked.legacy).toBe(true);
  });
});
