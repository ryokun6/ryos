import { describe, expect, test } from "bun:test";
import { apiRequestRaw } from "../../../src/api/core";
import { abortableFetch } from "../../../src/utils/abortableFetch";

describe("abortableFetch", () => {
  test("retries timeout-triggered aborts when retry attempts remain", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      if (attempts === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }

      return new Response("ok", { status: 200 });
    };

    const response = await abortableFetch(
      "/slow-then-ok",
      {
        timeout: 5,
        retry: { maxAttempts: 2, initialDelayMs: 1 },
      },
      { fetch: fetchMock }
    );

    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
  });

  test("does not retry external aborts", async () => {
    const controller = new AbortController();
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      controller.abort();
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    await expect(
      abortableFetch(
        "/externally-aborted",
        {
          signal: controller.signal,
          timeout: 1000,
          retry: { maxAttempts: 2, initialDelayMs: 1 },
        },
        { fetch: fetchMock }
      )
    ).rejects.toThrow("Aborted");
    expect(attempts).toBe(1);
  });

  test("does not retry thrown HTTP status errors", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async () => {
      attempts += 1;
      return new Response("server error", {
        status: 500,
        statusText: "Internal Server Error",
      });
    };

    await expect(
      abortableFetch(
        "/server-error",
        {
          timeout: 1000,
        },
        { fetch: fetchMock }
      )
    ).rejects.toThrow("HTTP 500: Internal Server Error");
    expect(attempts).toBe(1);
  });

  test("does not retry mutating requests without explicit retry config", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    await expect(
      abortableFetch(
        "/mutating-timeout",
        {
          method: "POST",
          timeout: 5,
        },
        { fetch: fetchMock }
      )
    ).rejects.toThrow("Request timed out after 5ms");
    expect(attempts).toBe(1);
  });

  test("retries idempotent requests without explicit retry config", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      if (attempts === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }

      return new Response("ok", { status: 200 });
    };

    const response = await abortableFetch(
      "/idempotent-timeout",
      {
        timeout: 5,
      },
      { fetch: fetchMock }
    );

    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
  });

  test("does not retry NotSupportedError or ERR_INVALID_URL failures", async () => {
    let notSupportedAttempts = 0;
    await expect(
      abortableFetch(
        "/data/filesystem.json",
        {
          timeout: 1000,
          retry: { maxAttempts: 3, initialDelayMs: 5000 },
        },
        {
          fetch: async () => {
            notSupportedAttempts += 1;
            throw new DOMException(
              'Failed to construct \'Request\': Invalid URL "/data/filesystem.json" on document location \'about:blank\'.',
              "NotSupportedError"
            );
          },
        }
      )
    ).rejects.toThrow("Invalid URL");
    expect(notSupportedAttempts).toBe(1);

    let invalidUrlAttempts = 0;
    await expect(
      abortableFetch(
        "/data/applets.json",
        {
          timeout: 1000,
          retry: { maxAttempts: 3, initialDelayMs: 5000 },
        },
        {
          fetch: async () => {
            invalidUrlAttempts += 1;
            const err = new TypeError("fetch() URL is invalid") as TypeError & {
              code?: string;
            };
            err.code = "ERR_INVALID_URL";
            throw err;
          },
        }
      )
    ).rejects.toThrow("fetch() URL is invalid");
    expect(invalidUrlAttempts).toBe(1);
  });

  test("aborts immediately during retry backoff delay", async () => {
    const controller = new AbortController();
    let attempts = 0;

    const promise = abortableFetch(
      "/transient-then-abort",
      {
        signal: controller.signal,
        timeout: 1000,
        retry: {
          maxAttempts: 2,
          initialDelayMs: 30_000,
          onRetry: () => {
            queueMicrotask(() => controller.abort());
          },
        },
      },
      {
        fetch: async () => {
          attempts += 1;
          throw new Error("network down");
        },
      }
    );

    const startedAt = Date.now();
    await expect(promise).rejects.toThrow("Aborted");
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(attempts).toBe(1);
  });
});

describe("apiRequest retry defaults", () => {
  test("retries timed-out GET requests by default", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      if (attempts === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const response = await apiRequestRaw(
      { path: "/api/status", timeout: 5 },
      { fetch: fetchMock }
    );

    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
  });

  test("does not retry timed-out mutating requests by default", async () => {
    let attempts = 0;

    const fetchMock: typeof fetch = async (_input, init) => {
      attempts += 1;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    await expect(
      apiRequestRaw(
        { path: "/api/status", method: "POST", timeout: 5 },
        { fetch: fetchMock }
      )
    ).rejects.toThrow("Request timed out after 5ms");
    expect(attempts).toBe(1);
  });
});
