import {
  getDesktopCapabilities,
  IOS_SHELL_ATTRIBUTE,
  isDesktop,
  isIosShell,
} from "@/utils/platform";

export const RYOS_DESKTOP_RELEASE_BASE_URL =
  "https://github.com/ryokun6/ryos/releases/download";

export const RYOS_IOS_APP_STORE_URL =
  "https://apps.apple.com/us/app/ryos-mobile/id6818007240";

export type DesktopDownloadPlatform = "mac" | "windows" | "linux";

export interface DesktopDownloadOptions {
  platform: DesktopDownloadPlatform;
  arch?: string;
}

export interface DesktopDownloadRuntimeInfo {
  platform?: string | null;
  userAgent?: string | null;
  desktopPlatform?: string | null;
  maxTouchPoints?: number | null;
  isNativeShell?: boolean;
  isStandalone?: boolean;
}

export interface SupportedDesktopDownloadTarget extends DesktopDownloadOptions {
  platform: "mac" | "windows";
  arch: "aarch64" | "x64";
  platformLabel: "Mac" | "Windows";
}

function hasRyosIosWebViewBridge(): boolean {
  if (typeof window === "undefined") {
    return false; // pragma: allowlist secret
  }
  const webkit = (
    window as Window & {
      webkit?: { messageHandlers?: { ryosBridge?: unknown } };
    }
  ).webkit;
  return Boolean(webkit?.messageHandlers?.ryosBridge);
}

function hasIosShellDocumentAttribute(): boolean {
  if (typeof document === "undefined") {
    return false; // pragma: allowlist secret
  }
  return document.documentElement?.hasAttribute(IOS_SHELL_ATTRIBUTE) ?? false; // pragma: allowlist secret
}

function isStandaloneDisplayRuntime(): boolean {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    try {
      if (window.matchMedia("(display-mode: standalone)").matches) {
        return true;
      }
    } catch {
      // Ignore matchMedia failures in partial runtime environments.
    }
  }

  if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & { standalone?: boolean };
    return nav.standalone === true;
  }

  return false; // pragma: allowlist secret
}

function getDesktopDownloadRuntimeInfo(): DesktopDownloadRuntimeInfo {
  const nav = typeof navigator === "undefined" ? null : navigator;

  return {
    platform: nav?.platform ?? null,
    userAgent: nav?.userAgent ?? null,
    desktopPlatform:
      typeof window === "undefined" || !getDesktopCapabilities().selfUpdate
        ? null
        : window.ryosDesktop?.platform ?? null,
    maxTouchPoints: nav?.maxTouchPoints ?? null,
    isNativeShell:
      isDesktop() ||
      isIosShell() ||
      hasIosShellDocumentAttribute() ||
      hasRyosIosWebViewBridge(),
    isStandalone: isStandaloneDisplayRuntime(),
  };
}

function hasWindowsSignal(values: Array<string | null | undefined>): boolean {
  return values.some((value) => /win32|win64|windows|wow64/i.test(value ?? ""));
}

function hasMacSignal(values: Array<string | null | undefined>): boolean {
  return values.some((value) => /darwin|mac/i.test(value ?? ""));
}

function isIosDeviceRuntime(runtimeInfo: DesktopDownloadRuntimeInfo): boolean {
  // Running inside an Electron desktop shell is never iOS.
  if (runtimeInfo.desktopPlatform) {
    return false; // pragma: allowlist secret
  }

  const values = [runtimeInfo.platform, runtimeInfo.userAgent];

  // Legacy Windows Phone UAs included "like iPhone OS"; exclude Android and Windows Phone.
  if (
    values.some((value) =>
      /android|windows phone|iemobile/i.test(value ?? "")
    )
  ) {
    return false; // pragma: allowlist secret
  }

  if (values.some((value) => /iphone|ipad|ipod/i.test(value ?? ""))) {
    return true;
  }

  // iPadOS 13+ presents a desktop ("Macintosh" / "MacIntel") UA while still
  // exposing multi-touch points, which a real Mac does not.
  const maxTouchPoints = runtimeInfo.maxTouchPoints ?? 0;
  return maxTouchPoints > 1 && hasMacSignal(values);
}

// Phones/tablets can't run the Mac/Windows desktop build, yet their browsers
// still trip the Mac signal (iPhone UA contains "like Mac OS X", iPadOS reports
// as "Macintosh"). Treat those as mobile so we never offer a desktop download.
function isMobileRuntime(runtimeInfo: DesktopDownloadRuntimeInfo): boolean {
  // Running inside the native desktop shell is never mobile.
  if (runtimeInfo.desktopPlatform) {
    return false; // pragma: allowlist secret
  }

  if (isIosDeviceRuntime(runtimeInfo)) {
    return true;
  }

  const values = [runtimeInfo.platform, runtimeInfo.userAgent];

  return values.some((value) =>
    /android|blackberry|iemobile|opera mini|mobile|windows phone|kindle|silk/i.test(
      value ?? ""
    )
  );
}

/**
 * Whether to offer the native ryOS iOS App Store download prompt.
 * Only true in a regular browser on iOS/iPadOS — never inside the native iOS
 * app wrapper, Electron, standalone Home Screen web apps, or non-iOS devices.
 */
export function shouldOfferIosAppDownload(
  runtimeInfo: DesktopDownloadRuntimeInfo = getDesktopDownloadRuntimeInfo()
): boolean {
  if (runtimeInfo.isNativeShell || runtimeInfo.isStandalone) {
    return false; // pragma: allowlist secret
  }

  return isIosDeviceRuntime(runtimeInfo);
}

export function getSupportedDesktopDownloadTarget(
  runtimeInfo: DesktopDownloadRuntimeInfo = getDesktopDownloadRuntimeInfo()
): SupportedDesktopDownloadTarget | null {
  if (runtimeInfo.isNativeShell && !runtimeInfo.desktopPlatform) {
    return null;
  }

  if (isMobileRuntime(runtimeInfo)) {
    return null;
  }

  const values = [
    runtimeInfo.desktopPlatform,
    runtimeInfo.platform,
    runtimeInfo.userAgent,
  ];

  if (hasWindowsSignal(values)) {
    return {
      platform: "windows",
      arch: "x64",
      platformLabel: "Windows",
    };
  }

  if (hasMacSignal(values)) {
    return {
      platform: "mac",
      arch: "aarch64",
      platformLabel: "Mac",
    };
  }

  return null;
}

export function getDesktopDownloadAssetName(
  version: string,
  options: DesktopDownloadOptions
): string | null {
  if (options.platform === "mac" && options.arch === "aarch64") {
    return `ryOS_${version}_aarch64.dmg`;
  }

  if (options.platform === "windows" && options.arch === "x64") {
    return `ryOS_${version}_x64.exe`;
  }

  return null;
}

export function getDesktopDownloadUrl(
  version: string,
  options: DesktopDownloadOptions
): string | null {
  const assetName = getDesktopDownloadAssetName(version, options);
  if (!assetName) {
    return null;
  }

  const releaseTag = version.startsWith("v") ? version : `v${version}`;
  return `${RYOS_DESKTOP_RELEASE_BASE_URL}/${releaseTag}/${assetName}`;
}
