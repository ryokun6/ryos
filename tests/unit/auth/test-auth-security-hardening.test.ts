import { describe, expect, test } from "bun:test";
import { FakeRedis } from "../../helpers/fake-redis";
import type { Redis } from "../../../api/_utils/redis";
import {
  createStoredUserRecordIfAbsent,
  deleteLastValidToken,
  deleteOtherUserTokens,
  setStoredUserRecord,
  storeLastValidToken,
  storeToken,
  validateAuth,
} from "../../../api/_utils/auth/index";
import {
  consumeRecoveryCode,
  issueRecoveryCode,
  RECOVERY_CODE_MAX_ATTEMPTS,
} from "../../../api/_utils/auth/_recovery";
import {
  consumeGoogleOAuthState,
  consumePendingGoogleSignup,
  createGoogleOAuthState,
  createPendingGoogleSignup,
} from "../../../api/_utils/google-oauth";
import {
  authorizeKosyncRequest,
  syncKosyncAuthKeyFromPlainPassword,
} from "../../../api/kosync/_helpers/_auth";
import { md5Hex } from "../../../src/shared/kosync/md5";
import type { ApiRequest } from "../../../api/_utils/api-types";

function asRedis(fake: FakeRedis): Redis {
  return fake as unknown as Redis;
}

describe("auth security hardening", () => {
  test("deleteOtherUserTokens revokes all other sessions and grace token while keeping current session", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);
    const username = "alice";

    await storeToken(redis, username, "tok-current");
    await storeToken(redis, username, "tok-other-1");
    await storeToken(redis, username, "tok-other-2");
    await storeLastValidToken(redis, username, "tok-grace");

    await deleteOtherUserTokens(redis, username, "tok-current");

    expect((await validateAuth(redis, username, "tok-current")).valid).toBe(true);
    expect((await validateAuth(redis, username, "tok-other-1")).valid).toBe(false);
    expect((await validateAuth(redis, username, "tok-other-2")).valid).toBe(false);
    expect(
      (await validateAuth(redis, username, "tok-grace", { allowExpired: true }))
        .valid
    ).toBe(false);
  });

  test("deleteLastValidToken is single-use and checks expectedToken", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);
    await storeLastValidToken(redis, "bob", "grace-123");

    expect(await deleteLastValidToken(redis, "bob", "wrong-token")).toBe(false);
    expect(await deleteLastValidToken(redis, "bob", "grace-123")).toBe(true);
    expect(await deleteLastValidToken(redis, "bob", "grace-123")).toBe(false);
  });

  test("createStoredUserRecordIfAbsent prevents overwriting an existing profile", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);

    const first = await createStoredUserRecordIfAbsent(redis, "carol", {
      username: "carol",
      createdAt: 100,
    });
    const second = await createStoredUserRecordIfAbsent(redis, "carol", {
      username: "carol",
      createdAt: 200,
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  test("consumeRecoveryCode burns code after max attempts and never re-persists expired keys", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);
    const key = "auth:user:dave:reset";
    const code = await issueRecoveryCode(redis, key, "dave");

    for (let i = 0; i < RECOVERY_CODE_MAX_ATTEMPTS - 1; i++) {
      const res = await consumeRecoveryCode(redis, key, "dave", "000000");
      expect(res).toEqual({ ok: false, reason: "mismatch" });
    }
    const finalWrong = await consumeRecoveryCode(redis, key, "dave", "000000");
    expect(finalWrong).toEqual({ ok: false, reason: "too_many_attempts" });

    // Even the real code is now rejected because the key was burned.
    const afterBurn = await consumeRecoveryCode(redis, key, "dave", code);
    expect(afterBurn).toEqual({ ok: false, reason: "missing" });
    expect(await fake.get(key)).toBeNull();
  });

  test("consumeRecoveryCode is single-use and handles ttl === -2 without persisting key", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);
    const key = "auth:user:erin:reset";
    const code = await issueRecoveryCode(redis, key, "erin");

    const ok1 = await consumeRecoveryCode(redis, key, "erin", code);
    const ok2 = await consumeRecoveryCode(redis, key, "erin", code);
    expect(ok1).toEqual({ ok: true });
    expect(ok2).toEqual({ ok: false, reason: "missing" });

    // Simulate key expiring between get() and ttl(): ttl returns -2.
    const key2 = "auth:user:erin:reset2";
    await issueRecoveryCode(redis, key2, "erin");
    const origTtl = fake.ttl.bind(fake);
    fake.ttl = async () => -2;
    const res = await consumeRecoveryCode(redis, key2, "erin", "123456");
    fake.ttl = origTtl;
    expect(res).toEqual({ ok: false, reason: "missing" });
  });

  test("consumeGoogleOAuthState and consumePendingGoogleSignup are strictly single-use", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);

    const { state } = await createGoogleOAuthState(redis, {
      mode: "link",
      username: "frank",
      scopes: ["openid"],
      clientOrigin: "https://os.ryo.lu",
      redirectUri: "https://os.ryo.lu/api/auth/google/callback",
      returnMode: "popup",
    });

    const firstState = await consumeGoogleOAuthState(redis, state);
    const secondState = await consumeGoogleOAuthState(redis, state);
    expect(firstState?.username).toBe("frank");
    expect(secondState).toBeNull();

    const pendingToken = await createPendingGoogleSignup(redis, {
      sub: "google-sub-1",
      email: "frank@example.com",
      emailVerified: true,
      name: "Frank",
      picture: null,
      accessToken: "at",
      refreshToken: "rt",
      expiresAt: Date.now() + 3600_000,
      scopes: ["openid"],
    });

    const firstPending = await consumePendingGoogleSignup(redis, pendingToken);
    const secondPending = await consumePendingGoogleSignup(redis, pendingToken);
    expect(firstPending?.sub).toBe("google-sub-1");
    expect(secondPending).toBeNull();
  });

  test("authorizeKosyncRequest rejects deleted and banned users", async () => {
    const fake = new FakeRedis();
    const redis = asRedis(fake);
    const username = "grace";
    const password = "Password1!grace";
    const md5 = md5Hex(password);

    await syncKosyncAuthKeyFromPlainPassword(redis, username, password);
    const req = {
      headers: {
        "x-auth-user": username,
        "x-auth-key": md5,
        "x-forwarded-for": "198.51.100.10",
      },
    } as unknown as ApiRequest;

    // Deleted / missing user profile must fail even if kosync key exists.
    expect(await authorizeKosyncRequest(req, redis)).toEqual({
      kind: "unauthorized",
    });

    // Banned user must also fail.
    await setStoredUserRecord(redis, username, {
      username,
      createdAt: Date.now(),
      banned: true,
    });
    expect(await authorizeKosyncRequest(req, redis)).toEqual({
      kind: "unauthorized",
    });

    // Active unbanned user succeeds.
    await setStoredUserRecord(redis, username, {
      username,
      createdAt: Date.now(),
      banned: false,
    });
    expect(await authorizeKosyncRequest(req, redis)).toEqual({
      kind: "authenticated",
      username,
    });
  });
});
