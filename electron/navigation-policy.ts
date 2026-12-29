const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function isInAppNavigation(
  url: string,
  appOrigin: string,
  allowLocalhost: boolean
): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.origin === appOrigin) {
      return true;
    }
    if (!allowLocalhost) {
      return false;
    }
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname.endsWith(".localhost"))
    );
  } catch {
    return false;
  }
}

/**
 * Apple sign-in domains used by MusicKit JS `authorize()` (Apple Music) and
 * Apple ID. Restricted strictly to HTTPS so plaintext/non-HTTP URLs cannot
 * open privileged in-app popups.
 */
export function isAppleAuthUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return false;
    }
    return (
      parsed.hostname === "apple.com" || parsed.hostname.endsWith(".apple.com")
    );
  } catch {
    return false;
  }
}

/**
 * Blank popups (`window.open("")` / about:blank) are opened by some auth flows
 * before they set the real location.
 */
export function isBlankUrl(url: string): boolean {
  return url === "" || url === "about:blank" || url.startsWith("about:blank#");
}

export function isTrustedAppUrl(
  url: string,
  appOrigin: string,
  allowLocalhost: boolean
): boolean {
  return isInAppNavigation(url, appOrigin, allowLocalhost);
}

export type ExternalNavigationAction =
  | "allow-in-app"
  | "open-external"
  | "deny";

export function classifyNavigation(
  url: string,
  appOrigin: string,
  allowLocalhost: boolean
): ExternalNavigationAction {
  if (
    isInAppNavigation(url, appOrigin, allowLocalhost) ||
    isAppleAuthUrl(url) ||
    isBlankUrl(url)
  ) {
    return "allow-in-app";
  }
  if (isSafeExternalUrl(url)) {
    return "open-external";
  }
  return "deny";
}
