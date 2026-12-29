/**
 * POST /api/auth/token/refresh
 * 
 * Refresh an existing token
 */

import {
  generateAuthToken,
  storeToken,
  deleteToken,
  storeLastValidToken,
  deleteLastValidToken,
  validateAuth,
  isUserBanned,
  TOKEN_GRACE_PERIOD,
} from "../../_utils/auth/index.js";
import * as RateLimit from "../../_utils/_rate-limit.js";
import { getClientIp } from "../../_utils/_rate-limit.js";
import { apiHandler } from "../../_utils/api-handler.js";
import { buildSetAuthCookie, parseAuthCookie } from "../../_utils/_cookie.js";
import { getStoredUserRecord } from "../../_utils/auth/_user-record.js";

interface RefreshRequest {
  username: string;
  oldToken: string;
}

export default apiHandler<RefreshRequest>(
  {
    methods: ["POST"],
    parseJsonBody: true,
  },
  async ({ req, res, redis, logger, startTime, body }) => {
    // Rate limiting: 10/min per IP
    const ip = getClientIp(req);
    const rlKey = RateLimit.makeKey(["rl", "auth:refresh", "ip", ip]);
    const rlResult = await RateLimit.checkCounterLimit({
      key: rlKey,
      windowSeconds: 60,
      limit: 10,
    });

    if (!rlResult.allowed) {
      logger.warn("Rate limit exceeded", { ip });
      logger.response(429, Date.now() - startTime);
      res.status(429).json({
        error: "Too many refresh attempts. Please try again later.",
      });
      return;
    }

    let rawUsername = body?.username;
    let oldToken = body?.oldToken;

    // Fall back to the httpOnly auth cookie when body params are absent
    if ((!rawUsername || !oldToken) && req.headers.cookie) {
      const cookieAuth = parseAuthCookie(req.headers.cookie);
      if (cookieAuth) {
        if (!rawUsername) rawUsername = cookieAuth.username;
        if (!oldToken) oldToken = cookieAuth.token;
      }
    }

    if (!rawUsername || typeof rawUsername !== "string") {
      logger.warn("Missing username");
      logger.response(400, Date.now() - startTime);
      res.status(400).json({ error: "Username is required" });
      return;
    }

    if (!oldToken || typeof oldToken !== "string") {
      logger.warn("Missing old token");
      logger.response(400, Date.now() - startTime);
      res.status(400).json({ error: "Old token is required" });
      return;
    }

    const username = rawUsername.toLowerCase();

    // Check if user exists
    const userData = await getStoredUserRecord(redis, username);
    if (!userData) {
      logger.warn("User not found", { username });
      logger.response(404, Date.now() - startTime);
      res.status(404).json({ error: "User not found" });
      return;
    }

    // Banned accounts cannot renew a session, even via a grace-period token.
    if (isUserBanned(userData)) {
      logger.warn("Refresh rejected for banned user", { username });
      logger.response(403, Date.now() - startTime);
      res.status(403).json({ error: "This account has been banned." });
      return;
    }

    // Validate old token (allow expired for grace period refresh)
    const validationResult = await validateAuth(redis, username, oldToken, {
      allowExpired: true,
    });
    if (!validationResult.valid) {
      logger.warn("Invalid authentication token", { username });
      logger.response(401, Date.now() - startTime);
      res.status(401).json({ error: "Invalid authentication token" });
      return;
    }

    if (validationResult.expired) {
      // Grace-period tokens are strictly single-use and must never re-extend
      // the grace window.
      const consumed = await deleteLastValidToken(redis, username, oldToken);
      if (!consumed) {
        logger.warn("Grace-period token already consumed", { username });
        logger.response(401, Date.now() - startTime);
        res.status(401).json({ error: "Invalid authentication token" });
        return;
      }
    } else {
      // Rotating an active token: store it once for the grace window and delete active key.
      await storeLastValidToken(
        redis,
        username,
        oldToken,
        Date.now(),
        TOKEN_GRACE_PERIOD
      );
      await deleteToken(redis, oldToken, username);
    }

    // Generate new token
    const newToken = generateAuthToken();
    await storeToken(redis, username, newToken);

    res.setHeader("Set-Cookie", buildSetAuthCookie(username, newToken));
    logger.info("Token refreshed successfully", { username });
    logger.response(200, Date.now() - startTime);
    res.status(200).json({ refreshed: true });
  }
);
