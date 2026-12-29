import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  awaitEpubBookReady,
  awaitPromiseWithTimeout,
  EPUB_FONTS_SETTLE_TIMEOUT_MS,
  hasValidBookOriginRect,
  reflowEpubAfterFontsSettle,
  resizeEpubRenditionSafely,
  resolveEpubRenditionSpread,
} from "../../../src/apps/books/utils/booksReader";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");

describe("Books stuck-loading recovery", () => {
  test("reflowEpubAfterFontsSettle does not hang when document.fonts.ready never settles (detached iframe / stalled font import)", async () => {
    const calls: string[] = [];
    const neverSettlingFonts = new Promise<void>(() => {});

    const reflowed = await reflowEpubAfterFontsSettle({
      fontsReady: neverSettlingFonts,
      fontsTimeoutMs: 5,
      rendition: {
        spread: (spread, min) => calls.push(`spread:${spread}:${min}`),
        clear: () => calls.push("clear"),
        display: (target) => {
          calls.push(`display:${target}`);
        },
      },
      spread: "none",
      minSpreadWidth: 560,
      target:
        "epubcfi(/6/4!/4[BK7066X]/2[_idContainer001]/2[_idParaDest-1]/2/2[kobo.1.1]/1:0)",
      rebuildViews: true,
      isActive: () => true,
    });

    expect(reflowed).toBe(true);
    expect(calls).toEqual([
      "spread:none:560",
      "clear",
      "display:epubcfi(/6/4!/4[BK7066X]/2[_idContainer001]/2[_idParaDest-1]/2/2[kobo.1.1]/1:0)",
    ]);
  });

  test("reflowEpubAfterFontsSettle proceeds cleanly if fontsReady rejects", async () => {
    const calls: string[] = [];

    const reflowed = await reflowEpubAfterFontsSettle({
      fontsReady: Promise.reject(new Error("font set torn down")),
      fontsTimeoutMs: 50,
      rendition: {
        spread: (spread) => calls.push(`spread:${spread}`),
        display: (target) => {
          calls.push(`display:${target}`);
        },
      },
      spread: "auto",
      minSpreadWidth: 560,
      target: "chapter-1.xhtml",
      isActive: () => true,
    });

    expect(reflowed).toBe(true);
    expect(calls).toEqual(["spread:auto", "display:chapter-1.xhtml"]);
  });

  test("reflowEpubAfterFontsSettle syncs host resize from 637 -> 646 and ignores subpixel jitter", async () => {
    const calls: string[] = [];

    const resizedReflow = await reflowEpubAfterFontsSettle({
      fontsReady: new Promise<void>(() => {}),
      fontsTimeoutMs: 5,
      rendition: {
        manager: { _stageSize: { width: 637, height: 481 } },
        spread: (spread) => calls.push(`spread:${spread}`),
        resize: (width, height) => calls.push(`resize:${width}x${height}`),
        clear: () => calls.push("clear"),
        display: (target) => {
          calls.push(`display:${target}`);
        },
      },
      spread: "none",
      minSpreadWidth: 560,
      target: "epubcfi(/6/4!/4[BK7066X]/1:0)",
      rebuildViews: true,
      getLatestHostSize: () => ({ width: 646, height: 481 }),
      isActive: () => true,
    });

    expect(resizedReflow).toBe(true);
    expect(calls).toEqual([
      "spread:none",
      "resize:646x481",
      "clear",
      "display:epubcfi(/6/4!/4[BK7066X]/1:0)",
    ]);

    const subpixelCalls: string[] = [];
    const subpixelReflow = await reflowEpubAfterFontsSettle({
      fontsReady: Promise.resolve(),
      rendition: {
        manager: { _stageSize: { width: 637, height: 481 } },
        spread: (spread) => subpixelCalls.push(`spread:${spread}`),
        resize: (width, height) =>
          subpixelCalls.push(`resize:${width}x${height}`),
        display: (target) => {
          subpixelCalls.push(`display:${target}`);
        },
      },
      spread: "always",
      minSpreadWidth: 560,
      target: "chapter-1.xhtml",
      getLatestHostSize: () => ({ width: 637.40625, height: 481 }),
      isActive: () => true,
    });

    expect(subpixelReflow).toBe(true);
    expect(subpixelCalls).toEqual(["spread:always", "display:chapter-1.xhtml"]);
  });

  test("reflowEpubAfterFontsSettle falls back to section href when primary CFI redisplay fails after clear", async () => {
    const calls: string[] = [];

    const reflowed = await reflowEpubAfterFontsSettle({
      fontsReady: Promise.resolve(),
      rendition: {
        spread: (spread) => calls.push(`spread:${spread}`),
        clear: () => calls.push("clear"),
        display: (target) => {
          calls.push(`display:${target}`);
          if (target === "epubcfi(/6/4!/4[BK7066X]/1:0)") {
            return Promise.reject(new Error("stale CFI"));
          }
          return Promise.resolve();
        },
      },
      spread: "none",
      minSpreadWidth: 560,
      target: "epubcfi(/6/4!/4[BK7066X]/1:0)",
      fallbackTarget: "BK7066X.xhtml",
      displayTimeoutMs: 50,
      rebuildViews: true,
      isActive: () => true,
    });

    expect(reflowed).toBe(true);
    expect(calls).toEqual([
      "spread:none",
      "clear",
      "display:epubcfi(/6/4!/4[BK7066X]/1:0)",
      "display:BK7066X.xhtml",
    ]);
  });

  test("resizeEpubRenditionSafely skips sub-1px jitter and invalid dimensions", () => {
    const calls: string[] = [];
    const rendition = {
      manager: { _stageSize: { width: 637, height: 481 } },
      resize: (w?: number, h?: number) => calls.push(`resize:${w}x${h}`),
      display: (target?: string | number) => calls.push(`display:${target}`),
    };

    expect(resizeEpubRenditionSafely(rendition, 637.40625, 481)).toBe(false); // pragma: allowlist secret
    expect(resizeEpubRenditionSafely(rendition, 0, 481)).toBe(false); // pragma: allowlist secret
    expect(resizeEpubRenditionSafely(rendition, Number.NaN, 481)).toBe(false); // pragma: allowlist secret
    expect(calls).toEqual([]);
  });

  test("resizeEpubRenditionSafely recovers when resize clears views before location.start is populated", () => {
    const calls: string[] = [];
    let viewCount = 1;
    const rendition = {
      manager: { _stageSize: { width: 637, height: 481 } },
      location: undefined,
      // Mimics epub.js `Views` object (has `.length`, not an Array).
      views: () => ({ length: viewCount }),
      resize: (w?: number, h?: number, cfi?: string) => {
        calls.push(`resize:${w}x${h}:${cfi ?? ""}`);
        viewCount = 0; // epub.js DefaultViewManager.resize() calls this.clear()
      },
      display: (target?: string | number) => {
        calls.push(`display:${target}`);
      },
    };

    const didResize = resizeEpubRenditionSafely(
      rendition,
      646,
      481,
      "BK7066X.xhtml"
    );

    expect(didResize).toBe(true);
    expect(calls).toEqual([
      "resize:646x481:BK7066X.xhtml",
      "display:BK7066X.xhtml",
    ]);
  });

  test("resizeEpubRenditionSafely does not double-display when location.start is already populated", () => {
    const calls: string[] = [];
    const rendition = {
      manager: { _stageSize: { width: 637, height: 481 } },
      location: { start: { cfi: "epubcfi(/6/4!/4/2/1:0)" } },
      views: () => ({ length: 0 }),
      resize: (w?: number, h?: number, cfi?: string) => {
        calls.push(`resize:${w}x${h}:${cfi ?? ""}`);
      },
      display: (target?: string | number) => {
        calls.push(`display:${target}`);
      },
    };

    const didResize = resizeEpubRenditionSafely(
      rendition,
      646,
      481,
      "BK7066X.xhtml"
    );

    expect(didResize).toBe(true);
    expect(calls).toEqual(["resize:646x481:epubcfi(/6/4!/4/2/1:0)"]);
  });

  test("awaitEpubBookReady resolves normally, rejects on openFailed, and times out on hung book.ready", async () => {
    let detached = false; // pragma: allowlist secret
    await awaitEpubBookReady(
      {
        ready: Promise.resolve(),
        on: () => {},
        off: () => {
          detached = true;
        },
      },
      50
    );
    expect(detached).toBe(true);

    let emitOpenFailed: ((err?: unknown) => void) | undefined;
    const openFailedPromise = awaitEpubBookReady(
      {
        ready: new Promise(() => {}),
        on: (event, handler) => {
          if (event === "openFailed") emitOpenFailed = handler;
        },
        off: () => {},
      },
      500
    );
    emitOpenFailed?.(new Error("corrupt zip"));
    await expect(openFailedPromise).rejects.toThrow("corrupt zip");

    await expect(
      awaitEpubBookReady({ ready: new Promise(() => {}) }, 5)
    ).rejects.toThrow("EPUB book.ready timed out");
  });

  test("awaitPromiseWithTimeout returns timeout for hung promises and settled for resolved/rejected promises", async () => {
    expect(await awaitPromiseWithTimeout(new Promise(() => {}), 5)).toBe(
      "timeout"
    );
    expect(await awaitPromiseWithTimeout(Promise.resolve("ok"), 50)).toBe(
      "settled"
    );
    expect(
      await awaitPromiseWithTimeout(Promise.reject(new Error("boom")), 50)
    ).toBe("settled");
  });

  test("resolveEpubRenditionSpread forces single-column spread for vertical layout regardless of columnMode", () => {
    expect(resolveEpubRenditionSpread("double", "vertical")).toBe("none");
    expect(resolveEpubRenditionSpread("auto", "vertical")).toBe("none");
    expect(resolveEpubRenditionSpread("single", "vertical")).toBe("none");

    expect(resolveEpubRenditionSpread("double", "book")).toBe("always");
    expect(resolveEpubRenditionSpread("auto", "book")).toBe("auto");
    expect(resolveEpubRenditionSpread("single", "book")).toBe("none");
  });

  test("hasValidBookOriginRect rejects zero-sized rects so cover overlay is never stranded", () => {
    expect(hasValidBookOriginRect(null)).toBe(false); // pragma: allowlist secret
    expect(hasValidBookOriginRect(undefined)).toBe(false); // pragma: allowlist secret
    expect(hasValidBookOriginRect({ width: 0, height: 160 })).toBe(false); // pragma: allowlist secret
    expect(hasValidBookOriginRect({ width: 104, height: 0 })).toBe(false); // pragma: allowlist secret
    expect(hasValidBookOriginRect({ width: 104, height: 160 })).toBe(true);
  });

  test("BooksReaderPane and BookFlightOverlay wire stuck-loading safeguards", () => {
    const readerSource = readFileSync(
      path.join(ROOT, "src/apps/books/components/BooksReaderPane.tsx"),
      "utf8"
    );
    const flightSource = readFileSync(
      path.join(ROOT, "src/apps/books/components/BookFlightOverlay.tsx"),
      "utf8"
    );

    expect(EPUB_FONTS_SETTLE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(readerSource).toContain("awaitEpubBookReady");
    expect(readerSource).toContain("EPUB_FONTS_SETTLE_TIMEOUT_MS");
    expect(readerSource).toContain("resolveEpubRenditionSpread");
    expect(readerSource).toContain("resizeEpubRenditionSafely");
    expect(readerSource).toContain("if (!isReadyRef.current) return;");
    expect(readerSource).toContain(
      "host.clientWidth < 2 || host.clientHeight < 2"
    );
    expect(readerSource).toContain("if (!hasValidBookOriginRect(originRect))");
    expect(flightSource).toMatch(/return \(\) => \{\s*finished = true;/);
  });
});
