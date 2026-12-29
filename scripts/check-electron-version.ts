#!/usr/bin/env bun
/**
 * Guard against vulnerable Electron versions (CVE-2026-125350 / GHSA-rm6p-3338-xx33,
 * libxslt use-after-free).
 *
 * Enforced minimum versions:
 *   - 44.x: >= 44.11.1 (fixed via electron/electron#55709)
 *   - 45.x: >= 45.3.0  (fixed via Chromium 156.0.8078.96)
 *   - < 44: always rejected
 *   - >= 46: allowed
 *
 * Checks package.json, bun.lock (when present), and installed
 * node_modules/electron/package.json (when present).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ELECTRON_MIN_MAJOR = 44;

export const ELECTRON_VERSION_FLOORS: Readonly<
  Record<number, readonly [number, number, number]>
> = {
  44: [44, 11, 1],
  45: [45, 3, 0],
};

export interface ParsedElectronVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
  build: string | null;
  raw: string;
}

export type FloorCheckResult =
  | { status: "ok"; floor: string }
  | { status: "fail"; floor: string; reason: string };

export interface RepoElectronCheckResult {
  ok: boolean;
  checked: Array<{ source: string; specifier: string; version: string }>;
  errors: string[];
}

const SEMVER_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

/**
 * Extract a SemVer version from an Electron dependency specifier, castlabs tag,
 * lockfile descriptor, or package.json version string.
 *
 * Supported examples:
 *   - "github:castlabs/electron-releases#v44.11.6+wvcus"
 *   - "https://github.com/castlabs/electron-releases#v44.11.6+wvcus"
 *   - "electron@44.11.6"
 *   - "44.11.6+wvcus"
 *   - "^44.11.1", "~45.3.0", "v44.11.1"
 *
 * Returns null for loose/unbounded ranges, tags without a SemVer version, or
 * bare git commit hashes.
 */
export function parseElectronVersion(spec: string): ParsedElectronVersion | null {
  const trimmed = spec.trim();
  if (!trimmed) {
    return null;
  }

  let candidate = trimmed;

  // Strip lockfile package prefix (e.g. "electron@44.11.6" or "electron@github:...").
  if (candidate.startsWith("electron@")) {
    candidate = candidate.slice("electron@".length);
  }

  // Extract ref/tag fragment from git/GitHub specs (e.g. "...#v44.11.6+wvcus").
  const hashIndex = candidate.lastIndexOf("#");
  if (hashIndex !== -1) {
    candidate = candidate.slice(hashIndex + 1);
  }

  // Strip single leading range/tag prefix (^, ~, =, v). Reject compound or
  // unbounded ranges (||, *, >, <, spaces) so they cannot bypass the floor.
  candidate = candidate.replace(/^[\^~=v]/, "");
  if (candidate.startsWith("v")) {
    candidate = candidate.slice(1);
  }

  const match = SEMVER_RE.exec(candidate);
  if (!match) {
    return null;
  }

  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
    build: match[5] ?? null,
    raw: candidate,
  };
}

function compareAgainstRelease(
  version: ParsedElectronVersion,
  floor: readonly [number, number, number]
): number {
  const [floorMajor, floorMinor, floorPatch] = floor;
  if (version.major !== floorMajor) {
    return version.major - floorMajor;
  }
  if (version.minor !== floorMinor) {
    return version.minor - floorMinor;
  }
  if (version.patch !== floorPatch) {
    return version.patch - floorPatch;
  }
  // Per SemVer 2.0.0, any prerelease has lower precedence than the release
  // (e.g. 44.11.1-alpha.1 < 44.11.1), while build metadata (+wvcus) is ignored.
  return version.prerelease !== null ? -1 : 0;
}

export function checkElectronVersionFloor(
  version: ParsedElectronVersion
): FloorCheckResult {
  if (version.major < ELECTRON_MIN_MAJOR) {
    return {
      status: "fail",
      floor: `>= ${ELECTRON_MIN_MAJOR}.11.1`,
      reason:
        `Electron ${version.raw} is older than ${ELECTRON_MIN_MAJOR}.x ` +
        `(vulnerable to CVE-2026-125350 / GHSA-rm6p-3338-xx33). ` +
        `Required: >= 44.11.1 (44.x), >= 45.3.0 (45.x), or >= 46.0.0.`,
    };
  }

  const floor = ELECTRON_VERSION_FLOORS[version.major];
  if (floor) {
    const floorStr = floor.join(".");
    if (compareAgainstRelease(version, floor) < 0) {
      return {
        status: "fail",
        floor: `>= ${floorStr}`,
        reason:
          `Electron ${version.raw} is below the ${version.major}.x security floor ` +
          `(>= ${floorStr}, CVE-2026-125350 / GHSA-rm6p-3338-xx33).`,
      };
    }
    return { status: "ok", floor: `>= ${floorStr}` };
  }

  return { status: "ok", floor: ">= 46.0.0" };
}

interface PackageJsonShape {
  version?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

interface BunLockShape {
  workspaces?: Record<
    string,
    {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    }
  >;
  packages?: Record<string, unknown>;
}

function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

function readJsoncFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return Bun.JSONC.parse(raw) as T;
}

export function verifyRepoElectronVersion(
  rootDir: string
): RepoElectronCheckResult {
  const checked: Array<{ source: string; specifier: string; version: string }> =
    [];
  const errors: string[] = [];

  const packageJsonPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(packageJsonPath)) {
    errors.push(`Missing package.json at ${packageJsonPath}`);
    return {
      ok: errors.length === 0,
      checked,
      errors,
    };
  }

  const pkg = readJsonFile<PackageJsonShape>(packageJsonPath);
  const pkgEntries: Array<{ section: "dependencies" | "devDependencies"; spec: string }> =
    [];

  for (const section of ["dependencies", "devDependencies"] as const) {
    const value = pkg[section]?.electron;
    if (typeof value === "string") {
      pkgEntries.push({ section, spec: value });
    }
  }

  if (pkgEntries.length === 0) {
    errors.push(
      "Could not find an 'electron' entry in package.json dependencies or devDependencies."
    );
  }

  for (const { section, spec } of pkgEntries) {
    const source = `package.json (${section}.electron)`;
    const parsed = parseElectronVersion(spec);
    if (!parsed) {
      errors.push(
        `${source}: could not parse an Electron SemVer version from "${spec}".`
      );
      continue;
    }
    const result = checkElectronVersionFloor(parsed);
    checked.push({ source, specifier: spec, version: parsed.raw });
    if (result.status === "fail") {
      errors.push(`${source}: ${result.reason}`);
    }
  }

  const bunLockPath = path.join(rootDir, "bun.lock");
  if (fs.existsSync(bunLockPath)) {
    try {
      const lock = readJsoncFile<BunLockShape>(bunLockPath);
      const rootWorkspace = lock.workspaces?.[""];

      for (const section of ["dependencies", "devDependencies"] as const) {
        const lockSpec = rootWorkspace?.[section]?.electron;
        if (typeof lockSpec !== "string") {
          continue;
        }
        const source = `bun.lock (workspaces[""].${section}.electron)`;
        const pkgSpec = pkg[section]?.electron;
        if (typeof pkgSpec === "string" && lockSpec !== pkgSpec) {
          errors.push(
            `${source}: lockfile specifier "${lockSpec}" does not match package.json "${pkgSpec}".`
          );
        }
        const parsed = parseElectronVersion(lockSpec);
        if (!parsed) {
          errors.push(
            `${source}: could not parse an Electron SemVer version from "${lockSpec}".`
          );
          continue;
        }
        const result = checkElectronVersionFloor(parsed);
        checked.push({ source, specifier: lockSpec, version: parsed.raw });
        if (result.status === "fail") {
          errors.push(`${source}: ${result.reason}`);
        }
      }

      const resolvedEntry = lock.packages?.electron;
      const resolvedDescriptor =
        Array.isArray(resolvedEntry) && typeof resolvedEntry[0] === "string"
          ? resolvedEntry[0]
          : null;
      if (resolvedDescriptor) {
        const parsed = parseElectronVersion(resolvedDescriptor);
        if (parsed) {
          const source = "bun.lock (packages.electron)";
          const result = checkElectronVersionFloor(parsed);
          checked.push({
            source,
            specifier: resolvedDescriptor,
            version: parsed.raw,
          });
          if (result.status === "fail") {
            errors.push(`${source}: ${result.reason}`);
          }
        }
      }
    } catch (error) {
      errors.push(
        `Failed to parse bun.lock: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  const installedPkgPath = path.join(
    rootDir,
    "node_modules",
    "electron",
    "package.json"
  );
  if (fs.existsSync(installedPkgPath)) {
    try {
      const installedPkg = readJsonFile<PackageJsonShape>(installedPkgPath);
      const installedVersion = installedPkg.version;
      const source = "node_modules/electron/package.json (version)";
      if (typeof installedVersion !== "string") {
        errors.push(`${source}: missing string "version" field.`);
      } else {
        const parsed = parseElectronVersion(installedVersion);
        if (!parsed) {
          errors.push(
            `${source}: could not parse an Electron SemVer version from "${installedVersion}".`
          );
        } else {
          const result = checkElectronVersionFloor(parsed);
          checked.push({
            source,
            specifier: installedVersion,
            version: parsed.raw,
          });
          if (result.status === "fail") {
            errors.push(`${source}: ${result.reason}`);
          }
        }
      }
    } catch (error) {
      errors.push(
        `Failed to read node_modules/electron/package.json: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  return {
    ok: errors.length === 0,
    checked,
    errors,
  };
}

if (import.meta.main) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.join(__dirname, "..");
  const result = verifyRepoElectronVersion(rootDir);

  if (!result.ok) {
    console.error("Electron version floor check failed:");
    for (const error of result.errors) {
      console.error(`- ${error}`);
    }
    process.exit(1);
  }

  const summary = result.checked
    .map((entry) => `${entry.source}=${entry.version}`)
    .join(", ");
  console.log(`Electron version floor OK (${summary})`);
}
