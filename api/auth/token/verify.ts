/**
 * POST /api/auth/token/verify
 *
 * Verify a token and set the httpOnly auth cookie on success.
 * Accepts { username, token } in the request body (cookie-only clients
 * cannot send arbitrary tokens via headers).
 */

import { isProfaneUsername } from "../../_utils/_validation.js";
import {
  getStoredUserRecord,
  isUserBanned,
  validateAuth,
} from "../../_utils/auth/index.js";
import { apiHandler } from "../../_utils/api-handler.js";
import { buildSetAuthCookie } from "../../_utils/_cookie.js";
import * as RateLimit from "../../_utils/_rate-limit.js";
import { getClientIp } from "../../_utils/_rate-limit.js";

interface VerifyRequest {
  username?: string;
  token?: string;
}

const VERIFY_RL_LIMIT = 30;
const VERIFY_RL_WINDOW_SECONDS = 60;

export default apiHandler<VerifyRequest>(
  {
    methods: ["POST"],
    auth: "optional",
    allowExpiredAuth: true,
    parseJsonBody: true,
  },
  async ({ req, res, redis, logger, startTime, user, body }) => {
    const ip = getClientIp(req);
    const rlResult = await RateLimit.checkCounterLimit({
      redis,
      key: RateLimit.makeKey(["rl", "auth:verify", "ip", ip]),
      windowSeconds: VERIFY_RL_WINDOW_SECONDS,
      limit: VERIFY_RL_LIMIT,
    });
    if (!rlResult.allowed) {
      res.setHeader("Retry-After", String(rlResult.resetSeconds));
      logger.warn("Token verify rate limit exceeded", { ip });
      logger.response(429, Date.now() - startTime);
      res.status(429).json({
        error: "Too many verification attempts. Please try again later.",
      });
      return;
    }

    const rawBodyUsername =
      typeof body?.username === "string" ? body.username.trim() : "";
    const rawBodyToken =
      typeof body?.token === "string" ? body.token.trim() : "";
    const hasBodyUsername = rawBodyUsername.length > 0;
    const hasBodyToken = rawBodyToken.length > 0;

    // Never mix body credentials with cookie/header credentials: partial body
    // payloads would otherwise skip validateAuth() and mint an unverified cookie.
    if (hasBodyUsername !== hasBodyToken) {
      logger.response(400, Date.now() - startTime);
      res.status(400).json({ error: "Username and token are required" });
      return;
    }

    const isBodyAuth = hasBodyUsername && hasBodyToken;
    const username = (
      isBodyAuth ? rawBodyUsername : user?.username || ""
    ).toLowerCase();
    const token = isBodyAuth ? rawBodyToken : user?.token || "";

    if (!username || !token) {
      logger.response(400, Date.now() - startTime);
      res.status(400).json({ error: "Username and token are required" });
      return;
    }

    if (isProfaneUsername(username)) {
      logger.warn("Profane username detected", { username });
      logger.response(401, Date.now() - startTime);
      res.status(401).json({ error: "Invalid authentication token" });
      return;
    }

    let expired = user?.expired ?? false;

    if (isBodyAuth) {
      const result = await validateAuth(redis, username, token, {
        allowExpired: true,
      });
      if (!result.valid) {
        logger.response(401, Date.now() - startTime);
        res.status(401).json({ error: "Invalid authentication token" });
        return;
      }

      const userRecord = await getStoredUserRecord(redis, username);
      if (isUserBanned(userRecord)) {
        logger.warn("Token verify rejected for banned user", { username });
        logger.response(403, Date.now() - startTime);
        res.status(403).json({ error: "This account has been banned." });
        return;
      }

      expired = !!result.expired;
    }

    res.setHeader("Set-Cookie", buildSetAuthCookie(username, token));

    if (expired) {
      logger.info("Token within grace period", { username });
      logger.response(200, Date.now() - startTime);
      res.status(200).json({
        valid: true,
        username,
        expired: true,
        message: "Token is within grace period",
      });
      return;
    }

    logger.info("Token verified successfully", { username });
    logger.response(200, Date.now() - startTime);
    res.status(200).json({
      valid: true,
      username,
      message: "Token is valid",
    });
  }
);
