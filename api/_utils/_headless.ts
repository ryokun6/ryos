/**
 * Optional headless-browser rendering used as a fallback by the Internet
 * Explorer proxy (`api/iframe-check.ts`) when a site can't be fetched as plain
 * HTML — typically because it is bot-blocked (Cloudflare/Akamai 403/429) or
 * requires client-side JavaScript to render any content.
 *
 * Every target URL — AND every navigation, redirect, iframe, and subresource
 * request made inside the CDP browser — is validated through the shared SSRF
 * guard (`validatePublicUrl`) so headless rendering cannot be abused to reach
 * cloud metadata, loopback, or private network endpoints.
 */
import { validatePublicUrl } from "./_ssrf.js";

export interface HeadlessRenderResult {
  html: string;
  finalUrl: string;
  provider: "http-template" | "cdp";
}

interface RenderOptions {
  timeoutMs?: number;
  logger?: {
    info: (msg: string, meta?: unknown) => void;
    warn: (msg: string, meta?: unknown) => void;
    error: (msg: string, meta?: unknown) => void;
  };
}

export interface CdpInterceptableRequest {
  url: () => string;
  continue: () => Promise<void>;
  abort: (errorCode?: string) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 25000;

/**
 * Create a Puppeteer `page.on("request")` handler that enforces `validateUrl`
 * on every network request (top-level navigations, redirects, iframes,
 * fetch/XHR, scripts, and assets). Only inline `data:`/`blob:`/`about:blank`
 * URLs bypass network validation; every other scheme or private/internal host
 * is aborted.
 */
export function createCdpRequestInterceptor(
  validateUrl: (rawUrl: string) => Promise<unknown> = validatePublicUrl,
  logger?: RenderOptions["logger"]
): (request: CdpInterceptableRequest) => Promise<void> {
  return async (request: CdpInterceptableRequest) => {
    const reqUrl = request.url();
    if (
      reqUrl === "about:blank" ||
      reqUrl.startsWith("data:") ||
      reqUrl.startsWith("blob:")
    ) {
      await request.continue().catch(() => {});
      return;
    }
    try {
      await validateUrl(reqUrl);
      await request.continue().catch(() => {});
    } catch (err) {
      logger?.warn?.("Headless CDP request blocked by SSRF guard", {
        url: reqUrl,
        error: err instanceof Error ? err.message : String(err),
      });
      await request.abort("blockedbyclient").catch(() => {});
    }
  };
}

/** True when at least one headless render provider is configured. */
export function isHeadlessRenderConfigured(): boolean {
  return Boolean(
    process.env.HEADLESS_RENDER_URL_TEMPLATE?.trim() ||
      process.env.HEADLESS_BROWSER_WS_ENDPOINT?.trim()
  );
}

/**
 * Render a URL to fully-hydrated HTML via the configured provider. Returns
 * `null` when no provider is configured, the URL is blocked, or rendering
 * fails (caller falls back to its normal error handling).
 */
export async function renderUrlToHtml(
  rawUrl: string,
  options: RenderOptions = {}
): Promise<HeadlessRenderResult | null> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, logger } = options;

  if (!isHeadlessRenderConfigured()) return null;

  // SSRF guard — never let the render provider be pointed at internal hosts.
  let target: string;
  try {
    target = (await validatePublicUrl(rawUrl)).toString();
  } catch (err) {
    logger?.warn?.("Headless render target blocked by SSRF guard", err);
    return null;
  }

  // Prefer CDP when configured because we can enforce per-request SSRF
  // interception directly on every redirect and subresource load.
  const wsEndpoint = process.env.HEADLESS_BROWSER_WS_ENDPOINT?.trim();
  if (wsEndpoint) {
    const result = await renderViaCdp(wsEndpoint, target, timeoutMs, logger);
    if (result) return result;
  }

  const template = process.env.HEADLESS_RENDER_URL_TEMPLATE?.trim();
  if (template) {
    const result = await renderViaHttpTemplate(
      template,
      target,
      timeoutMs,
      logger
    );
    if (result) return result;
  }

  return null;
}

async function renderViaHttpTemplate(
  template: string,
  target: string,
  timeoutMs: number,
  logger: RenderOptions["logger"]
): Promise<HeadlessRenderResult | null> {
  const expanded = template
    .replace(/\{url\}/g, encodeURIComponent(target))
    .replace(/\{rawUrl\}/g, target);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { Accept: "text/html,*/*" };
    const authHeader = process.env.HEADLESS_RENDER_AUTH_HEADER?.trim();
    const authToken = process.env.HEADLESS_RENDER_AUTH_TOKEN?.trim();
    if (authHeader && authToken) headers[authHeader] = authToken;

    const res = await fetch(expanded, {
      method: "GET",
      headers,
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      logger?.warn?.(`Headless HTTP render failed: HTTP ${res.status}`);
      return null;
    }
    const html = await res.text();
    if (!html || html.length < 20) {
      logger?.warn?.("Headless HTTP render returned empty body");
      return null;
    }
    logger?.info?.(`Headless HTTP render succeeded (${html.length} bytes)`);
    return { html, finalUrl: target, provider: "http-template" };
  } catch (err) {
    logger?.warn?.("Headless HTTP render error", err);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function renderViaCdp(
  wsEndpoint: string,
  target: string,
  timeoutMs: number,
  logger: RenderOptions["logger"]
): Promise<HeadlessRenderResult | null> {
  let puppeteer: unknown;
  try {
    // Dynamic, optional import: puppeteer-core is only needed for the CDP
    // provider, so installs that don't use it aren't forced to bundle it.
    puppeteer = (await import(/* @vite-ignore */ "puppeteer-core")).default;
  } catch {
    logger?.warn?.(
      "HEADLESS_BROWSER_WS_ENDPOINT is set but puppeteer-core is not installed"
    );
    return null;
  }

  type MinimalBrowser = {
    newPage: () => Promise<MinimalPage>;
    disconnect: () => Promise<void>;
  };
  type MinimalPage = {
    setViewport: (v: { width: number; height: number }) => Promise<void>;
    setRequestInterception: (enabled: boolean) => Promise<void>;
    on: (
      event: "request",
      handler: (req: CdpInterceptableRequest) => void
    ) => void;
    goto: (
      url: string,
      opts: { waitUntil: string; timeout: number }
    ) => Promise<unknown>;
    content: () => Promise<string>;
    url: () => string;
    close: () => Promise<void>;
  };

  const connectable = puppeteer as {
    connect: (opts: {
      browserWSEndpoint: string;
    }) => Promise<MinimalBrowser>;
  };

  let browser: MinimalBrowser | null = null;
  try {
    browser = await connectable.connect({ browserWSEndpoint: wsEndpoint });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    // Intercept EVERY navigation, redirect, iframe, and subresource request
    // and enforce validatePublicUrl() before allowing it to leave the browser.
    await page.setRequestInterception(true);
    const interceptor = createCdpRequestInterceptor(validatePublicUrl, logger);
    page.on("request", (req) => {
      void interceptor(req);
    });

    await page.goto(target, { waitUntil: "networkidle2", timeout: timeoutMs });
    const finalUrl = page.url() || target;
    // Re-validate final navigated URL before returning DOM contents.
    await validatePublicUrl(finalUrl);
    const html = await page.content();
    await page.close();
    logger?.info?.(`Headless CDP render succeeded (${html.length} bytes)`);
    return { html, finalUrl, provider: "cdp" };
  } catch (err) {
    logger?.warn?.("Headless CDP render error", err);
    return null;
  } finally {
    try {
      await browser?.disconnect();
    } catch {
      /* ignore */
    }
  }
}
