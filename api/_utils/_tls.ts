/**
 * Post-quantum hybrid TLS configuration for ryOS standalone server and
 * outbound TLS clients (Redis `rediss://`, APNs HTTP/2, etc.).
 *
 * Bun 1.4.x (BoringSSL) supports hybrid TLS 1.3 key exchange `X25519MLKEM768`
 * (NIST FIPS 203 ML-KEM-768 + X25519). We advertise `X25519MLKEM768` first
 * with classical `X25519:P-256:P-384` fallback so PQ-capable peers negotiate
 * hybrid PQ key exchange while older peers continue connecting seamlessly.
 */

import { constants as cryptoConstants } from "node:crypto";
import { readFileSync } from "node:fs";
import tls from "node:tls";

export const PQ_HYBRID_TLS_GROUPS = "X25519MLKEM768:X25519:P-256:P-384";
export const CLASSICAL_FALLBACK_TLS_GROUPS = "X25519:P-256:P-384";

const LEGACY_TLS_DISABLE_FLAGS =
  (cryptoConstants.SSL_OP_NO_TLSv1 ?? 0) |
  (cryptoConstants.SSL_OP_NO_TLSv1_1 ?? 0);

let cachedRuntimeSupportsPqGroups: boolean | null = null;

/**
 * Probe whether the current TLS stack accepts `X25519MLKEM768` in `ecdhCurve`.
 */
export function runtimeSupportsHybridPqTlsGroups(): boolean {
  if (cachedRuntimeSupportsPqGroups !== null) {
    return cachedRuntimeSupportsPqGroups;
  }
  try {
    tls.createSecureContext({ ecdhCurve: PQ_HYBRID_TLS_GROUPS });
    cachedRuntimeSupportsPqGroups = true;
  } catch {
    cachedRuntimeSupportsPqGroups = false; // pragma: allowlist secret
  }
  return cachedRuntimeSupportsPqGroups;
}

/**
 * Resolve the TLS key-exchange group list. Honors `TLS_ECDH_CURVE` when set,
 * otherwise prefers `X25519MLKEM768:X25519:P-256:P-384` when supported.
 */
export function getConfiguredTlsGroups(): string {
  const override = process.env.TLS_ECDH_CURVE?.trim();
  if (override) {
    return override;
  }
  return runtimeSupportsHybridPqTlsGroups()
    ? PQ_HYBRID_TLS_GROUPS
    : CLASSICAL_FALLBACK_TLS_GROUPS;
}

export interface StandaloneServerTlsConfig {
  cert: string;
  key: string;
  ca?: string;
  passphrase?: string;
  ecdhCurve: string;
  secureOptions: number;
}

function readOptionalPem(fileEnv: string, pemEnv: string): string | null {
  const inline = process.env[pemEnv]?.trim();
  if (inline) return inline;
  const filePath = process.env[fileEnv]?.trim();
  if (filePath) {
    return readFileSync(filePath, "utf8");
  }
  return null;
}

/**
 * Build `Bun.serve({ tls })` options when direct TLS termination is configured
 * via `TLS_CERT_FILE` + `TLS_KEY_FILE` (or `TLS_CERT_PEM` + `TLS_KEY_PEM`).
 *
 * Returns `null` when direct TLS is not configured (the default when running
 * behind Coolify / Traefik / Cloudflare / Nginx / Caddy). Throws if only one of
 * cert/key is configured so misconfigurations fail fast at boot.
 */
export function resolveServerTlsOptions(): StandaloneServerTlsConfig | null {
  const hasCert = Boolean(
    process.env.TLS_CERT_FILE?.trim() || process.env.TLS_CERT_PEM?.trim()
  );
  const hasKey = Boolean(
    process.env.TLS_KEY_FILE?.trim() || process.env.TLS_KEY_PEM?.trim()
  );

  if (!hasCert && !hasKey) {
    return null;
  }
  if (!hasCert || !hasKey) {
    throw new Error(
      "Incomplete TLS configuration: set both TLS_CERT_FILE (or TLS_CERT_PEM) and TLS_KEY_FILE (or TLS_KEY_PEM)."
    );
  }

  const cert = readOptionalPem("TLS_CERT_FILE", "TLS_CERT_PEM")!;
  const key = readOptionalPem("TLS_KEY_FILE", "TLS_KEY_PEM")!;
  const ca = readOptionalPem("TLS_CA_FILE", "TLS_CA_PEM");
  const passphrase = process.env.TLS_PASSPHRASE?.trim() || undefined;

  return {
    cert,
    key,
    ...(ca ? { ca } : {}),
    ...(passphrase ? { passphrase } : {}),
    ecdhCurve: getConfiguredTlsGroups(),
    secureOptions: LEGACY_TLS_DISABLE_FLAGS,
  };
}

export interface OutboundTlsOptions {
  minVersion: "TLSv1.2";
  ecdhCurve: string;
}

/**
 * Outbound TLS client options preferring hybrid `X25519MLKEM768` over TLS 1.2+.
 */
export function getOutboundTlsOptions(): OutboundTlsOptions {
  return {
    minVersion: "TLSv1.2",
    ecdhCurve: getConfiguredTlsGroups(),
  };
}
