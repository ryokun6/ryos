import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import {
  PQ_HYBRID_TLS_GROUPS,
  getConfiguredTlsGroups,
  getOutboundTlsOptions,
  resolveServerTlsOptions,
  runtimeSupportsHybridPqTlsGroups,
} from "../../../api/_utils/_tls";

const TLS_ENV_KEYS = [
  "TLS_CERT_FILE",
  "TLS_KEY_FILE",
  "TLS_CA_FILE",
  "TLS_CERT_PEM",
  "TLS_KEY_PEM",
  "TLS_CA_PEM",
  "TLS_PASSPHRASE",
  "TLS_ECDH_CURVE",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of TLS_ENV_KEYS) {
  savedEnv[key] = process.env[key];
}

function clearTlsEnv() {
  for (const key of TLS_ENV_KEYS) {
    delete process.env[key];
  }
}

afterEach(() => {
  for (const key of TLS_ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("post-quantum hybrid TLS configuration", () => {
  test("detects X25519MLKEM768 support on Bun 1.4+ and prefers hybrid groups by default", () => {
    clearTlsEnv();
    expect(runtimeSupportsHybridPqTlsGroups()).toBe(true);
    expect(getConfiguredTlsGroups()).toBe(PQ_HYBRID_TLS_GROUPS);
    expect(getConfiguredTlsGroups().startsWith("X25519MLKEM768:")).toBe(true);

    const outbound = getOutboundTlsOptions();
    expect(outbound.minVersion).toBe("TLSv1.2");
    expect(outbound.ecdhCurve).toBe(PQ_HYBRID_TLS_GROUPS);
  });

  test("honors TLS_ECDH_CURVE override", () => {
    clearTlsEnv();
    process.env.TLS_ECDH_CURVE = "X25519MLKEM768:X25519";
    expect(getConfiguredTlsGroups()).toBe("X25519MLKEM768:X25519");
  });

  test("resolveServerTlsOptions returns null when unset and throws on partial configuration", () => {
    clearTlsEnv();
    expect(resolveServerTlsOptions()).toBeNull();

    process.env.TLS_CERT_PEM = "-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----";
    expect(() => resolveServerTlsOptions()).toThrow(/Incomplete TLS configuration/);
  });

  test("Bun.serve with resolveServerTlsOptions negotiates both X25519MLKEM768 and classical X25519 fallback", async () => {
    clearTlsEnv();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ryos-pq-tls-test-"));
    const keyPath = path.join(tmpDir, "key.pem");
    const certPath = path.join(tmpDir, "cert.pem");

    try {
      execFileSync("openssl", [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
      ], { stdio: "ignore" });

      process.env.TLS_CERT_FILE = certPath;
      process.env.TLS_KEY_FILE = keyPath;

      const serverTls = resolveServerTlsOptions();
      expect(serverTls).not.toBeNull();
      expect(serverTls!.ecdhCurve).toBe(PQ_HYBRID_TLS_GROUPS);

      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        tls: serverTls!,
        fetch() {
          return new Response("pq-tls-ok");
        },
      });

      const probeClient = (ecdhCurve: string) =>
        new Promise<{ ok: boolean; protocol?: string | null; err?: string }>(
          (resolve) => {
            const socket = tls.connect(
              {
                host: "127.0.0.1",
                port: server.port,
                servername: "localhost",
                ca: serverTls!.cert,
                ecdhCurve,
              },
              () => {
                const protocol = socket.getProtocol();
                socket.destroy();
                resolve({ ok: true, protocol });
              }
            );
            socket.on("error", (err) => resolve({ ok: false, err: err.message })); // pragma: allowlist secret
          }
        );

      try {
        // Hybrid PQ-only client MUST succeed over TLS 1.3
        const pqResult = await probeClient("X25519MLKEM768");
        expect(pqResult.ok).toBe(true);
        expect(pqResult.protocol).toBe("TLSv1.3");

        // Classical X25519-only client MUST also succeed (backward compatibility)
        const classicalResult = await probeClient("X25519");
        expect(classicalResult.ok).toBe(true);
      } finally {
        server.stop(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
