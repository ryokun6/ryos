import { afterEach, describe, expect, test } from "bun:test";
import { FakeRedis } from "../../helpers/fake-redis";
import {
  consumePendingGoogleSignup,
  createPendingGoogleSignup,
  getLinkedGoogleAccountByUsername,
  getPendingGoogleSignup,
  patchLinkedGoogleAccount,
  saveLinkedGoogleAccount,
  type StoredGoogleAccountRecord,
} from "../../../api/_utils/google-oauth";
import {
  getGoogleTokenEncryptionMode,
  googleOAuthTokenNeedsUpgrade,
} from "../../../api/_utils/_secret-envelope";
import {
  generateHybridKemKeyPair,
  isSerializedEnvelope,
} from "../../../src/shared/crypto/pqc";
import { redisKeys } from "../../../src/shared/redisKeys";

const ENV_KEYS = [
  "GOOGLE_TOKEN_PQ_PUBLIC_KEY",
  "GOOGLE_TOKEN_PQ_PRIVATE_KEY",
  "GOOGLE_TOKEN_PQ_KEY_ID",
  "GOOGLE_TOKEN_PQ_PREVIOUS_KEYS",
  "GOOGLE_TOKEN_LEGACY_X25519_KEYS",
  "GOOGLE_TOKEN_ENCRYPTION_KEY",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) {
  savedEnv[key] = process.env[key];
}

function clearEncryptionEnv() {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

function sampleAccount(
  username = "alice"
): StoredGoogleAccountRecord {
  const now = Date.now();
  return {
    username,
    sub: `sub-${username}`,
    email: `${username}@example.com`,
    emailVerified: true,
    name: "Alice",
    picture: null,
    accessToken: "ya29.access-secret-123",
    refreshToken: "1//0g-refresh-secret-456",
    expiresAt: now + 3600_000,
    scopes: ["openid", "email", "profile"],
    linkedAt: now,
    updatedAt: now,
  };
}

describe("Google OAuth at-rest hybrid PQ token envelope", () => {
  test("seals linked account & pending signup tokens in hybrid PQ v2 format in Redis", async () => {
    clearEncryptionEnv();
    const pq = generateHybridKemKeyPair("pq-2026-q4");
    process.env.GOOGLE_TOKEN_PQ_KEY_ID = pq.kid;
    process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY = pq.publicKey;
    process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY = pq.secretKey;

    expect(getGoogleTokenEncryptionMode()).toBe("hybrid-pq");

    const redis = new FakeRedis();
    const saved = await saveLinkedGoogleAccount(redis, sampleAccount("alice"));
    // In-memory return value remains usable plaintext for immediate callers.
    expect(saved.accessToken).toBe("ya29.access-secret-123");
    expect(saved.refreshToken).toBe("1//0g-refresh-secret-456");

    // Raw Redis value MUST NOT contain plaintext tokens.
    const rawStored = await redis.get<string>(
      redisKeys.integration.googleAccountByUsername("alice")
    );
    expect(typeof rawStored).toBe("string");
    expect(rawStored!).not.toContain("ya29.access-secret-123");
    expect(rawStored!).not.toContain("1//0g-refresh-secret-456");
    const rawParsed = JSON.parse(rawStored!) as StoredGoogleAccountRecord;
    expect(rawParsed.accessToken?.startsWith("ryos-enc:v2:")).toBe(true);
    expect(rawParsed.refreshToken?.startsWith("ryos-enc:v2:")).toBe(true);
    expect(googleOAuthTokenNeedsUpgrade(rawParsed.accessToken)).toBe(false); // pragma: allowlist secret

    // Read transparently decrypts back to original tokens.
    const loaded = await getLinkedGoogleAccountByUsername(redis, "alice");
    expect(loaded?.accessToken).toBe("ya29.access-secret-123");
    expect(loaded?.refreshToken).toBe("1//0g-refresh-secret-456");

    // Pending signup tokens are also sealed in Redis.
    const pendingToken = await createPendingGoogleSignup(redis, {
      sub: "sub-bob",
      email: "bob@example.com",
      emailVerified: true,
      name: "Bob",
      picture: null,
      accessToken: "ya29.pending-access",
      refreshToken: "1//0g-pending-refresh",
      expiresAt: Date.now() + 3600_000,
      scopes: ["openid", "email"],
      suggestedUsername: "bob",
    });
    const loadedPending = await getPendingGoogleSignup(redis, pendingToken);
    expect(loadedPending?.accessToken).toBe("ya29.pending-access");
    expect(loadedPending?.refreshToken).toBe("1//0g-pending-refresh");

    // Atomic consumption also unseals the tokens and removes the Redis record.
    const consumedPending = await consumePendingGoogleSignup(redis, pendingToken);
    expect(consumedPending?.accessToken).toBe("ya29.pending-access");
    expect(consumedPending?.refreshToken).toBe("1//0g-pending-refresh");
    expect(await consumePendingGoogleSignup(redis, pendingToken)).toBeNull();
  });

  test("reads legacy plaintext Redis records transparently and upgrades them to PQ v2 on write", async () => {
    clearEncryptionEnv();
    const redis = new FakeRedis();

    // 1. Save a legacy plaintext record (before encryption env vars are configured).
    expect(getGoogleTokenEncryptionMode()).toBe("plaintext");
    await saveLinkedGoogleAccount(redis, sampleAccount("legacyuser"));
    const rawBefore = await redis.get<string>(
      redisKeys.integration.googleAccountByUsername("legacyuser")
    );
    expect(rawBefore!).toContain("ya29.access-secret-123");

    // 2. Enable hybrid PQ encryption.
    const pq = generateHybridKemKeyPair("pq-new");
    process.env.GOOGLE_TOKEN_PQ_KEY_ID = pq.kid;
    process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY = pq.publicKey;
    process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY = pq.secretKey;

    // Legacy plaintext still reads cleanly without breaking existing users.
    const readLegacy = await getLinkedGoogleAccountByUsername(
      redis,
      "legacyuser"
    );
    expect(readLegacy?.accessToken).toBe("ya29.access-secret-123");
    expect(readLegacy?.refreshToken).toBe("1//0g-refresh-secret-456");
    expect(googleOAuthTokenNeedsUpgrade("ya29.access-secret-123")).toBe(true);

    // 3. Patching (e.g. token refresh or sync cursor update) upgrades record to v2 in place.
    await patchLinkedGoogleAccount(redis, "legacyuser", {
      calendarLastSyncedAt: Date.now(),
    });
    const rawAfter = await redis.get<string>(
      redisKeys.integration.googleAccountByUsername("legacyuser")
    );
    expect(rawAfter!).not.toContain("ya29.access-secret-123");
    expect(rawAfter!).not.toContain("1//0g-refresh-secret-456");
    const parsedAfter = JSON.parse(rawAfter!) as StoredGoogleAccountRecord;
    expect(isSerializedEnvelope(parsedAfter.accessToken)).toBe(true);
    expect(parsedAfter.accessToken?.startsWith("ryos-enc:v2:")).toBe(true);

    const readUpgraded = await getLinkedGoogleAccountByUsername(
      redis,
      "legacyuser"
    );
    expect(readUpgraded?.accessToken).toBe("ya29.access-secret-123");
    expect(readUpgraded?.refreshToken).toBe("1//0g-refresh-secret-456");
  });

  test("supports symmetric AES-256-GCM fallback and upgrades to hybrid PQ on rotation", async () => {
    clearEncryptionEnv();
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = "test-symmetric-passphrase-for-aes256";
    expect(getGoogleTokenEncryptionMode()).toBe("symmetric-aes256");

    const redis = new FakeRedis();
    await saveLinkedGoogleAccount(redis, sampleAccount("symuser"));
    const rawV0 = JSON.parse(
      (await redis.get<string>(
        redisKeys.integration.googleAccountByUsername("symuser")
      ))!
    ) as StoredGoogleAccountRecord;
    expect(rawV0.accessToken?.startsWith("ryos-enc:v0:")).toBe(true);

    // Now add hybrid PQ keys while keeping symmetric key for backward-compatible reads.
    const pq = generateHybridKemKeyPair("pq-1");
    process.env.GOOGLE_TOKEN_PQ_KEY_ID = pq.kid;
    process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY = pq.publicKey;
    process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY = pq.secretKey;

    const readFromV0 = await getLinkedGoogleAccountByUsername(redis, "symuser");
    expect(readFromV0?.accessToken).toBe("ya29.access-secret-123");

    await patchLinkedGoogleAccount(redis, "symuser", {
      contactsLastSyncedAt: Date.now(),
    });
    const rawV2 = JSON.parse(
      (await redis.get<string>(
        redisKeys.integration.googleAccountByUsername("symuser")
      ))!
    ) as StoredGoogleAccountRecord;
    expect(rawV2.accessToken?.startsWith("ryos-enc:v2:")).toBe(true);
  });

  test("supports zero-downtime PQ key rotation and rejects cross-user AAD replay", async () => {
    clearEncryptionEnv();
    const oldPq = generateHybridKemKeyPair("pq-old");
    const newPq = generateHybridKemKeyPair("pq-new");

    process.env.GOOGLE_TOKEN_PQ_KEY_ID = oldPq.kid;
    process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY = oldPq.publicKey;
    process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY = oldPq.secretKey;

    const redis = new FakeRedis();
    await saveLinkedGoogleAccount(redis, sampleAccount("rotuser"));

    // Rotate active key while keeping old key in GOOGLE_TOKEN_PQ_PREVIOUS_KEYS.
    process.env.GOOGLE_TOKEN_PQ_KEY_ID = newPq.kid;
    process.env.GOOGLE_TOKEN_PQ_PUBLIC_KEY = newPq.publicKey;
    process.env.GOOGLE_TOKEN_PQ_PRIVATE_KEY = newPq.secretKey;
    process.env.GOOGLE_TOKEN_PQ_PREVIOUS_KEYS = `${oldPq.kid}:${oldPq.secretKey}`;

    const loaded = await getLinkedGoogleAccountByUsername(redis, "rotuser");
    expect(loaded?.accessToken).toBe("ya29.access-secret-123");

    // Replaying rotuser's encrypted Redis blob under another username MUST fail AAD verification.
    const stolenRaw = await redis.get<string>(
      redisKeys.integration.googleAccountByUsername("rotuser")
    );
    await redis.set(
      redisKeys.integration.googleAccountByUsername("mallory"),
      stolenRaw!
    );
    await expect(
      getLinkedGoogleAccountByUsername(redis, "mallory")
    ).rejects.toThrow();
  });
});
