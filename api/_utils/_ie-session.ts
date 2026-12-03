/**
 * Optional cookie/session passthrough for the Internet Explorer proxy
 * (`api/iframe-check.ts`). Entirely env-gated behind `IE_PROXY_SESSIONS=1`
 * (default OFF) or admin debug opt-in (`ieSessions=1`), because forwarding
 * cookies to third-party sites has privacy implications.
 *
 * `ie_psid` cookies are HMAC-SHA256 signed by the server so unauthenticated
 * callers cannot forge arbitrary cookie-jar IDs to bypass the feature flag /
 * admin gate or allocate Redis keys.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ApiRequest, ApiResponse } from "./api-types.js";
import type { Redis } from "./redis.js";
import { redisKey, sha256RedisIdentifier } from "../../src/shared/redisKeys.js";

const COOKIE_NAME = "ie_psid";
const JAR_TTL_SECONDS = 60 * 60; // 1 hour
const MAX_JAR_COOKIES = 50;

let fallbackProcessSecret: string | null = null;

function getIeSessionSecret(): string {
  const configured =
    process.env.IE_SESSION_SECRET?.trim() ||
    process.env.PUSHER_SECRET?.trim() ||
    process.env.REDIS_KV_REST_API_TOKEN?.trim();
  if (configured) return configured;
  if (!fallbackProcessSecret) {
    fallbackProcessSecret = randomBytes(32).toString("hex");
  }
  return fallbackProcessSecret;
}

function signSessionId(id: string): string {
  return createHmac("sha256", getIeSessionSecret())
    .update(`ie-psid:${id}`)
    .digest("hex")
    .slice(0, 32);
}

export function formatSignedIeSessionId(id: string): string {
  return `${id}.${signSessionId(id)}`;
}

export function verifySignedIeSessionId(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id) || !/^[a-f0-9]{32}$/.test(sig)) {
    return null;
  }
  const expected = signSessionId(id);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  return id;
}

export function areIeProxySessionsEnabled(): boolean {
  const raw = process.env.IE_PROXY_SESSIONS?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

function readCookie(req: ApiRequest, name: string): string | null {
  const header = req.headers["cookie"];
  const cookieHeader = Array.isArray(header) ? header.join("; ") : header;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

/**
 * Read and verify the server-signed proxy-session id from the request.
 * Forged/unsigned `ie_psid` cookies are ignored so callers cannot bypass the
 * `IE_PROXY_SESSIONS` / admin gate.
 */
export function readIeSessionId(req: ApiRequest): string | null {
  const value = readCookie(req, COOKIE_NAME);
  if (!value) return null;
  return verifySignedIeSessionId(value);
}

/** Mint a new signed session id and set it as a first-party HttpOnly cookie. */
export function ensureIeSessionCookie(
  req: ApiRequest,
  res: ApiResponse
): string {
  const existing = readIeSessionId(req);
  if (existing) return existing;
  const id = randomUUID();
  const signed = formatSignedIeSessionId(id);
  const secure =
    process.env.AUTH_COOKIE_SECURE === "1" ||
    (process.env.APP_PUBLIC_ORIGIN || "").startsWith("https://") ||
    process.env.NODE_ENV === "production";
  const attrs = [
    `${COOKIE_NAME}=${signed}`,
    "Path=/api",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${JAR_TTL_SECONDS}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
  // Preserve any Set-Cookie already queued.
  const prev = res.getHeader("Set-Cookie");
  if (Array.isArray(prev)) {
    res.setHeader("Set-Cookie", [...prev, attrs]);
  } else if (typeof prev === "string") {
    res.setHeader("Set-Cookie", [prev, attrs]);
  } else {
    res.setHeader("Set-Cookie", attrs);
  }
  return id;
}

async function jarKey(psid: string, host: string): Promise<string> {
  return redisKey(
    "cache",
    "ie",
    "session",
    await sha256RedisIdentifier(psid),
    await sha256RedisIdentifier(host.toLowerCase())
  );
}

function parseUrlInfo(url: string): { host: string; isHttps: boolean } | null {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname.toLowerCase(),
      isHttps: parsed.protocol === "https:",
    };
  } catch {
    return null;
  }
}

function isCookieDomainAllowedForHost(host: string, domainAttr: string): boolean {
  const normalized = domainAttr.trim().toLowerCase().replace(/^\.+/, "");
  if (!normalized || !normalized.includes(".")) return false;
  return host === normalized || host.endsWith(`.${normalized}`);
}

interface StoredJarCookie {
  value: string;
  secure?: boolean;
}

function parseJar(raw: unknown): Record<string, StoredJarCookie> {
  if (!raw) return {};
  try {
    const parsed = (
      typeof raw === "string" ? JSON.parse(raw) : raw
    ) as Record<string, unknown>;
    const result: Record<string, StoredJarCookie> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!k) continue;
      if (typeof v === "string") {
        result[k] = { value: v };
      } else if (v && typeof v === "object" && typeof (v as StoredJarCookie).value === "string") {
        result[k] = {
          value: (v as StoredJarCookie).value,
          secure: Boolean((v as StoredJarCookie).secure),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** Build a `Cookie` header from the stored jar for the target host. */
export async function loadIeCookieHeader(
  redis: Redis,
  psid: string,
  url: string
): Promise<string | null> {
  const info = parseUrlInfo(url);
  if (!info) return null;
  try {
    const raw = await redis.get(await jarKey(psid, info.host));
    if (!raw) return null;
    const jar = parseJar(raw);
    const pairs = Object.entries(jar)
      .filter(([k, entry]) => k && (!entry.secure || info.isHttps))
      .map(([k, entry]) => `${k}=${entry.value}`);
    return pairs.length ? pairs.join("; ") : null;
  } catch {
    return null;
  }
}

/** Merge upstream Set-Cookie values into the per-host jar, honoring Domain/Secure. */
export async function saveIeCookies(
  redis: Redis,
  psid: string,
  url: string,
  setCookies: string[]
): Promise<void> {
  if (!setCookies.length) return;
  const info = parseUrlInfo(url);
  if (!info) return;
  try {
    const key = await jarKey(psid, info.host);
    const raw = await redis.get(key);
    const jar = parseJar(raw);

    for (const cookie of setCookies) {
      const segments = cookie.split(";");
      const firstSegment = segments[0] ?? "";
      const eq = firstSegment.indexOf("=");
      if (eq === -1) continue;
      const name = firstSegment.slice(0, eq).trim();
      const value = firstSegment.slice(eq + 1).trim();
      if (!name) continue;

      let domainAttr: string | null = null;
      let isSecureCookie = false;
      let isExpired = value === "";

      for (const attr of segments.slice(1)) {
        const trimmed = attr.trim();
        const lower = trimmed.toLowerCase();
        if (lower === "secure") {
          isSecureCookie = true;
        } else if (lower.startsWith("domain=")) {
          domainAttr = trimmed.slice("domain=".length).trim();
        } else if (
          /^max-age=0(\b|$)/.test(lower) ||
          lower.startsWith("max-age=-") ||
          lower.includes("expires=thu, 01 jan 1970")
        ) {
          isExpired = true;
        }
      }

      if (domainAttr !== null && !isCookieDomainAllowedForHost(info.host, domainAttr)) {
        continue;
      }

      if (isExpired) {
        delete jar[name];
      } else {
        jar[name] = { value, ...(isSecureCookie ? { secure: true } : {}) };
      }
    }

    // Bound the jar size to avoid unbounded growth from chatty sites.
    const entries = Object.entries(jar).slice(-MAX_JAR_COOKIES);
    const bounded = Object.fromEntries(entries);
    await redis.set(key, bounded, { ex: JAR_TTL_SECONDS });
  } catch {
    /* best-effort; never block the proxy on cookie persistence */
  }
}
