/**
 * Versioned post-quantum hybrid cryptography primitives for ryOS.
 *
 * Isomorphic (browser WebCrypto + Bun/Node): relies only on WebCrypto (`crypto.subtle`,
 * `crypto.getRandomValues`) and the audited `@noble/post-quantum` library.
 *
 * Primitives:
 * - Hybrid KEM + AEAD (`v: 2`, `x25519-mlkem768-aes256gcm`):
 *   X-Wing (`ml_kem768_x25519`, IETF draft-connolly-cfrg-xwing-kem combining
 *   X25519 + NIST FIPS 203 ML-KEM-768) -> HKDF-SHA-256 -> AES-256-GCM (96-bit IV,
 *   header + caller AAD bound).
 * - Legacy KEM + AEAD (`v: 1`, `x25519-aes256gcm`):
 *   Classical X25519 ECDH -> HKDF-SHA-256 -> AES-256-GCM. Supported for
 *   backward-compatible decryption and seamless migration to `v: 2`.
 * - Symmetric AEAD (`v: 0`, `aes256gcm`):
 *   AES-256-GCM with a 256-bit pre-shared key. Supported for backward-compatible
 *   decryption and migration to `v: 2`.
 * - Hybrid Signatures (`v: 2`, `ed25519-mldsa65`):
 *   Dual Ed25519 + NIST FIPS 204 ML-DSA-65 over domain-separated message input;
 *   BOTH components must verify. Pure `mldsa65` (`v: 2`) and legacy `ed25519`
 *   (`v: 1`) verification are also supported for phased migration.
 */

import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const ENVELOPE_WIRE_PREFIX = "ryos-enc:";
export const CURRENT_ENVELOPE_VERSION = 2 as const;
export const CURRENT_SIGNATURE_VERSION = 2 as const;

const AES_GCM_IV_BYTES = 12;
const AES_KEY_BITS = 256;
const HKDF_INFO_HYBRID_V2 = "ryos-pqc:v2:x25519-mlkem768-aes256gcm";
const HKDF_INFO_LEGACY_V1 = "ryos-pqc:v1:x25519-aes256gcm";

// ============================================================================
// Byte & Base64url helpers (isomorphic, no Node Buffer required)
// ============================================================================

function toOwnedBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out;
}

function toUtf8Bytes(input: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof input === "string") {
    return toOwnedBytes(textEncoder.encode(input));
  }
  return toOwnedBytes(input);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function base64UrlToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof encoded !== "string" || encoded.length === 0) {
    throw new Error("Invalid base64url input");
  }
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function buildBoundAad(
  version: number,
  alg: string,
  kid: string | undefined,
  callerAad?: string | Uint8Array
): Uint8Array<ArrayBuffer> {
  const header = toUtf8Bytes(`ryos-aad:v${version}:${alg}:${kid ?? ""}\0`);
  if (callerAad === undefined) return header;
  return concatBytes(header, toUtf8Bytes(callerAad));
}

async function deriveAes256GcmKeyFromSharedSecret(
  sharedSecret: Uint8Array,
  salt: Uint8Array,
  info: string
): Promise<CryptoKey> {
  const hkdfKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toOwnedBytes(sharedSecret),
    "HKDF",
    false, // pragma: allowlist secret
    ["deriveKey"]
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toOwnedBytes(salt),
      info: toUtf8Bytes(info),
    },
    hkdfKey,
    { name: "AES-GCM", length: AES_KEY_BITS },
    false, // pragma: allowlist secret
    ["encrypt", "decrypt"]
  );
}

async function importSymmetricAes256Key(
  rawKey: Uint8Array
): Promise<CryptoKey> {
  if (rawKey.byteLength !== 32) {
    throw new Error(
      `AES-256-GCM key must be 32 bytes (received ${rawKey.byteLength})`
    );
  }
  return globalThis.crypto.subtle.importKey(
    "raw",
    toOwnedBytes(rawKey),
    { name: "AES-GCM", length: AES_KEY_BITS },
    false, // pragma: allowlist secret
    ["encrypt", "decrypt"]
  );
}

async function aes256GcmEncrypt(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: Uint8Array
): Promise<{ iv: Uint8Array<ArrayBuffer>; ciphertext: Uint8Array<ArrayBuffer> }> {
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: toOwnedBytes(aad),
    },
    key,
    toOwnedBytes(plaintext)
  );
  return { iv, ciphertext: new Uint8Array(encrypted) };
}

async function aes256GcmDecrypt(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  const decrypted = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toOwnedBytes(iv),
      additionalData: toOwnedBytes(aad),
    },
    key,
    toOwnedBytes(ciphertext)
  );
  return new Uint8Array(decrypted);
}

// ============================================================================
// Hybrid KEM + Authenticated Encryption (X25519 + ML-KEM-768 + AES-256-GCM)
// ============================================================================

export interface HybridKemKeyPair {
  kid: string;
  alg: "x25519-mlkem768";
  /** Base64url X-Wing public key (1,216 bytes: ML-KEM-768 ek || X25519 pk). */
  publicKey: string;
  /** Base64url X-Wing secret seed (32 bytes). */
  secretKey: string;
}

export interface LegacyX25519KeyPair {
  kid: string;
  alg: "x25519";
  /** Base64url raw 32-byte X25519 public key. */
  publicKey: string;
  /** Base64url PKCS#8 X25519 private key. */
  secretKey: string;
}

export interface HybridCipherEnvelopeV2 {
  v: 2;
  alg: "x25519-mlkem768-aes256gcm";
  kid?: string;
  /** Base64url X-Wing KEM ciphertext (1,120 bytes: ML-KEM-768 ct || X25519 epk). */
  kemCt: string;
  /** Base64url 12-byte AES-256-GCM nonce (also used as HKDF salt). */
  iv: string;
  /** Base64url AES-256-GCM ciphertext + 16-byte authentication tag. */
  ct: string;
}

export interface LegacyX25519EnvelopeV1 {
  v: 1;
  alg: "x25519-aes256gcm";
  kid?: string;
  /** Base64url ephemeral raw 32-byte X25519 public key. */
  epk: string;
  /** Base64url 12-byte AES-256-GCM nonce (also used as HKDF salt). */
  iv: string;
  /** Base64url AES-256-GCM ciphertext + 16-byte authentication tag. */
  ct: string;
}

export interface SymmetricEnvelopeV0 {
  v: 0;
  alg: "aes256gcm";
  kid?: string;
  /** Base64url 12-byte AES-256-GCM nonce. */
  iv: string;
  /** Base64url AES-256-GCM ciphertext + 16-byte authentication tag. */
  ct: string;
}

export type CipherEnvelope =
  | HybridCipherEnvelopeV2
  | LegacyX25519EnvelopeV1
  | SymmetricEnvelopeV0;

export interface EnvelopeDecryptionKeyring {
  /** Hybrid X25519+ML-KEM-768 secret keys keyed by `kid` (or `"default"`). */
  hybridSecretKeys?: Record<string, string | Uint8Array>;
  /** Fallback hybrid secret key when `kid` is absent or not in the map. */
  defaultHybridSecretKey?: string | Uint8Array;
  /** Legacy X25519 PKCS#8 private keys keyed by `kid` (for v1 decryption). */
  legacyX25519SecretKeys?: Record<string, string | Uint8Array>;
  defaultLegacyX25519SecretKey?: string | Uint8Array;
  /** Symmetric 32-byte AES-256 keys keyed by `kid` (for v0 decryption). */
  symmetricKeys?: Record<string, string | Uint8Array>;
  defaultSymmetricKey?: string | Uint8Array;
}

function defaultKeyId(prefix: string): string {
  return `${prefix}-${bytesToBase64Url(randomBytes(6))}`;
}

export function generateHybridKemKeyPair(kid?: string): HybridKemKeyPair {
  const { publicKey, secretKey } = ml_kem768_x25519.keygen();
  return {
    kid: kid ?? defaultKeyId("pqkem"),
    alg: "x25519-mlkem768",
    publicKey: bytesToBase64Url(publicKey),
    secretKey: bytesToBase64Url(secretKey),
  };
}

export async function generateLegacyX25519KeyPair(
  kid?: string
): Promise<LegacyX25519KeyPair> {
  const pair = (await globalThis.crypto.subtle.generateKey(
    { name: "X25519" },
    true,
    ["deriveBits"]
  )) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("raw", pair.publicKey)
  );
  const secretKey = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey)
  );
  return {
    kid: kid ?? defaultKeyId("x25519"),
    alg: "x25519",
    publicKey: bytesToBase64Url(publicKey),
    secretKey: bytesToBase64Url(secretKey),
  };
}

function coerceBytes(value: string | Uint8Array): Uint8Array<ArrayBuffer> {
  return typeof value === "string"
    ? base64UrlToBytes(value)
    : toOwnedBytes(value);
}

/**
 * Encrypt plaintext using hybrid X25519 + ML-KEM-768 (X-Wing) + AES-256-GCM.
 */
export async function sealHybrid(
  plaintext: string | Uint8Array,
  recipientPublicKey: string | Uint8Array,
  options?: { kid?: string; aad?: string | Uint8Array }
): Promise<HybridCipherEnvelopeV2> {
  const pkBytes = coerceBytes(recipientPublicKey);
  const { cipherText: kemCt, sharedSecret } =
    ml_kem768_x25519.encapsulate(pkBytes);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const aesKey = await deriveAes256GcmKeyFromSharedSecret(
    sharedSecret,
    iv,
    HKDF_INFO_HYBRID_V2
  );
  const aad = buildBoundAad(
    2,
    "x25519-mlkem768-aes256gcm",
    options?.kid,
    options?.aad
  );
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey,
    toUtf8Bytes(plaintext)
  );

  const envelope: HybridCipherEnvelopeV2 = {
    v: 2,
    alg: "x25519-mlkem768-aes256gcm",
    kemCt: bytesToBase64Url(kemCt),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(encrypted)),
  };
  if (options?.kid) {
    envelope.kid = options.kid;
  }
  return envelope;
}

/**
 * Encrypt plaintext using classical X25519 + AES-256-GCM (`v: 1`).
 * Provided for backward-compatibility tests and legacy interoperability;
 * new callers should use `sealHybrid`.
 */
export async function sealLegacyX25519(
  plaintext: string | Uint8Array,
  recipientPublicKey: string | Uint8Array,
  options?: { kid?: string; aad?: string | Uint8Array }
): Promise<LegacyX25519EnvelopeV1> {
  const recipientKey = await globalThis.crypto.subtle.importKey(
    "raw",
    coerceBytes(recipientPublicKey),
    { name: "X25519" },
    false, // pragma: allowlist secret
    []
  );
  const ephemeral = (await globalThis.crypto.subtle.generateKey(
    { name: "X25519" },
    true,
    ["deriveBits"]
  )) as CryptoKeyPair;
  const epkRaw = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("raw", ephemeral.publicKey)
  );
  const sharedBits = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: "X25519", public: recipientKey },
      ephemeral.privateKey,
      256
    )
  );
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const aesKey = await deriveAes256GcmKeyFromSharedSecret(
    sharedBits,
    iv,
    HKDF_INFO_LEGACY_V1
  );
  const aad = buildBoundAad(1, "x25519-aes256gcm", options?.kid, options?.aad);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey,
    toUtf8Bytes(plaintext)
  );

  const envelope: LegacyX25519EnvelopeV1 = {
    v: 1,
    alg: "x25519-aes256gcm",
    epk: bytesToBase64Url(epkRaw),
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(new Uint8Array(encrypted)),
  };
  if (options?.kid) {
    envelope.kid = options.kid;
  }
  return envelope;
}

/**
 * Encrypt plaintext using symmetric AES-256-GCM (`v: 0`).
 */
export async function sealSymmetricAes256Gcm(
  plaintext: string | Uint8Array,
  key: string | Uint8Array,
  options?: { kid?: string; aad?: string | Uint8Array }
): Promise<SymmetricEnvelopeV0> {
  const aesKey = await importSymmetricAes256Key(coerceBytes(key));
  const aad = buildBoundAad(0, "aes256gcm", options?.kid, options?.aad);
  const { iv, ciphertext } = await aes256GcmEncrypt(
    aesKey,
    toUtf8Bytes(plaintext),
    aad
  );
  const envelope: SymmetricEnvelopeV0 = {
    v: 0,
    alg: "aes256gcm",
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ciphertext),
  };
  if (options?.kid) {
    envelope.kid = options.kid;
  }
  return envelope;
}

function resolveKeyFromMap(
  kid: string | undefined,
  map?: Record<string, string | Uint8Array>,
  fallback?: string | Uint8Array
): string | Uint8Array | null {
  if (kid && map && Object.prototype.hasOwnProperty.call(map, kid)) {
    return map[kid]!;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  if (!kid && map) {
    const keys = Object.keys(map);
    if (keys.length === 1) {
      return map[keys[0]!]!;
    }
  }
  return null;
}

/**
 * Decrypt any supported envelope version (`v: 2` hybrid PQ, `v: 1` legacy X25519,
 * or `v: 0` symmetric AES-256-GCM).
 */
export async function openEnvelope(
  envelope: CipherEnvelope | string,
  keyring: EnvelopeDecryptionKeyring,
  options?: { aad?: string | Uint8Array }
): Promise<Uint8Array<ArrayBuffer>> {
  const parsed =
    typeof envelope === "string" ? parseEnvelope(envelope) : envelope;

  if (parsed.v === 2 && parsed.alg === "x25519-mlkem768-aes256gcm") {
    const secret = resolveKeyFromMap(
      parsed.kid,
      keyring.hybridSecretKeys,
      keyring.defaultHybridSecretKey
    );
    if (!secret) {
      throw new Error(
        `Missing hybrid PQ secret key${parsed.kid ? ` for kid "${parsed.kid}"` : ""}`
      );
    }
    const kemCt = base64UrlToBytes(parsed.kemCt);
    const sharedSecret = ml_kem768_x25519.decapsulate(
      kemCt,
      coerceBytes(secret)
    );
    const iv = base64UrlToBytes(parsed.iv);
    const aesKey = await deriveAes256GcmKeyFromSharedSecret(
      sharedSecret,
      iv,
      HKDF_INFO_HYBRID_V2
    );
    const aad = buildBoundAad(
      2,
      "x25519-mlkem768-aes256gcm",
      parsed.kid,
      options?.aad
    );
    return aes256GcmDecrypt(aesKey, iv, base64UrlToBytes(parsed.ct), aad);
  }

  if (parsed.v === 1 && parsed.alg === "x25519-aes256gcm") {
    const secret = resolveKeyFromMap(
      parsed.kid,
      keyring.legacyX25519SecretKeys,
      keyring.defaultLegacyX25519SecretKey
    );
    if (!secret) {
      throw new Error(
        `Missing legacy X25519 secret key${parsed.kid ? ` for kid "${parsed.kid}"` : ""}`
      );
    }
    const privKey = await globalThis.crypto.subtle.importKey(
      "pkcs8",
      coerceBytes(secret),
      { name: "X25519" },
      false, // pragma: allowlist secret
      ["deriveBits"]
    );
    const epk = await globalThis.crypto.subtle.importKey(
      "raw",
      base64UrlToBytes(parsed.epk),
      { name: "X25519" },
      false, // pragma: allowlist secret
      []
    );
    const sharedBits = new Uint8Array(
      await globalThis.crypto.subtle.deriveBits(
        { name: "X25519", public: epk },
        privKey,
        256
      )
    );
    const iv = base64UrlToBytes(parsed.iv);
    const aesKey = await deriveAes256GcmKeyFromSharedSecret(
      sharedBits,
      iv,
      HKDF_INFO_LEGACY_V1
    );
    const aad = buildBoundAad(1, "x25519-aes256gcm", parsed.kid, options?.aad);
    return aes256GcmDecrypt(aesKey, iv, base64UrlToBytes(parsed.ct), aad);
  }

  if (parsed.v === 0 && parsed.alg === "aes256gcm") {
    const key = resolveKeyFromMap(
      parsed.kid,
      keyring.symmetricKeys,
      keyring.defaultSymmetricKey
    );
    if (!key) {
      throw new Error(
        `Missing symmetric AES-256 key${parsed.kid ? ` for kid "${parsed.kid}"` : ""}`
      );
    }
    const aesKey = await importSymmetricAes256Key(coerceBytes(key));
    const aad = buildBoundAad(0, "aes256gcm", parsed.kid, options?.aad);
    return aes256GcmDecrypt(
      aesKey,
      base64UrlToBytes(parsed.iv),
      base64UrlToBytes(parsed.ct),
      aad
    );
  }

  throw new Error("Unsupported cipher envelope version or algorithm");
}

export async function openEnvelopeText(
  envelope: CipherEnvelope | string,
  keyring: EnvelopeDecryptionKeyring,
  options?: { aad?: string | Uint8Array }
): Promise<string> {
  const bytes = await openEnvelope(envelope, keyring, options);
  return textDecoder.decode(bytes);
}

export function serializeEnvelope(envelope: CipherEnvelope): string {
  const encoded = bytesToBase64Url(toUtf8Bytes(JSON.stringify(envelope)));
  return `${ENVELOPE_WIRE_PREFIX}v${envelope.v}:${encoded}`;
}

export function isSerializedEnvelope(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(ENVELOPE_WIRE_PREFIX);
}

export function parseEnvelope(raw: string): CipherEnvelope {
  if (!isSerializedEnvelope(raw)) {
    throw new Error("Value is not a serialized ryOS cipher envelope");
  }
  const rest = raw.slice(ENVELOPE_WIRE_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 1 || rest[0] !== "v") {
    throw new Error("Malformed cipher envelope header");
  }
  const declaredVersion = Number(rest.slice(1, sep));
  const payload = rest.slice(sep + 1);
  const parsed = JSON.parse(
    textDecoder.decode(base64UrlToBytes(payload))
  ) as Partial<CipherEnvelope>;

  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.v !== declaredVersion ||
    typeof parsed.iv !== "string" ||
    typeof parsed.ct !== "string"
  ) {
    throw new Error("Malformed cipher envelope payload");
  }

  if (
    parsed.v === 2 &&
    parsed.alg === "x25519-mlkem768-aes256gcm" &&
    typeof parsed.kemCt === "string"
  ) {
    return parsed as HybridCipherEnvelopeV2;
  }
  if (
    parsed.v === 1 &&
    parsed.alg === "x25519-aes256gcm" &&
    typeof parsed.epk === "string"
  ) {
    return parsed as LegacyX25519EnvelopeV1;
  }
  if (parsed.v === 0 && parsed.alg === "aes256gcm") {
    return parsed as SymmetricEnvelopeV0;
  }

  throw new Error(`Unsupported cipher envelope format (v=${String(parsed.v)})`);
}

export function needsEnvelopeMigration(
  envelope: CipherEnvelope | string,
  expectedKid?: string
): boolean {
  if (typeof envelope === "string") {
    if (!isSerializedEnvelope(envelope)) return true;
    const parsed = parseEnvelope(envelope);
    return needsEnvelopeMigration(parsed, expectedKid);
  }
  if (envelope.v < CURRENT_ENVELOPE_VERSION) return true;
  if (expectedKid && envelope.kid !== expectedKid) return true;
  return false; // pragma: allowlist secret
}

/**
 * Decrypt a legacy (`v: 0` / `v: 1`) or key-rotated (`v: 2`) envelope and
 * re-seal it under the current hybrid `X25519 + ML-KEM-768 + AES-256-GCM` format.
 */
export async function reencryptEnvelope(
  envelope: CipherEnvelope | string,
  keyring: EnvelopeDecryptionKeyring,
  targetHybridPublicKey: string | Uint8Array,
  options?: { kid?: string; aad?: string | Uint8Array }
): Promise<HybridCipherEnvelopeV2> {
  const plaintext = await openEnvelope(envelope, keyring, {
    aad: options?.aad,
  });
  return sealHybrid(plaintext, targetHybridPublicKey, options);
}

// ============================================================================
// Hybrid Digital Signatures (Ed25519 + ML-DSA-65)
// ============================================================================

export interface HybridSignPublicKey {
  ed25519: string; // Base64url raw 32-byte Ed25519 public key
  mldsa65: string; // Base64url 1,952-byte ML-DSA-65 public key
}

export interface HybridSignSecretKey {
  ed25519: string; // Base64url PKCS#8 Ed25519 private key
  mldsa65: string; // Base64url 4,032-byte ML-DSA-65 secret key
}

export interface HybridSignKeyPair {
  kid: string;
  alg: "ed25519-mldsa65";
  publicKey: HybridSignPublicKey;
  secretKey: HybridSignSecretKey;
}

export interface MlDsa65KeyPair {
  kid: string;
  alg: "mldsa65";
  publicKey: string;
  secretKey: string;
}

export interface LegacyEd25519KeyPair {
  kid: string;
  alg: "ed25519";
  publicKey: string;
  secretKey: string;
}

export interface HybridSignatureV2 {
  v: 2;
  alg: "ed25519-mldsa65";
  kid?: string;
  ed25519Sig: string;
  mldsa65Sig: string;
}

export interface MlDsa65SignatureV2 {
  v: 2;
  alg: "mldsa65";
  kid?: string;
  mldsa65Sig: string;
}

export interface LegacyEd25519SignatureV1 {
  v: 1;
  alg: "ed25519";
  kid?: string;
  ed25519Sig: string;
}

export type SignatureEnvelope =
  | HybridSignatureV2
  | MlDsa65SignatureV2
  | LegacyEd25519SignatureV1;

export interface SignatureVerifyKeyring {
  hybridPublicKeys?: Record<string, HybridSignPublicKey>;
  defaultHybridPublicKey?: HybridSignPublicKey;
  mldsa65PublicKeys?: Record<string, string | Uint8Array>;
  defaultMlDsa65PublicKey?: string | Uint8Array;
  legacyEd25519PublicKeys?: Record<string, string | Uint8Array>;
  defaultLegacyEd25519PublicKey?: string | Uint8Array;
}

export interface SignatureVerificationResult {
  valid: boolean;
  alg: SignatureEnvelope["alg"];
  version: number;
  legacy: boolean;
  kid?: string;
}

function buildDomainSeparatedMessage(
  version: number,
  alg: string,
  context: string | undefined,
  message: string | Uint8Array
): Uint8Array<ArrayBuffer> {
  const prefix = toUtf8Bytes(`ryos-sig:v${version}:${alg}:${context ?? ""}\0`);
  return concatBytes(prefix, toUtf8Bytes(message));
}

export async function generateLegacyEd25519KeyPair(
  kid?: string
): Promise<LegacyEd25519KeyPair> {
  const pair = (await globalThis.crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("raw", pair.publicKey)
  );
  const secretKey = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey)
  );
  return {
    kid: kid ?? defaultKeyId("ed25519"),
    alg: "ed25519",
    publicKey: bytesToBase64Url(publicKey),
    secretKey: bytesToBase64Url(secretKey),
  };
}

export function generateMlDsa65KeyPair(kid?: string): MlDsa65KeyPair {
  const { publicKey, secretKey } = ml_dsa65.keygen();
  return {
    kid: kid ?? defaultKeyId("mldsa65"),
    alg: "mldsa65",
    publicKey: bytesToBase64Url(publicKey),
    secretKey: bytesToBase64Url(secretKey),
  };
}

export async function generateHybridSignKeyPair(
  kid?: string
): Promise<HybridSignKeyPair> {
  const [ed, dsa] = await Promise.all([
    generateLegacyEd25519KeyPair(),
    Promise.resolve(generateMlDsa65KeyPair()),
  ]);
  return {
    kid: kid ?? defaultKeyId("pqsig"),
    alg: "ed25519-mldsa65",
    publicKey: { ed25519: ed.publicKey, mldsa65: dsa.publicKey },
    secretKey: { ed25519: ed.secretKey, mldsa65: dsa.secretKey },
  };
}

async function signRawEd25519(
  payload: Uint8Array<ArrayBuffer>,
  pkcs8SecretKey: string | Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  const privKey = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    coerceBytes(pkcs8SecretKey),
    { name: "Ed25519" },
    false, // pragma: allowlist secret
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign("Ed25519", privKey, payload);
  return new Uint8Array(sig);
}

async function verifyRawEd25519(
  payload: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
  rawPublicKey: string | Uint8Array
): Promise<boolean> {
  try {
    const pubKey = await globalThis.crypto.subtle.importKey(
      "raw",
      coerceBytes(rawPublicKey),
      { name: "Ed25519" },
      false, // pragma: allowlist secret
      ["verify"]
    );
    return await globalThis.crypto.subtle.verify(
      "Ed25519",
      pubKey,
      signature,
      payload
    );
  } catch {
    return false; // pragma: allowlist secret
  }
}

/**
 * Sign a message with hybrid Ed25519 + ML-DSA-65 (`v: 2`).
 */
export async function signHybrid(
  message: string | Uint8Array,
  secretKey: HybridSignSecretKey,
  options?: { kid?: string; context?: string }
): Promise<HybridSignatureV2> {
  const payload = buildDomainSeparatedMessage(
    2,
    "ed25519-mldsa65",
    options?.context,
    message
  );
  const ed25519Sig = await signRawEd25519(payload, secretKey.ed25519);
  const mldsa65Sig = ml_dsa65.sign(payload, coerceBytes(secretKey.mldsa65));

  const sig: HybridSignatureV2 = {
    v: 2,
    alg: "ed25519-mldsa65",
    ed25519Sig: bytesToBase64Url(ed25519Sig),
    mldsa65Sig: bytesToBase64Url(mldsa65Sig),
  };
  if (options?.kid) {
    sig.kid = options.kid;
  }
  return sig;
}

/**
 * Sign a message with pure NIST FIPS 204 ML-DSA-65 (`v: 2`).
 */
export function signMlDsa65(
  message: string | Uint8Array,
  secretKey: string | Uint8Array,
  options?: { kid?: string; context?: string }
): MlDsa65SignatureV2 {
  const payload = buildDomainSeparatedMessage(
    2,
    "mldsa65",
    options?.context,
    message
  );
  const mldsa65Sig = ml_dsa65.sign(payload, coerceBytes(secretKey));
  const sig: MlDsa65SignatureV2 = {
    v: 2,
    alg: "mldsa65",
    mldsa65Sig: bytesToBase64Url(mldsa65Sig),
  };
  if (options?.kid) {
    sig.kid = options.kid;
  }
  return sig;
}

/**
 * Sign a message with classical Ed25519 (`v: 1`).
 * Provided for legacy verification tests and phased migration; new callers
 * should use `signHybrid`.
 */
export async function signLegacyEd25519(
  message: string | Uint8Array,
  secretKey: string | Uint8Array,
  options?: { kid?: string; context?: string }
): Promise<LegacyEd25519SignatureV1> {
  const payload = buildDomainSeparatedMessage(
    1,
    "ed25519",
    options?.context,
    message
  );
  const ed25519Sig = await signRawEd25519(payload, secretKey);
  const sig: LegacyEd25519SignatureV1 = {
    v: 1,
    alg: "ed25519",
    ed25519Sig: bytesToBase64Url(ed25519Sig),
  };
  if (options?.kid) {
    sig.kid = options.kid;
  }
  return sig;
}

function resolveGenericKey<T>(
  kid: string | undefined,
  map?: Record<string, T>,
  fallback?: T
): T | null {
  if (kid && map && Object.prototype.hasOwnProperty.call(map, kid)) {
    return map[kid]!;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  if (!kid && map) {
    const keys = Object.keys(map);
    if (keys.length === 1) {
      return map[keys[0]!]!;
    }
  }
  return null;
}

/**
 * Verify a versioned signature envelope (`ed25519-mldsa65`, `mldsa65`, or
 * legacy `ed25519` when `allowLegacy` is not disabled).
 */
export async function verifySignature(
  message: string | Uint8Array,
  signature: SignatureEnvelope,
  keyring: SignatureVerifyKeyring,
  options?: { context?: string; allowLegacy?: boolean }
): Promise<SignatureVerificationResult> {
  const allowLegacy = options?.allowLegacy ?? true;

  if (signature.v === 2 && signature.alg === "ed25519-mldsa65") {
    const pub = resolveGenericKey(
      signature.kid,
      keyring.hybridPublicKeys,
      keyring.defaultHybridPublicKey
    );
    if (!pub) {
      return {
        valid: false, // pragma: allowlist secret
        alg: signature.alg,
        version: signature.v,
        legacy: false, // pragma: allowlist secret
        kid: signature.kid,
      };
    }
    const payload = buildDomainSeparatedMessage(
      2,
      "ed25519-mldsa65",
      options?.context,
      message
    );
    let edOk = false; // pragma: allowlist secret
    let dsaOk = false; // pragma: allowlist secret
    try {
      edOk = await verifyRawEd25519(
        payload,
        base64UrlToBytes(signature.ed25519Sig),
        pub.ed25519
      );
      dsaOk = ml_dsa65.verify(
        base64UrlToBytes(signature.mldsa65Sig),
        payload,
        coerceBytes(pub.mldsa65)
      );
    } catch {
      edOk = false; // pragma: allowlist secret
      dsaOk = false; // pragma: allowlist secret
    }
    return {
      valid: edOk && dsaOk,
      alg: signature.alg,
      version: signature.v,
      legacy: false, // pragma: allowlist secret
      kid: signature.kid,
    };
  }

  if (signature.v === 2 && signature.alg === "mldsa65") {
    const pub = resolveGenericKey(
      signature.kid,
      keyring.mldsa65PublicKeys,
      keyring.defaultMlDsa65PublicKey
    );
    if (!pub) {
      return {
        valid: false, // pragma: allowlist secret
        alg: signature.alg,
        version: signature.v,
        legacy: false, // pragma: allowlist secret
        kid: signature.kid,
      };
    }
    const payload = buildDomainSeparatedMessage(
      2,
      "mldsa65",
      options?.context,
      message
    );
    let dsaOk = false; // pragma: allowlist secret
    try {
      dsaOk = ml_dsa65.verify(
        base64UrlToBytes(signature.mldsa65Sig),
        payload,
        coerceBytes(pub)
      );
    } catch {
      dsaOk = false; // pragma: allowlist secret
    }
    return {
      valid: dsaOk,
      alg: signature.alg,
      version: signature.v,
      legacy: false, // pragma: allowlist secret
      kid: signature.kid,
    };
  }

  if (signature.v === 1 && signature.alg === "ed25519") {
    if (!allowLegacy) {
      return {
        valid: false, // pragma: allowlist secret
        alg: signature.alg,
        version: signature.v,
        legacy: true,
        kid: signature.kid,
      };
    }
    const pub = resolveGenericKey(
      signature.kid,
      keyring.legacyEd25519PublicKeys,
      keyring.defaultLegacyEd25519PublicKey
    );
    if (!pub) {
      return {
        valid: false, // pragma: allowlist secret
        alg: signature.alg,
        version: signature.v,
        legacy: true,
        kid: signature.kid,
      };
    }
    const payload = buildDomainSeparatedMessage(
      1,
      "ed25519",
      options?.context,
      message
    );
    let edOk = false; // pragma: allowlist secret
    try {
      edOk = await verifyRawEd25519(
        payload,
        base64UrlToBytes(signature.ed25519Sig),
        pub
      );
    } catch {
      edOk = false; // pragma: allowlist secret
    }
    return {
      valid: edOk,
      alg: signature.alg,
      version: signature.v,
      legacy: true,
      kid: signature.kid,
    };
  }

  return {
    valid: false, // pragma: allowlist secret
    alg: (signature as SignatureEnvelope).alg,
    version: (signature as SignatureEnvelope).v,
    legacy: false, // pragma: allowlist secret
  };
}

export function needsSignatureMigration(
  signature: SignatureEnvelope,
  expectedKid?: string
): boolean {
  if (signature.v < CURRENT_SIGNATURE_VERSION) return true;
  if (expectedKid && signature.kid !== expectedKid) return true;
  return false; // pragma: allowlist secret
}
