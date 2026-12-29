import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  getDesktopCapabilities,
  hasDesktopWindowChrome,
  IOS_SHELL_ATTRIBUTE,
  isDesktop,
  isIosShell,
  resolveDesktopCapabilities,
} from "../../../src/utils/platform";
import { getMenubarWindowChromeLayout } from "../../../src/components/layout/menu-bar/menubarWindowChrome";
import { getShortcutPlatform } from "../../../src/utils/shortcuts";
import {
  getSupportedDesktopDownloadTarget,
  shouldOfferIosAppDownload,
} from "../../../src/utils/desktopDownload";
import { assignGlobal } from "../../helpers/assign-global";

const ELECTRON_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ryOS/1.0.5 Chrome/140.0.0.0 Electron/42.5.2 Safari/537.36";
const IOS_WKWEBVIEW_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

describe("resolveDesktopCapabilities", () => {
  test("no bridge means no shell features", () => {
    expect(resolveDesktopCapabilities(undefined, ELECTRON_MAC_UA)).toEqual({
      windowChrome: false,
      windowShortcuts: false,
      selfUpdate: false,
    });
  });

  test("explicit Electron capabilities are honored", () => {
    expect(
      resolveDesktopCapabilities(
        {
          capabilities: {
            windowChrome: true,
            windowShortcuts: true,
            selfUpdate: true,
          },
        },
        IOS_WKWEBVIEW_UA
      )
    ).toEqual({ windowChrome: true, windowShortcuts: true, selfUpdate: true });
  });

  test("omitted capability keys default to false", () => {
    expect(
      resolveDesktopCapabilities({ capabilities: {} }, ELECTRON_MAC_UA)
    ).toEqual({ windowChrome: false, windowShortcuts: false, selfUpdate: false });
  });

  test("legacy Electron bridges without capabilities keep desktop behavior", () => {
    expect(resolveDesktopCapabilities({}, ELECTRON_MAC_UA)).toEqual({
      windowChrome: true,
      windowShortcuts: true,
      selfUpdate: true,
    });
  });

  test("a non-Electron bridge without capabilities (iOS wrapper) gets none", () => {
    expect(resolveDesktopCapabilities({}, IOS_WKWEBVIEW_UA)).toEqual({
      windowChrome: false,
      windowShortcuts: false,
      selfUpdate: false,
    });
  });
});

describe("menubar window chrome layout", () => {
  const electronMac = {
    hasWindowChrome: true,
    isPhone: false,
    isWindowsPlatform: false,
    isMacTheme: true,
    isFullscreen: false,
  };

  test("Electron macOS keeps the drag spacer and traffic-light clearance", () => {
    expect(getMenubarWindowChromeLayout(electronMac)).toEqual({
      showWindowDragRegion: true,
      needsTrafficLightClearance: true,
    });
  });

  test("Electron fullscreen and Windows keep the drag spacer without clearance", () => {
    expect(
      getMenubarWindowChromeLayout({ ...electronMac, isFullscreen: true })
    ).toEqual({ showWindowDragRegion: true, needsTrafficLightClearance: false });
    expect(
      getMenubarWindowChromeLayout({ ...electronMac, isWindowsPlatform: true })
    ).toEqual({ showWindowDragRegion: true, needsTrafficLightClearance: false });
  });

  test("a phone-width touch viewport never gets the flex-1 drag spacer", () => {
    expect(
      getMenubarWindowChromeLayout({ ...electronMac, isPhone: true })
        .showWindowDragRegion
    ).toBe(false);
  });

  test("mobile wrapper (bridge without window chrome) gets neither", () => {
    for (const isPhone of [true, false]) {
      expect(
        getMenubarWindowChromeLayout({
          ...electronMac,
          hasWindowChrome: false,
          isPhone,
        })
      ).toEqual({ showWindowDragRegion: false, needsTrafficLightClearance: false });
    }
  });

  test("plain browsers at any width get neither", () => {
    expect(
      getMenubarWindowChromeLayout({
        ...electronMac,
        hasWindowChrome: false,
      })
    ).toEqual({ showWindowDragRegion: false, needsTrafficLightClearance: false });
  });
});

describe("runtime bridge consumers", () => {
  const g = globalThis as Record<string, unknown>;
  let hadWindow = false;
  let originalWindowDescriptor: PropertyDescriptor | undefined;
  let originalBridge: unknown;
  let hadBridge = false;
  let originalWebkit: unknown;
  let hadWebkit = false; // pragma: allowlist secret
  let originalMatchMedia: unknown;
  let hadMatchMedia = false; // pragma: allowlist secret
  let hadDocument = false; // pragma: allowlist secret
  let originalDocumentDescriptor: PropertyDescriptor | undefined;
  let hadIosShellAttr = false; // pragma: allowlist secret
  let originalNavigatorDescriptor: PropertyDescriptor | undefined;

  function setUserAgent(
    userAgent: string,
    platform: string,
    maxTouchPoints: number,
    extras: Record<string, unknown> = {}
  ) {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { userAgent, platform, maxTouchPoints, ...extras },
    });
  }

  function setBridge(bridge: unknown) {
    (g.window as Record<string, unknown>).ryosDesktop = bridge;
  }

  beforeEach(() => {
    originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    hadWindow = "window" in g && g.window !== undefined;
    if (!hadWindow) {
      assignGlobal("window", {});
    }
    const win = g.window as Record<string, unknown>;
    hadBridge = "ryosDesktop" in win;
    originalBridge = win.ryosDesktop;
    hadWebkit = "webkit" in win;
    originalWebkit = win.webkit;
    hadMatchMedia = "matchMedia" in win;
    originalMatchMedia = win.matchMedia;
    originalDocumentDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "document"
    );
    hadDocument = "document" in g && g.document !== undefined;
    hadIosShellAttr =
      hadDocument &&
      Boolean(
        (g.document as Document).documentElement?.hasAttribute(IOS_SHELL_ATTRIBUTE)
      );
    originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "navigator"
    );
  });

  afterEach(() => {
    const win = g.window as Record<string, unknown> | undefined;
    if (win) {
      if (hadBridge) {
        win.ryosDesktop = originalBridge;
      } else {
        delete win.ryosDesktop;
      }
      if (hadWebkit) {
        win.webkit = originalWebkit;
      } else {
        delete win.webkit;
      }
      if (hadMatchMedia) {
        win.matchMedia = originalMatchMedia;
      } else {
        delete win.matchMedia;
      }
    }
    if (originalDocumentDescriptor) {
      Object.defineProperty(globalThis, "document", originalDocumentDescriptor);
      if (hadDocument && !hadIosShellAttr) {
        (g.document as Document).documentElement?.removeAttribute(
          IOS_SHELL_ATTRIBUTE
        );
      }
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
    if (!hadWindow) {
      if (originalWindowDescriptor) {
        Object.defineProperty(globalThis, "window", originalWindowDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    }
    if (originalNavigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", originalNavigatorDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  test("iOS wrapper bridge is detected but exposes no desktop window features", () => {
    setUserAgent(IOS_WKWEBVIEW_UA, "iPhone", 5);
    setBridge({ platform: "ios" });

    expect(isDesktop()).toBe(true);
    expect(isIosShell()).toBe(true);
    expect(hasDesktopWindowChrome()).toBe(false);
    expect(getDesktopCapabilities().windowShortcuts).toBe(false);
    expect(getDesktopCapabilities().selfUpdate).toBe(false);
  });

  test("iOS wrapper uses navigator hints for shortcut labels, not the bridge platform", () => {
    setUserAgent(IOS_WKWEBVIEW_UA, "iPhone", 5);
    setBridge({ platform: "ios" });

    expect(getShortcutPlatform()).toBe("mac");
  });

  test("iOS wrapper is never offered a desktop download", () => {
    setUserAgent(IOS_WKWEBVIEW_UA, "iPhone", 5);
    setBridge({ platform: "darwin" });

    expect(isIosShell()).toBe(false);
    expect(getSupportedDesktopDownloadTarget()).toBeNull();
  });

  test("Electron on Windows still reports its own platform", () => {
    setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Electron/42.5.2 Safari/537.36",
      "Win32",
      0
    );
    setBridge({ platform: "win32" });

    expect(isIosShell()).toBe(false);
    expect(hasDesktopWindowChrome()).toBe(true);
    expect(getShortcutPlatform()).toBe("other");
    expect(getSupportedDesktopDownloadTarget()?.platform).toBe("windows");
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret
  });

  test("iOS native shell and standalone modes suppress the iOS browser download prompt", () => {
    const iosSafariUa =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    const win = g.window as Record<string, unknown>;
    delete win.ryosDesktop;
    delete win.webkit;

    // Plain iOS Safari offers the iOS app and not the desktop app
    setUserAgent(iosSafariUa, "iPhone", 5);
    expect(shouldOfferIosAppDownload()).toBe(true);
    expect(getSupportedDesktopDownloadTarget()).toBeNull();

    // Native iOS app bridge (`window.ryosDesktop.platform === "ios"`)
    setBridge({ platform: "ios" });
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret
    expect(getSupportedDesktopDownloadTarget()).toBeNull();
    delete win.ryosDesktop;

    // WKWebView `ryosBridge` message handler even without `window.ryosDesktop`
    win.webkit = { messageHandlers: { ryosBridge: {} } };
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret
    delete win.webkit;

    // `<html data-ios-shell>` marker attribute
    assignGlobal("document", {
      documentElement: {
        hasAttribute: (attr: string) => attr === IOS_SHELL_ATTRIBUTE,
        removeAttribute: () => {},
      },
    });
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret
    Reflect.deleteProperty(globalThis, "document");

    // iOS Safari standalone PWA (`navigator.standalone === true`)
    setUserAgent(iosSafariUa, "iPhone", 5, { standalone: true });
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret

    // Standard `display-mode: standalone` media query
    setUserAgent(iosSafariUa, "iPhone", 5);
    win.matchMedia = (query: string) => ({
      matches: query === "(display-mode: standalone)",
    });
    expect(shouldOfferIosAppDownload()).toBe(false); // pragma: allowlist secret
  });

  test("iPadOS desktop-mode Safari offers the iOS app and suppresses desktop download", () => {
    const win = g.window as Record<string, unknown>;
    delete win.ryosDesktop;
    delete win.webkit;
    setUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "MacIntel",
      5
    );

    expect(shouldOfferIosAppDownload()).toBe(true);
    expect(getSupportedDesktopDownloadTarget()).toBeNull();
  });
});
