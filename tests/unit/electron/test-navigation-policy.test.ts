import { describe, expect, test } from "bun:test";
import {
  classifyNavigation,
  isAppleAuthUrl,
  isInAppNavigation,
  isSafeExternalUrl,
  isTrustedAppUrl,
} from "../../../electron/navigation-policy";

const PROD_ORIGIN = "https://os.ryo.lu";

describe("electron navigation policy", () => {
  test("isSafeExternalUrl allows only http, https, and mailto", () => {
    expect(isSafeExternalUrl("https://example.com/path")).toBe(true);
    expect(isSafeExternalUrl("http://example.com")).toBe(true);
    expect(isSafeExternalUrl("mailto:test@example.com")).toBe(true);

    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl("smb://attacker.example/share")).toBe(false);
    expect(isSafeExternalUrl("ms-msdt:/id PCWDiagnostic")).toBe(false);
    expect(isSafeExternalUrl("search-ms:query=foo")).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<h1>x</h1>")).toBe(false);
    expect(isSafeExternalUrl("custom-scheme://launch")).toBe(false);
    expect(isSafeExternalUrl("not a url")).toBe(false);
  });

  test("isInAppNavigation restricts localhost to unpackaged/dev mode", () => {
    expect(isInAppNavigation("https://os.ryo.lu/chats", PROD_ORIGIN, false)).toBe(true);
    expect(isInAppNavigation("http://localhost:5173/", PROD_ORIGIN, false)).toBe(false);
    expect(isInAppNavigation("http://127.0.0.1:3000/", PROD_ORIGIN, false)).toBe(false);
    expect(isInAppNavigation("http://sub.localhost:8080/", PROD_ORIGIN, false)).toBe(false);

    expect(isInAppNavigation("http://localhost:5173/", PROD_ORIGIN, true)).toBe(true);
    expect(isInAppNavigation("http://127.0.0.1:3000/", PROD_ORIGIN, true)).toBe(true);
    expect(isInAppNavigation("http://sub.localhost:8080/", PROD_ORIGIN, true)).toBe(true);
    expect(isInAppNavigation("file://localhost/etc/passwd", PROD_ORIGIN, true)).toBe(false);
  });

  test("isAppleAuthUrl requires https", () => {
    expect(isAppleAuthUrl("https://apple.com/auth")).toBe(true);
    expect(isAppleAuthUrl("https://idmsa.apple.com/IDMSWebAuth")).toBe(true);
    expect(isAppleAuthUrl("http://idmsa.apple.com/IDMSWebAuth")).toBe(false);
    expect(isAppleAuthUrl("https://evil-apple.com/auth")).toBe(false);
  });

  test("isTrustedAppUrl rejects about:blank and non-app origins", () => {
    expect(isTrustedAppUrl("https://os.ryo.lu/", PROD_ORIGIN, false)).toBe(true);
    expect(isTrustedAppUrl("about:blank", PROD_ORIGIN, false)).toBe(false);
    expect(isTrustedAppUrl("about:blank#hash", PROD_ORIGIN, false)).toBe(false);
    expect(isTrustedAppUrl("https://idmsa.apple.com/", PROD_ORIGIN, false)).toBe(false);
    expect(isTrustedAppUrl("http://localhost:5173/", PROD_ORIGIN, false)).toBe(false);
  });

  test("classifyNavigation denies dangerous URI schemes instead of opening externally", () => {
    expect(classifyNavigation("https://os.ryo.lu/app", PROD_ORIGIN, false)).toBe("allow-in-app");
    expect(classifyNavigation("https://idmsa.apple.com/", PROD_ORIGIN, false)).toBe("allow-in-app");
    expect(classifyNavigation("about:blank", PROD_ORIGIN, false)).toBe("allow-in-app");
    expect(classifyNavigation("https://github.com/ryo", PROD_ORIGIN, false)).toBe("open-external");
    expect(classifyNavigation("mailto:hello@ryo.lu", PROD_ORIGIN, false)).toBe("open-external");
    expect(classifyNavigation("file:///System/Applications/Calculator.app", PROD_ORIGIN, false)).toBe("deny");
    expect(classifyNavigation("smb://10.0.0.1/share", PROD_ORIGIN, false)).toBe("deny");
    expect(classifyNavigation("ms-msdt:/id", PROD_ORIGIN, false)).toBe("deny");
  });
});
