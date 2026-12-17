import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateOrReservedIp } from "./_ip.js";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.google.internal.",
  "169.254.169.254",
  "169.254.170.2",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".local",
  ".internal",
  ".localhost",
  ".home.arpa",
];
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const REDIRECT_TO_GET_STATUSES = new Set([301, 302, 303]);

export class SsrfBlockedError extends Error {
  readonly code = "SSRF_BLOCKED";
}

const isBlockedHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTNAMES.has(normalized)) return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
};

const stripIpLiteralBrackets = (hostname: string): string => {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
};

const resolveAndValidateHostname = async (
  hostname: string
): Promise<string[]> => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (!records.length) {
    throw new SsrfBlockedError("DNS lookup failed for URL");
  }
  const blockedRecord = records.find((record) =>
    isPrivateOrReservedIp(record.address)
  );
  if (blockedRecord) {
    throw new SsrfBlockedError("Private or reserved IPs are not allowed");
  }
  // Prefer IPv4: many container networks have no IPv6 egress.
  return [
    ...records.filter((r) => r.family === 4),
    ...records.filter((r) => r.family !== 4),
  ].map((r) => r.address);
};

export interface ValidatedPublicTarget {
  url: URL;
  /**
   * Validated addresses to connect to. Empty when the URL host is already an
   * IP literal (the URL itself is the pinned target).
   */
  addresses: string[];
}

export const validatePublicTarget = async (
  rawUrl: string
): Promise<ValidatedPublicTarget> => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL format");
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new SsrfBlockedError("Only HTTP and HTTPS URLs are allowed");
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("URL credentials are not allowed");
  }

  const hostname = parsed.hostname.toLowerCase();

  if (!hostname) {
    throw new SsrfBlockedError("URL hostname is missing");
  }

  if (isBlockedHostname(hostname)) {
    throw new SsrfBlockedError("Blocked hostname");
  }

  const ipLiteral = stripIpLiteralBrackets(hostname);
  if (isIP(ipLiteral)) {
    if (isPrivateOrReservedIp(ipLiteral)) {
      throw new SsrfBlockedError("Private or reserved IPs are not allowed");
    }
    return { url: parsed, addresses: [] };
  }

  const addresses = await resolveAndValidateHostname(hostname);

  return { url: parsed, addresses };
};

export const validatePublicUrl = async (rawUrl: string): Promise<URL> =>
  (await validatePublicTarget(rawUrl)).url;

const MAX_PINNED_ADDRESS_ATTEMPTS = 3;

/**
 * Fetch `target.url` while connecting only to one of the addresses that were
 * validated, so a DNS answer that changes between validation and connect
 * (DNS rebinding) cannot redirect the request to an internal host. The
 * original hostname is kept for the Host header and TLS SNI / certificate
 * verification (Bun's `tls.serverName`).
 */
export const fetchPinned = async (
  target: ValidatedPublicTarget,
  init: RequestInit
): Promise<Response> => {
  if (target.addresses.length === 0) {
    return fetch(target.url.toString(), init);
  }

  const headers = new Headers(init.headers);
  headers.set("Host", target.url.host);
  const serverName = target.url.hostname;

  let lastError: unknown;
  for (const address of target.addresses.slice(0, MAX_PINNED_ADDRESS_ATTEMPTS)) {
    const pinnedUrl = new URL(target.url.toString());
    pinnedUrl.hostname = isIP(address) === 6 ? `[${address}]` : address;
    try {
      return await fetch(pinnedUrl.toString(), {
        ...init,
        headers,
        ...(target.url.protocol === "https:"
          ? { tls: { serverName } }
          : {}),
      } as RequestInit);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError;
};

const readSetCookies = (headers: Headers): string[] => {
  // `getSetCookie` returns each Set-Cookie header separately (undici / Bun);
  // fall back to the (comma-joined) single header on older runtimes.
  const maybe = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof maybe.getSetCookie === "function") {
    return maybe.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
};

export const safeFetchWithRedirects = async (
  initialUrl: string,
  init: RequestInit,
  options: { maxRedirects?: number } = {}
): Promise<{
  response: Response;
  finalUrl: string;
  redirectChain: string[];
  /** Set-Cookie headers collected across every hop (including the final one). */
  setCookies: string[];
  /** Set-Cookie headers grouped by the hop URL that emitted them. */
  setCookiesByHop: Array<{ url: string; setCookies: string[] }>;
}> => {
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = initialUrl;
  let currentInit: RequestInit = { ...init, redirect: "manual" };
  const redirectChain: string[] = [];
  const setCookies: string[] = [];
  const setCookiesByHop: Array<{ url: string; setCookies: string[] }> = [];

  for (let attempt = 0; attempt <= maxRedirects; attempt += 1) {
    const target = await validatePublicTarget(currentUrl);
    const validatedUrl = target.url;
    const response = await fetchPinned(target, {
      ...currentInit,
      redirect: "manual",
    });

    // Collect cookies set at every hop along with the hop URL that emitted
    // them so callers can attribute cookies strictly to each origin.
    const hopCookies = readSetCookies(response.headers);
    if (hopCookies.length > 0) {
      setCookies.push(...hopCookies);
      setCookiesByHop.push({
        url: validatedUrl.toString(),
        setCookies: hopCookies,
      });
    }

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      const location = response.headers.get("location") as string;
      const nextUrl = new URL(location, validatedUrl).toString();
      redirectChain.push(nextUrl);

      try {
        response.body?.cancel();
      } catch {
        // Ignore body cancel errors
      }

      if (attempt === maxRedirects) {
        throw new SsrfBlockedError("Too many redirects");
      }

      if (REDIRECT_TO_GET_STATUSES.has(response.status)) {
        currentInit = {
          ...currentInit,
          method: "GET",
          body: undefined,
        };
      }

      currentUrl = nextUrl;
      continue;
    }

    return {
      response,
      finalUrl: validatedUrl.toString(),
      redirectChain,
      setCookies,
      setCookiesByHop,
    };
  }

  throw new SsrfBlockedError("Too many redirects");
};
