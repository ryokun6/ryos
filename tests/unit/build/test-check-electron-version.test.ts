import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkElectronVersionFloor,
  parseElectronVersion,
  verifyRepoElectronVersion,
} from "../../../scripts/check-electron-version";

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ryos-electron-floor-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("parseElectronVersion", () => {
  test("parses castlabs GitHub tags with +wvcus build metadata", () => {
    const parsed = parseElectronVersion(
      "github:castlabs/electron-releases#v44.11.6+wvcus"
    );
    expect(parsed).toEqual({
      major: 44,
      minor: 11,
      patch: 6,
      prerelease: null,
      build: "wvcus",
      raw: "44.11.6+wvcus",
    });
  });

  test("parses HTTPS GitHub tags, lockfile descriptors, and SemVer prefixes", () => {
    expect(
      parseElectronVersion(
        "https://github.com/castlabs/electron-releases#v45.3.0+wvcus"
      )
    ).toMatchObject({ major: 45, minor: 3, patch: 0, build: "wvcus" });

    expect(parseElectronVersion("electron@44.11.1")).toMatchObject({
      major: 44,
      minor: 11,
      patch: 1,
      prerelease: null,
    });

    expect(parseElectronVersion("^44.11.1")).toMatchObject({
      major: 44,
      minor: 11,
      patch: 1,
    });

    expect(parseElectronVersion("~45.3.0")).toMatchObject({
      major: 45,
      minor: 3,
      patch: 0,
    });
  });

  test("captures prerelease identifiers separately from build metadata", () => {
    expect(
      parseElectronVersion(
        "github:castlabs/electron-releases#v44.11.1-alpha.1+wvcus"
      )
    ).toEqual({
      major: 44,
      minor: 11,
      patch: 1,
      prerelease: "alpha.1",
      build: "wvcus",
      raw: "44.11.1-alpha.1+wvcus",
    });
  });

  test("returns null for bare commit hashes and unbounded specs", () => {
    expect(
      parseElectronVersion("electron@github:castlabs/electron-releases#3efa981")
    ).toBeNull();
    expect(parseElectronVersion("latest")).toBeNull();
    expect(parseElectronVersion("*")).toBeNull();
    expect(parseElectronVersion("43.x || 44.11.6")).toBeNull();
    expect(parseElectronVersion("")).toBeNull();
  });
});

describe("checkElectronVersionFloor", () => {
  test("rejects anything older than major 44", () => {
    for (const spec of ["43.9.9", "42.0.0+wvcus", "39.8.5"]) {
      const parsed = parseElectronVersion(spec);
      expect(parsed).not.toBeNull();
      const result = checkElectronVersionFloor(parsed!);
      expect(result.status).toBe("fail");
    }
  });

  test("enforces 44.x >= 44.11.1", () => {
    for (const bad of [
      "github:castlabs/electron-releases#v44.9.3+wvcus",
      "github:castlabs/electron-releases#v44.10.1+wvcus",
      "github:castlabs/electron-releases#v44.11.0+wvcus",
      "github:castlabs/electron-releases#v44.11.1-alpha.1+wvcus",
    ]) {
      const parsed = parseElectronVersion(bad)!;
      expect(checkElectronVersionFloor(parsed).status).toBe("fail");
    }

    for (const good of [
      "github:castlabs/electron-releases#v44.11.1+wvcus",
      "github:castlabs/electron-releases#v44.11.6+wvcus",
      "44.11.1",
      "44.12.0",
    ]) {
      const parsed = parseElectronVersion(good)!;
      expect(checkElectronVersionFloor(parsed).status).toBe("ok");
    }
  });

  test("enforces 45.x >= 45.3.0", () => {
    for (const bad of [
      "45.0.0",
      "45.2.9+wvcus",
      "github:castlabs/electron-releases#v45.3.0-beta.1+wvcus",
    ]) {
      const parsed = parseElectronVersion(bad)!;
      expect(checkElectronVersionFloor(parsed).status).toBe("fail");
    }

    for (const good of [
      "45.3.0",
      "github:castlabs/electron-releases#v45.3.0+wvcus",
      "45.3.1",
      "45.4.0",
    ]) {
      const parsed = parseElectronVersion(good)!;
      expect(checkElectronVersionFloor(parsed).status).toBe("ok");
    }
  });

  test("allows major >= 46", () => {
    for (const good of ["46.0.0", "46.1.2+wvcus", "47.0.0"]) {
      const parsed = parseElectronVersion(good)!;
      expect(checkElectronVersionFloor(parsed).status).toBe("ok");
    }
  });
});

describe("verifyRepoElectronVersion", () => {
  test("passes on the current repository checkout", () => {
    const repoRoot = path.resolve(import.meta.dir, "../../..");
    const result = verifyRepoElectronVersion(repoRoot);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checked.length).toBeGreaterThanOrEqual(2);
  });

  test("fails when package.json pins a vulnerable 44.x release", () => {
    withTempDir((dir) => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          devDependencies: {
            electron: "github:castlabs/electron-releases#v44.9.3+wvcus",
          },
        })
      );
      const result = verifyRepoElectronVersion(dir);
      expect(result.ok).toBeFalsy();
      expect(result.errors[0]).toContain("44.9.3+wvcus");
      expect(result.errors[0]).toContain("44.11.1");
    });
  });

  test("fails when bun.lock is stale or resolves a vulnerable registry version", () => {
    withTempDir((dir) => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          devDependencies: {
            electron: "github:castlabs/electron-releases#v44.11.6+wvcus",
          },
        })
      );
      fs.writeFileSync(
        path.join(dir, "bun.lock"),
        `{
          "lockfileVersion": 3,
          "workspaces": {
            "": {
              "devDependencies": {
                "electron": "github:castlabs/electron-releases#v44.9.3+wvcus",
              },
            },
          },
          "packages": {
            "electron": ["electron@44.9.3", "", {}],
          },
        }`
      );
      const result = verifyRepoElectronVersion(dir);
      expect(result.ok).toBeFalsy();
      expect(result.errors.some((e) => e.includes("does not match"))).toBe(true);
      expect(result.errors.some((e) => e.includes("packages.electron"))).toBe(
        true
      );
    });
  });

  test("fails when installed node_modules/electron resolves below the floor", () => {
    withTempDir((dir) => {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({
          devDependencies: {
            electron: "github:castlabs/electron-releases#v44.11.6+wvcus",
          },
        })
      );
      const electronDir = path.join(dir, "node_modules", "electron");
      fs.mkdirSync(electronDir, { recursive: true });
      fs.writeFileSync(
        path.join(electronDir, "package.json"),
        JSON.stringify({ name: "electron", version: "45.2.0+wvcus" })
      );
      const result = verifyRepoElectronVersion(dir);
      expect(result.ok).toBeFalsy();
      expect(
        result.errors.some(
          (e) =>
            e.includes("node_modules/electron/package.json") &&
            e.includes("45.3.0")
        )
      ).toBe(true);
    });
  });
});
