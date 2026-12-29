/**
 * At-rest secret envelope encryption for server-side OAuth tokens stored in Redis.
 *
 * Modes (selected automatically from environment variables):
 * 1. Hybrid PQ (`GOOGLE_TOKEN_PQ_PUBLIC_KEY` + `GOOGLE_TOKEN_PQ_PRIVATE_KEY`):
 *    Seals tokens with X25519 + ML-KEM-768 + AES-256-GCM (`ryos-enc:v2:...`).
 *    Supports key rotation via `GOOGLE_TOKEN_PQ_KEY_ID` and comma-separated
 *    `GOOGLE_TOKEN_PQ_PREVIOUS_KEYS` (`kid:base64urlSecretKey,...`).
 * 2. Symmetric AES-256-GCM (`GOOGLE_TOKEN_ENCRYPTION_KEY`):
 *    Seals tokens with AES-256-GCM (`ryos-enc:v0:...`). Accepts a 32-byte
 *    base64url/hex key or derives a 32-byte key via SHA-256.
 * 3. Plaintext passthrough (when neither env var is configured):
 *    Leaves tokens unencrypted so existing deployments continue working without
 *    mandatory env changes.
 *
 * Backward compatibility:
 * - Reading a record transparently accepts plaintext tokens (legacy pre-encryption
 *   records), `v0` AES-256-GCM envelopes, `v1` legacy X25519 envelopes, and `v2`
 *   hybrid PQ envelopes.
 * - Any subsequent write (token refresh, scope update, re-link) seals tokens in
 *   the highest configured envelope version.
 */

import { createHash } from "node:crypto";
import {
  base64UrlToBytes,
  isSerializedEnvelope,
  needsEnvelopeMigration,
  openEnvelopeText,
  sealHybrid,
  sealSymmetricAes256Gcm,
  serializeEnvelope,
  type EnvelopeDecryptionKeyring,
} from "../../src/shared/crypto/pqc.js";

export type SecretEnvelopeMode = "hybrid-pq" | "symmetric-aes256" | "plaintext";

interface ParsedSecretEnvelopeConfig {
  mode: SecretEnvelopeMode;
  hybridKid: string;
  hybridPublicKey: string | null;
  keyring: EnvelopeDecryptionKeyring;
  symmetricKey: Uint8Array | null;
}

function parseSymmetricKeyMaterial(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return new Uint8Array(Buffer.from(trimmed, "hex"));
  }
  try {
    const decoded = base64UrlToBytes(trimmed);
    if (decoded.byteLength === 32) {
      return decoded;
    }
  } catch {
    // Fall through to SHA-256 key derivation for passphrase-style secrets.
  }
  return new Uint8Array(
    createHash("sha256")
      .update("ryos-google-token-aes256-v0:")
      .update(trimmed)
      .digest()
  );
}

function parseKeyMapEnv(
  raw: string | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw?.trim()) return out;
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(":");
    if (sep <= 0) continue;
    const kid = trimmed.slice(0, sep).trim();
    const secret = trimmed.slice(sep + 1).trim();
    if (kid && secret) {
      out[kid] = secret;
    }
  }
  return out;
}

export function getGoogleTokenEncryptionConfig(): ParsedSecretEnvelopeConfig {
  const pqPub = process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY?.trim() || null;
  const pqPriv = process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY?.trim() || null;
  const hybridKid = process.env.GOOGLE_TOKEN_PQ_KEY_ID?.trim() || "pq-v2";
  const previousPqKeys = parseKeyMapEnv(
    process.env.GOOGLE_TOKEN_PQ_PREVIOUS_KEYS
  );
  const legacyX25519Keys = parseKeyMapEnv(
    process.env.GOOGLE_TOKEN_LEGACY_X25519_KEYS
  );
  const symRaw = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim() || null;
  const symmetricKey = symRaw ? parseSymmetricKeyMaterial(symRaw) : null;

  const hybridSecretKeys: Record<string, string> = { ...previousPqKeys };
  if (pqPriv) {
    hybridSecretKeys[hybridKid] = pqPriv;
  }

  const keyring: EnvelopeDecryptionKeyring = {
    hybridSecretKeys:
      Object.keys(hybridSecretKeys).length > 0 ? hybridSecretKeys : undefined,
    defaultHybridSecretKey: pqPriv ?? undefined,
    legacyX25519SecretKeys:
      Object.keys(legacyX25519Keys).length > 0 ? legacyX25519Keys : undefined,
    defaultSymmetricKey: symmetricKey ?? undefined,
    symmetricKeys: symmetricKey ? { "sym-v0": symmetricKey } : undefined,
  };

  if (pqPub && pqPriv) {
    return {
      mode: "hybrid-pq",
      hybridKid,
      hybridPublicKey: pqPub,
      keyring,
      symmetricKey,
    };
  }

  if (symmetricKey) {
    return {
      mode: "symmetric-aes256",
      hybridKid,
      hybridPublicKey: null,
      keyring,
      symmetricKey,
    };
  }

  return {
    mode: "plaintext",
    hybridKid,
    hybridPublicKey: null,
    keyring,
    symmetricKey: null,
  };
}

export function getGoogleTokenEncryptionMode(): SecretEnvelopeMode {
  return getGoogleTokenEncryptionConfig().mode;
}

/**
 * Seal an OAuth token for Redis storage using the configured encryption mode.
 * Returns null/empty untouched; binds the ciphertext to `aad` (e.g. username + field).
 */
export async function sealGoogleOAuthToken(
  token: string | null,
  aad: string
): Promise<string | null> {
  if (!token) return token;
  const config = getGoogleTokenEncryptionConfig();
  if (config.mode === "hybrid-pq" && config.hybridPublicKey) {
    const envelope = await sealHybrid(token, config.hybridPublicKey, {
      kid: config.hybridKid,
      aad,
    });
    return serializeEnvelope(envelope);
  }
  if (config.mode === "symmetric-aes256" && config.symmetricKey) {
    const envelope = await sealSymmetricAes256Gcm(token, config.symmetricKey, {
      kid: "sym-v0",
      aad,
    });
    return serializeEnvelope(envelope);
  }
  return token;
}

/**
 * Open a stored OAuth token. Legacy plaintext values (without the `ryos-enc:`
 * envelope prefix) are returned as-is so existing linked accounts keep working
 * without interruption.
 */
export async function openGoogleOAuthToken(
  stored: string | null,
  aad: string
): Promise<string | null> {
  if (!stored) return stored;
  if (!isSerializedEnvelope(stored)) {
    return stored;
  }
  const config = getGoogleTokenEncryptionConfig();
  return openEnvelopeText(stored, config.keyring, { aad });
}

/**
 * Report whether a stored token value should be re-sealed under the currently
 * configured hybrid PQ key (e.g. plaintext, `v0`/`v1`, or rotated `kid`).
 */
export function googleOAuthTokenNeedsUpgrade(stored: string | null): boolean {
  if (!stored) return false; // pragma: allowlist secret
  const config = getGoogleTokenEncryptionConfig();
  if (config.mode === "plaintext") return false; // pragma: allowlist secret
  if (config.mode === "hybrid-pq") {
    return needsEnvelopeMigration(stored, config.hybridKid);
  }
  return !isSerializedEnvelope(stored);
}
