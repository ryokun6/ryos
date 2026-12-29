/**
 * Fetch wrapper with timeout, abort support, and optional retry logic
 */

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

class HttpStatusError extends Error {
  constructor(response: Response) {
    super(`HTTP ${response.status}: ${response.statusText}`);
    this.name = "HttpStatusError";
  }
}

function isNonRetryableFetchError(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return true;
  }
  const record =
    err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const name = record && "name" in record ? String(record.name) : "";
  const code = record && "code" in record ? String(record.code) : "";
  return (
    name === "AbortError" ||
    name === "NotSupportedError" ||
    code === "ERR_INVALID_URL"
  );
}

async function waitForRetryDelay(
  delayMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface AbortableFetchOptions extends RequestInit {
  /** Timeout in milliseconds (default: 30000) */
  timeout?: number;
  /** Whether non-2xx responses should throw errors (default: true) */
  throwOnHttpError?: boolean;
  /** Retry configuration */
  retry?: {
    /** Maximum number of attempts (default: 3 when retry is provided) */
    maxAttempts?: number;
    /** Initial delay in milliseconds (default: 1000) */
    initialDelayMs?: number;
    /** Backoff multiplier (default: 2) */
    backoffMultiplier?: number;
    /** Callback when retry occurs */
    onRetry?: (attempt: number, delayMs: number, error: Error) => void;
  };
}

export interface AbortableFetchDependencies {
  fetch: typeof globalThis.fetch;
}

const DEFAULT_ABORTABLE_FETCH_DEPENDENCIES: AbortableFetchDependencies = {
  fetch: (input, init) => globalThis.fetch(input, init),
};

/**
 * Fetch with timeout and abort support
 * Optionally supports retry with exponential backoff
 */
export async function abortableFetch(
  url: string,
  options: AbortableFetchOptions = {},
  dependencies: AbortableFetchDependencies = DEFAULT_ABORTABLE_FETCH_DEPENDENCIES
): Promise<Response> {
  const {
    timeout = 60000,
    throwOnHttpError = true,
    retry,
    signal: externalSignal,
    ...fetchOptions
  } = options;

  const method = (fetchOptions.method ?? "GET").toUpperCase();
  const defaultMaxAttempts = retry
    ? 3
    : IDEMPOTENT_METHODS.has(method)
      ? 2
      : 1;
  const maxAttempts = retry?.maxAttempts ?? defaultMaxAttempts;
  const initialDelayMs = retry?.initialDelayMs ?? 1000;
  const backoffMultiplier = retry?.backoffMultiplier ?? 2;

  let attempt = 1;

  while (attempt <= maxAttempts) {
    // Create abort controller for this attempt
    const controller = new AbortController();
    // Deterministic flag so the catch block can distinguish a timeout-triggered
    // abort from an intentional external-signal cancellation. We do NOT rely on
    // `fetch` forwarding `controller.abort(reason)` to the rejection because
    // that is not guaranteed across runtimes (e.g. Bun/Vite).
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);

    // Combine external signal with our controller
    // Use a named handler so we can remove it later to prevent memory leaks
    let abortHandler: (() => void) | undefined;
    if (externalSignal) {
      // If external signal aborts, abort our controller too
      abortHandler = () => controller.abort();
      externalSignal.addEventListener("abort", abortHandler);
    }

    try {
      const response = await dependencies.fetch(url, {
        credentials: "include",
        ...fetchOptions,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      // Clean up event listener to prevent memory leaks
      if (abortHandler && externalSignal) {
        externalSignal.removeEventListener("abort", abortHandler);
      }

      if (throwOnHttpError && !response.ok) {
        throw new HttpStatusError(response);
      }

      return response;
    } catch (err) {
      clearTimeout(timeoutId);
      // Clean up event listener to prevent memory leaks
      if (abortHandler && externalSignal) {
        externalSignal.removeEventListener("abort", abortHandler);
      }

      // Timeout path: surface an explicit TimeoutError. Checked before the
      // AbortError branch because the timeout fires via `controller.abort()`,
      // which makes `fetch` reject with an AbortError.
      if (timedOut) {
        const timeoutError = new Error(
          `Request timed out after ${timeout}ms`
        );
        timeoutError.name = "TimeoutError";
        if (attempt >= maxAttempts) {
          throw timeoutError;
        }

        const delayMs =
          initialDelayMs * Math.pow(backoffMultiplier, attempt - 1);
        retry?.onRetry?.(attempt, delayMs, timeoutError);

        await waitForRetryDelay(delayMs, externalSignal ?? undefined);

        attempt++;
        continue;
      }

      // Don't retry on intentional cancellations, HTTP status errors, or
      // deterministic invalid-URL / unsupported-request errors (e.g. relative
      // URLs against happy-dom's about:blank or bare runtimes).
      if (isNonRetryableFetchError(err)) {
        throw err;
      }

      // If this was the last attempt, throw the error
      if (attempt >= maxAttempts) {
        throw err;
      }

      // Calculate delay for next retry
      const delayMs = initialDelayMs * Math.pow(backoffMultiplier, attempt - 1);
      retry?.onRetry?.(attempt, delayMs, err as Error);

      // Wait before retrying
      await waitForRetryDelay(delayMs, externalSignal ?? undefined);

      // Check if aborted during delay
      if (controller.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      attempt++;
    }
  }

  throw new Error("Unreachable: retry loop exhausted");
}
