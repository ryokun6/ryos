import { describe, expect, test } from "bun:test";

import {
  getDesktopDownloadAssetName,
  getDesktopDownloadUrl,
  getSupportedDesktopDownloadTarget,
  RYOS_IOS_APP_STORE_URL,
  shouldOfferIosAppDownload,
} from "../../../src/utils/desktopDownload";

describe("desktop download URLs", () => {
  test("uses the desktop release tag for macOS Apple Silicon DMGs", () => {
    expect(
      getDesktopDownloadUrl("1.0.5", { platform: "mac", arch: "aarch64" })
    ).toBe(
      "https://github.com/ryokun6/ryos/releases/download/v1.0.5/ryOS_1.0.5_aarch64.dmg"
    );
  });

  test("uses the desktop release tag for Windows x64 installers", () => {
    expect(
      getDesktopDownloadUrl("1.0.5", { platform: "windows", arch: "x64" })
    ).toBe(
      "https://github.com/ryokun6/ryos/releases/download/v1.0.5/ryOS_1.0.5_x64.exe"
    );
  });

  test("maps detected Mac browsers to the Apple Silicon DMG target", () => {
    const target = getSupportedDesktopDownloadTarget({ platform: "MacIntel" });

    expect(target).toEqual({
      platform: "mac",
      arch: "aarch64",
      platformLabel: "Mac",
    });
    expect(target && getDesktopDownloadUrl("1.0.5", target)).toBe(
      "https://github.com/ryokun6/ryos/releases/download/v1.0.5/ryOS_1.0.5_aarch64.dmg"
    );
  });

  test("maps any detected Windows runtime to the x64 installer target", () => {
    for (const runtimeInfo of [
      { platform: "Win32" },
      { platform: "Win64" },
      { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      { desktopPlatform: "win32" },
    ]) {
      const target = getSupportedDesktopDownloadTarget(runtimeInfo);

      expect(target).toEqual({
        platform: "windows",
        arch: "x64",
        platformLabel: "Windows",
      });
      expect(target && getDesktopDownloadUrl("1.0.5", target)).toBe(
        "https://github.com/ryokun6/ryos/releases/download/v1.0.5/ryOS_1.0.5_x64.exe"
      );
    }
  });

  test("does not offer a desktop download on mobile browsers", () => {
    const mobileRuntimes: Array<{
      label: string;
      runtime: Parameters<typeof getSupportedDesktopDownloadTarget>[0];
    }> = [
      {
        label: "iPhone Safari (UA contains 'like Mac OS X')",
        runtime: {
          platform: "iPhone",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
          maxTouchPoints: 5,
        },
      },
      {
        label: "iPadOS Safari masquerading as Macintosh",
        runtime: {
          platform: "MacIntel",
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
          maxTouchPoints: 5,
        },
      },
      {
        label: "Android Chrome",
        runtime: {
          platform: "Linux armv8l",
          userAgent:
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
          maxTouchPoints: 5,
        },
      },
    ];

    for (const { label, runtime } of mobileRuntimes) {
      expect(getSupportedDesktopDownloadTarget(runtime), label).toBeNull();
    }
  });

  test("still offers a desktop download for non-touch Mac and Windows browsers", () => {
    expect(
      getSupportedDesktopDownloadTarget({
        platform: "MacIntel",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        maxTouchPoints: 0,
      })?.platform
    ).toBe("mac");
    expect(
      getSupportedDesktopDownloadTarget({
        platform: "Win32",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        maxTouchPoints: 0,
      })?.platform
    ).toBe("windows");
  });

  test("preserves package-derived versions without hardcoding a release", () => {
    expect(
      getDesktopDownloadUrl("2.3.4", { platform: "mac", arch: "aarch64" })
    ).toBe(
      "https://github.com/ryokun6/ryos/releases/download/v2.3.4/ryOS_2.3.4_aarch64.dmg"
    );
  });

  test("returns no asset for unsupported platforms or architectures", () => {
    expect(
      getDesktopDownloadAssetName("1.0.5", { platform: "mac", arch: "x64" })
    ).toBeNull();
    expect(
      getDesktopDownloadUrl("1.0.5", { platform: "windows", arch: "arm64" })
    ).toBeNull();
    expect(
      getDesktopDownloadUrl("1.0.5", { platform: "linux", arch: "x64" })
    ).toBeNull();
    expect(getSupportedDesktopDownloadTarget({ platform: "Linux x86_64" })).toBeNull();
  });
});

describe("iOS App Store download offer", () => {
  test("points to the ryOS Mobile App Store listing", () => {
    expect(RYOS_IOS_APP_STORE_URL).toBe(
      "https://apps.apple.com/us/app/ryos-mobile/id6818007240"
    );
  });

  test("offers the iOS app in iOS and iPadOS browsers and never conflicts with desktop", () => {
    const iosBrowsers: Array<{
      label: string;
      runtime: Parameters<typeof shouldOfferIosAppDownload>[0];
    }> = [
      {
        label: "iPhone Safari",
        runtime: {
          platform: "iPhone",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
          maxTouchPoints: 5,
        },
      },
      {
        label: "iPhone Chrome",
        runtime: {
          platform: "iPhone",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1",
          maxTouchPoints: 5,
        },
      },
      {
        label: "iPad reporting iPad in UA",
        runtime: {
          platform: "iPad",
          userAgent:
            "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1",
          maxTouchPoints: 5,
        },
      },
      {
        label: "iPadOS reporting as MacIntel with multi-touch",
        runtime: {
          platform: "MacIntel",
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
          maxTouchPoints: 5,
        },
      },
      {
        label: "iPod touch",
        runtime: {
          platform: "iPod",
          userAgent:
            "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1",
          maxTouchPoints: 5,
        },
      },
    ];

    for (const { label, runtime } of iosBrowsers) {
      expect(shouldOfferIosAppDownload(runtime), label).toBe(true);
      expect(getSupportedDesktopDownloadTarget(runtime), `${label} desktop conflict`).toBeNull();
    }
  });

  test("suppresses the iOS offer inside native wrappers, standalone web apps, and non-iOS devices", () => {
    const excludedRuntimes: Array<{
      label: string;
      runtime: Parameters<typeof shouldOfferIosAppDownload>[0];
    }> = [
      {
        label: "native iOS app shell on iPhone",
        runtime: {
          platform: "iPhone",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
          maxTouchPoints: 5,
          isNativeShell: true,
        },
      },
      {
        label: "native iOS app shell on iPadOS",
        runtime: {
          platform: "MacIntel",
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
          maxTouchPoints: 5,
          isNativeShell: true,
        },
      },
      {
        label: "iOS standalone PWA",
        runtime: {
          platform: "iPhone",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
          maxTouchPoints: 5,
          isStandalone: true,
        },
      },
      {
        label: "macOS Safari",
        runtime: {
          platform: "MacIntel",
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
          maxTouchPoints: 0,
        },
      },
      {
        label: "macOS Electron",
        runtime: {
          platform: "MacIntel",
          desktopPlatform: "darwin",
          maxTouchPoints: 0,
          isNativeShell: true,
        },
      },
      {
        label: "Windows touchscreen laptop",
        runtime: {
          platform: "Win32",
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.90 Safari/537.36",
          maxTouchPoints: 10,
        },
      },
      {
        label: "Windows Phone UA containing 'like iPhone OS'",
        runtime: {
          platform: "Win32",
          userAgent:
            "Mozilla/5.0 (Mobile; Windows Phone 8.1; Android 4.0; ARM; Trident/7.0; Touch; rv:11.0; IEMobile/11.0) like iPhone OS 7_0_3 Mac OS X AppleWebKit/537 (KHTML, like Gecko) Mobile Safari/537",
          maxTouchPoints: 5,
        },
      },
      {
        label: "Android Chrome",
        runtime: {
          platform: "Linux armv8l",
          userAgent:
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.90 Mobile Safari/537.36",
          maxTouchPoints: 5,
        },
      },
      {
        label: "Linux touchscreen desktop",
        runtime: {
          platform: "Linux x86_64",
          userAgent:
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.90 Safari/537.36",
          maxTouchPoints: 10,
        },
      },
      {
        label: "SSR / unknown runtime",
        runtime: {},
      },
    ];

    for (const { label, runtime } of excludedRuntimes) {
      expect(shouldOfferIosAppDownload(runtime), label).toBe(false); // pragma: allowlist secret
    }
  });
});
