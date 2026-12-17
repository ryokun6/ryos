/**
 * Token management utilities (Edge compatible)
 * 
 * Uses Web Crypto API for token generation (works in Edge runtime)
 */

import type { Redis } from "../redis.js";
import type { TokenInfo } from "./_types.js";
import {
  TOKEN_LENGTH,
  USER_TTL_SECONDS,
  USER_EXPIRATION_TIME,
  TOKEN_GRACE_PERIOD,
} from "./_constants.js";
import { redisKeys, sha256RedisIdentifier } from "../../../src/shared/redisKeys.js";

// ============================================================================
// Key Helpers
// ============================================================================

export async function getCanonicalSessionKey(token: string): Promise<string> {
  return redisKeys.auth.session(await sha256RedisIdentifier(token));
}

/**
 * Build the Redis session key from a precomputed token hash.
 * Prefer this when the caller already hashed the token (avoids a second SHA-256).
 */
export function getCanonicalSessionKeyFromHash(tokenHash: string): string {
  return redisKeys.auth.session(tokenHash);
}

/**
 * Build the Redis key for grace-period token storage
 */
export function getLastTokenKey(username: string): string {
  return redisKeys.auth.lastSession(username);
}

// ============================================================================
// Token Generation (Edge compatible)
// ============================================================================

/**
 * Generate a secure authentication token using Web Crypto API
 * Works in both Edge and Node.js runtimes
 */
export function generateAuthToken(): string {
  const tokenBytes = new Uint8Array(TOKEN_LENGTH);
  crypto.getRandomValues(tokenBytes);
  return Array.from(tokenBytes, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

// ============================================================================
// Token CRUD Operations
// ============================================================================

/**
 * Store a token for a user
 */
export async function storeToken(
  redis: Redis,
  username: string,
  token: string
): Promise<void> {
  if (!token) return;
  
  const normalizedUsername = username.toLowerCase();
  const tokenHash = await sha256RedisIdentifier(token);
  const key = redisKeys.auth.session(tokenHash);
  
  await redis.set(key, Date.now(), { ex: USER_EXPIRATION_TIME });
  await redis.sadd(redisKeys.auth.userSessions(normalizedUsername), tokenHash);
  await redis.expire(redisKeys.auth.userSessions(normalizedUsername), USER_EXPIRATION_TIME);
}

/**
 * Delete a single token.
 *
 * Callers already validate or extract the owning username before rotating or
 * clearing a session, so deletion can target the user's session set directly.
 */
export async function deleteToken(
  redis: Redis,
  token: string,
  username: string
): Promise<void> {
  if (!token) return;
  const tokenHash = await sha256RedisIdentifier(token);
  await redis.del(redisKeys.auth.session(tokenHash));

  const normalizedUsername = username.toLowerCase();
  await redis.srem(redisKeys.auth.userSessions(normalizedUsername), tokenHash);
}

/**
 * Delete all tokens for a user
 */
export async function deleteAllUserTokens(
  redis: Redis,
  username: string
): Promise<number> {
  const normalizedUsername = username.toLowerCase();
  let deletedCount = 0;

  const canonicalSessionSetKey = redisKeys.auth.userSessions(normalizedUsername);
  const tokenHashes = await redis.smembers<string[]>(canonicalSessionSetKey);
  if (tokenHashes.length > 0) {
    deletedCount += await redis.del(
      ...tokenHashes.map((tokenHash) => redisKeys.auth.session(tokenHash))
    );
  }
  deletedCount += await redis.del(canonicalSessionSetKey);

  // Delete grace-period token
  const lastTokenKey = getLastTokenKey(normalizedUsername);
  const lastDeleted = await redis.del(lastTokenKey);
  deletedCount += lastDeleted;

  return deletedCount;
}

/**
 * Get all active tokens for a user
 */
export async function getUserTokens(
  redis: Redis,
  username: string
): Promise<TokenInfo[]> {
  const normalizedUsername = username.toLowerCase();
  const tokenHashes = await redis.smembers<string[]>(redisKeys.auth.userSessions(normalizedUsername));
  const canonicalTokens = await Promise.all(
    tokenHashes.map(async (tokenHash) => ({
      token: tokenHash,
      createdAt: await redis.get<number | string>(redisKeys.auth.session(tokenHash)),
    }))
  );

  return canonicalTokens;
}

/**
 * Store a last-token record for grace-period refreshes
 */
export async function storeLastValidToken(
  redis: Redis,
  username: string,
  token: string,
  expiredAtMs: number = Date.now(),
  ttlSeconds: number = TOKEN_GRACE_PERIOD
): Promise<void> {
  const lastTokenKey = getLastTokenKey(username.toLowerCase());
  const tokenData = {
    token,
    expiredAt: expiredAtMs,
  };
  await redis.set(lastTokenKey, JSON.stringify(tokenData), { ex: ttlSeconds });
}

/**
 * Delete the grace-period token record. If `expectedToken` is supplied, only
 * deletes it when the stored token matches. Returns true if a record was
 * actually removed (atomic single-use check when consuming a grace token).
 */
export async function deleteLastValidToken(
  redis: Redis,
  username: string,
  expectedToken?: string
): Promise<boolean> {
  const lastTokenKey = getLastTokenKey(username.toLowerCase());
  if (expectedToken !== undefined) {
    const raw = await redis.get<string>(lastTokenKey);
    if (!raw) return false;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!parsed || parsed.token !== expectedToken) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const deleted = await redis.del(lastTokenKey);
  return deleted > 0;
}

/**
 * Delete all active sessions for a user EXCEPT `keepToken`, and also clear any
 * grace-period token. Used when changing a password so other devices are signed
 * out immediately while the current session remains valid.
 */
export async function deleteOtherUserTokens(
  redis: Redis,
  username: string,
  keepToken: string
): Promise<number> {
  const normalizedUsername = username.toLowerCase();
  const keepHash = keepToken ? await sha256RedisIdentifier(keepToken) : "";
  const canonicalSessionSetKey = redisKeys.auth.userSessions(normalizedUsername);
  const tokenHashes = await redis.smembers<string[]>(canonicalSessionSetKey);
  const hashesToDelete = tokenHashes.filter((hash) => hash !== keepHash);

  let deletedCount = 0;
  if (hashesToDelete.length > 0) {
    deletedCount += await redis.del(
      ...hashesToDelete.map((tokenHash) => redisKeys.auth.session(tokenHash))
    );
    await redis.srem(canonicalSessionSetKey, ...hashesToDelete);
  }

  const lastDeleted = await redis.del(getLastTokenKey(normalizedUsername));
  deletedCount += lastDeleted;

  return deletedCount;
}

/**
 * Refresh token TTL (called on successful validation)
 */
export async function refreshTokenTTL(
  redis: Redis,
  username: string,
  token: string
): Promise<void> {
  const normalizedUsername = username.toLowerCase();
  const tokenHash = await sha256RedisIdentifier(token);
  await redis.expire(redisKeys.auth.session(tokenHash), USER_TTL_SECONDS);
  await redis.expire(redisKeys.auth.userSessions(normalizedUsername), USER_TTL_SECONDS);
}
