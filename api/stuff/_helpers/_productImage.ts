import {
  safeFetchWithRedirects,
  validatePublicUrl,
} from "../../_utils/_ssrf.js";

const USER_AGENT = "ryOS-Stuff/1.0 (https://os.ryo.lu)";
export const MAX_PRODUCT_IMAGE_BYTES = 1.5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8000;

/**
 * Read a response stream up to `maxBytes`. Cancels the stream immediately if
 * the payload exceeds the limit so large upstream responses cannot exhaust
 * server memory.
 */
export async function readBoundedResponseBuffer(
  response: Response,
  maxBytes: number
): Promise<Buffer | null> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel errors
      }
      return null;
    }
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.byteLength > 0 && buffer.byteLength <= maxBytes
      ? buffer
      : null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return null;
  return Buffer.concat(chunks, totalBytes);
}

/** Server-side fetch for product cover URLs (avoids browser CORS). */
export async function fetchProductImageAsDataUrl(
  url: string
): Promise<string | undefined> {
  try {
    await validatePublicUrl(url);
    const { response } = await safeFetchWithRedirects(
      url,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "image/*,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
      { maxRedirects: 5 }
    );

    if (!response.ok) return undefined;

    const contentType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!contentType.startsWith("image/")) return undefined;

    const buffer = await readBoundedResponseBuffer(
      response,
      MAX_PRODUCT_IMAGE_BYTES
    );
    if (!buffer) {
      return undefined;
    }

    return `data:${contentType};base64,${buffer.toString("base64")}`;
  } catch {
    return undefined;
  }
}
