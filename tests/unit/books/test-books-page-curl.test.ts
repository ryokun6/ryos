import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  computeDragCurlSlope,
  computePageCurlGeometry,
  evaluateCurlSpring,
  evaluateTapCurlCurve,
  shouldCompleteCurlDrag,
} from "../../../src/apps/books/utils/booksPageCurl";
import {
  inlineSnapshotStylesheets,
  mountSnapshotIntoIframe,
  resolveSameChapterPeekOffset,
  type EpubPageSnapshot,
} from "../../../src/apps/books/utils/booksPageSnapshot";
import {
  BOOKS_SPREAD_MIN_WIDTH,
  buildEpubTheme,
  getReadingPalette,
  resolveEffectiveSpread,
} from "../../../src/apps/books/utils/booksReader";
import { DEFAULT_BOOKS_SETTINGS } from "../../../src/stores/useBooksStore";

describe("Books geometric page-curl engine", () => {
  test("hides curl layers at rest (t = 0) and completion (t = 1)", () => {
    const start = computePageCurlGeometry({
      t: 0,
      slope: 0.1,
      dir: 1,
      edge: 1,
      width: 800,
      height: 600,
      spread: true,
      returning: false,
    });
    expect(start.visible).toBe(false);
    expect(start.bandOpacity).toBe(0);
    expect(start.keptClipPath).toBe("none");

    const end = computePageCurlGeometry({
      t: 1,
      slope: 0.1,
      dir: 1,
      edge: 1,
      width: 800,
      height: 600,
      spread: true,
      returning: false,
    });
    expect(end.visible).toBe(false);
    expect(end.keptClipPath).toBe("inset(100%)");
  });

  test("produces valid fold polygons, reflection matrix, and shadow/gloss bands mid-turn", () => {
    for (const spread of [false, true]) {
      for (const dir of [1, -1] as const) {
        for (const edge of [1, -1] as const) {
          const geom = computePageCurlGeometry({
            t: 0.45,
            slope: 0.14,
            dir,
            edge,
            width: 840,
            height: 620,
            spread,
            returning: false,
          });
          expect(geom.visible).toBe(true);
          expect(geom.keptClipPath.startsWith("polygon(")).toBe(true);
          expect(geom.peeledClipPath.startsWith("polygon(")).toBe(true);
          expect(geom.bentClipPath.startsWith("polygon(")).toBe(true);
          expect(geom.sheetTransform.startsWith("matrix(")).toBe(true);
          expect(geom.castTransform).toContain("translate3d(");
          expect(geom.glossTransform).toContain("rotate(");
          expect(geom.keptClipPath).not.toContain("NaN");
          expect(geom.bentClipPath).not.toContain("NaN");
          expect(geom.sheetTransform).not.toContain("NaN");
          expect(geom.bandOpacity).toBeGreaterThan(0);
          expect(geom.bandOpacity).toBeLessThanOrEqual(1);
          expect(geom.versoOpacity).toBeGreaterThan(0);
        }
      }
    }
  });

  test("handles zero-size containers safely without NaN", () => {
    const geom = computePageCurlGeometry({
      t: 0.5,
      slope: 0.1,
      dir: 1,
      edge: 1,
      width: 0,
      height: 0,
      spread: false,
      returning: false,
    });
    expect(geom.visible).toBe(false);
    expect(geom.sheetTransform).toBe("none");
  });

  test("critically-damped release spring starts at 0 and settles at 1", () => {
    expect(evaluateCurlSpring(0, 0)).toBe(0);
    expect(evaluateCurlSpring(1, 0)).toBe(1);
    const mid = evaluateCurlSpring(0.5, 0);
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(1.08);
    // Higher initial velocity accelerates early progress.
    expect(evaluateCurlSpring(0.25, 3)).toBeGreaterThan(
      evaluateCurlSpring(0.25, 0)
    );
  });

  test("tap curl curve is monotonic in t with zero corner bend at endpoints", () => {
    const start = evaluateTapCurlCurve(0, 400, 600);
    const mid = evaluateTapCurlCurve(0.5, 400, 600);
    const end = evaluateTapCurlCurve(1, 400, 600);
    expect(start.t).toBe(0);
    expect(start.slope).toBe(0);
    expect(mid.t).toBeGreaterThan(0.5);
    expect(mid.slope).toBeGreaterThan(0);
    expect(end.t).toBe(1);
    expect(end.slope).toBeCloseTo(0, 6);
  });

  test("drag release threshold respects travel, velocity flick, and reverse cancellation", () => {
    expect(
      shouldCompleteCurlDrag({
        pos: 0.2,
        velocity: 0,
        distancePx: 80,
        viewportWidth: 600,
      })
    ).toBe(true);

    expect(
      shouldCompleteCurlDrag({
        pos: 0.08,
        velocity: 0.5,
        distancePx: 25,
        viewportWidth: 600,
      })
    ).toBe(true);

    // Dragging strongly backwards cancels even past 17.5% progress.
    expect(
      shouldCompleteCurlDrag({
        pos: 0.4,
        velocity: -0.5,
        distancePx: 180,
        viewportWidth: 600,
      })
    ).toBe(false);

    // Short slow drag snaps back.
    expect(
      shouldCompleteCurlDrag({
        pos: 0.05,
        velocity: 0.05,
        distancePx: 15,
        viewportWidth: 600,
      })
    ).toBe(false);
  });

  test("drag slope stays bounded within [0, 0.88]", () => {
    const flat = computeDragCurlSlope({
      pos: 0.5,
      dx: 120,
      dy: 0,
      leafWidth: 400,
      height: 600,
      edge: 1,
    });
    expect(flat).toBeGreaterThan(0);
    expect(flat).toBeLessThanOrEqual(0.88);

    const steep = computeDragCurlSlope({
      pos: 0.5,
      dx: 40,
      dy: 500,
      leafWidth: 400,
      height: 600,
      edge: 1,
    });
    expect(steep).toBe(0.88);

    const negative = computeDragCurlSlope({
      pos: 0.5,
      dx: 40,
      dy: -500,
      leafWidth: 400,
      height: 600,
      edge: 1,
    });
    expect(negative).toBe(0);
  });

  test("suppresses degenerate sliver polygons and fades shadow bands near fold boundaries", () => {
    for (const t of [0.0001, 0.001, 0.999, 0.9999]) {
      const geom = computePageCurlGeometry({
        t,
        slope: 0.15,
        dir: 1,
        edge: 1,
        width: 800,
        height: 600,
        spread: true,
        returning: false,
      });
      expect(geom.visible).toBe(false);
      expect(geom.bandOpacity).toBe(0);
    }

    // Near-boundary visible frames stay finite, clean, and smoothly faded.
    const nearStart = computePageCurlGeometry({
      t: 0.008,
      slope: 0.05,
      dir: 1,
      edge: 1,
      width: 800,
      height: 600,
      spread: true,
      returning: false,
    });
    expect(nearStart.visible).toBe(true);
    expect(nearStart.bandOpacity).toBeGreaterThan(0);
    expect(nearStart.bandOpacity).toBeLessThan(0.5);
    expect(nearStart.keptClipPath).not.toContain("NaN");
    expect(nearStart.peeledClipPath).not.toContain("NaN");
    expect(nearStart.bentClipPath).not.toContain("NaN");
  });

  test("resolves same-chapter peek offsets safely within chapter iframe bounds", () => {
    const midChapter = {
      offsetX: -1276,
      clipWidth: 638,
      iframeWidth: 3828,
      pageDelta: 638,
    };
    // Pulling forward (dir = 1) shifts left by one stride.
    expect(resolveSameChapterPeekOffset(midChapter, 1)).toBe(-1914);
    // Pulling backward (dir = -1) shifts right by one stride.
    expect(resolveSameChapterPeekOffset(midChapter, -1)).toBe(-638);

    // At the start of a chapter, peeking backward crosses chapter boundary -> null.
    expect(
      resolveSameChapterPeekOffset({ ...midChapter, offsetX: 0 }, -1)
    ).toBeNull();
    // At the end of a chapter, peeking forward crosses chapter boundary -> null.
    expect(
      resolveSameChapterPeekOffset(
        { ...midChapter, offsetX: -(3828 - 638) },
        1
      )
    ).toBeNull();
  });

  test("inlines link stylesheets, insertRule styles, and text-size-adjust guard into snapshots", () => {
    const win = new Window();
    try {
      const doc = win.document as unknown as Document;
      doc.open();
      doc.write(
        '<!DOCTYPE html><html><head>' +
          '<link rel="stylesheet" href="blob:http://localhost/book.css" />' +
          '<style id="epubjs-inserted-css-"></style>' +
          '<style id="epubjs-inserted-css-default">body{font-family:Georgia !important;}</style>' +
          "</head><body><p>Hello</p></body></html>"
      );
      doc.close();

      const linkEl = doc.querySelector("link")!;
      Object.defineProperty(linkEl, "sheet", {
        configurable: true,
        value: {
          cssRules: [
            { cssText: "body { font-size: 1.15em; }" },
            { cssText: "p { text-indent: 1em; }" },
          ],
        },
      });

      const emptyStyleEl = doc.getElementById("epubjs-inserted-css-")!;
      Object.defineProperty(emptyStyleEl, "sheet", {
        configurable: true,
        value: {
          cssRules: [{ cssText: "img { max-width: 400px !important; }" }],
        },
      });

      const cloned = doc.documentElement.cloneNode(true) as HTMLElement;
      inlineSnapshotStylesheets(doc, cloned);

      // Async <link> stylesheet is replaced by a synchronous inline <style>.
      expect(cloned.querySelector("link")).toBeNull();
      const inlinedLink = cloned.querySelector(
        'style[data-books-inlined-link="true"]'
      );
      expect(inlinedLink?.textContent).toContain("font-size: 1.15em");
      expect(inlinedLink?.textContent).toContain("text-indent: 1em");

      // Empty <style> populated via insertRule() has its live rules materialized.
      const materialized = cloned.querySelector("#epubjs-inserted-css-");
      expect(materialized?.textContent).toContain("max-width: 400px !important");

      // Text-size-adjust guard is present so mobile/WebKit never inflates snapshots.
      const guard = cloned.querySelector(
        'style[data-books-snapshot-guard="true"]'
      );
      expect(guard?.textContent).toContain("-webkit-text-size-adjust:100%");
    } finally {
      void win.close();
    }
  });

  test("mountSnapshotIntoIframe promotes BackCompat targets to CSS1Compat and deduplicates FontFaces", () => {
    const win = new Window();
    try {
      const srcDoc = win.document as unknown as Document;
      srcDoc.open();
      srcDoc.write("<!DOCTYPE html><html><head></head><body><p>Page</p></body></html>");
      srcDoc.close();
      const clonedRoot = srcDoc.documentElement.cloneNode(true) as HTMLElement;

      let wroteHtml = "";
      let dstCompatMode: "BackCompat" | "CSS1Compat" = "BackCompat";
      const addedFaces: FontFace[] = [];
      const dstDoc = {
        get compatMode() {
          return dstCompatMode;
        },
        documentElement: srcDoc.createElement("html"),
        open() {},
        write(html: string) {
          wroteHtml = html;
          if (html.includes("<!DOCTYPE html>")) dstCompatMode = "CSS1Compat";
        },
        close() {},
        importNode(node: Node) {
          return node;
        },
        replaceChild(next: Node) {
          this.documentElement = next as HTMLElement;
          return next;
        },
        appendChild(next: Node) {
          this.documentElement = next as HTMLElement;
          return next;
        },
        fonts: {
          forEach(cb: (face: FontFace) => void) {
            addedFaces.forEach(cb);
          },
          add(face: FontFace) {
            addedFaces.push(face);
          },
        },
      };

      const fakeIframe = {
        contentDocument: dstDoc,
        style: { width: "", height: "", transform: "" },
      } as unknown as HTMLIFrameElement;
      const fakeClip = {
        style: { display: "", left: "", top: "", width: "", height: "" },
      } as unknown as HTMLElement;

      const face1 = {
        family: "EB Garamond",
        weight: "400",
        style: "normal",
        stretch: "normal",
        unicodeRange: "U+0-10FFFF",
        status: "loaded",
      } as unknown as FontFace;
      const face1Duplicate = { ...face1 } as unknown as FontFace;

      const snapshot: EpubPageSnapshot = {
        clonedRoot,
        compatMode: "CSS1Compat",
        loadedFontFaces: [face1, face1Duplicate],
        clipLeft: 24,
        clipTop: 16,
        clipWidth: 640,
        clipHeight: 480,
        offsetX: -640,
        offsetY: 0,
        iframeWidth: 1920,
        iframeHeight: 480,
        pageDelta: 640,
      };

      expect(mountSnapshotIntoIframe(fakeIframe, fakeClip, snapshot, 320)).toBe(
        true
      );
      expect(wroteHtml).toContain("<!DOCTYPE html>");
      expect(dstCompatMode).toBe("CSS1Compat");
      expect(addedFaces).toHaveLength(1);
      expect(fakeClip.style.left).toBe("-296.00px");
      expect(fakeIframe.style.transform).toBe("translate3d(-640.00px,0.00px,0)");
    } finally {
      void win.close();
    }
  });

  test("resolveEffectiveSpread collapses double column mode to single when narrow or epub.js reports divisor 1", () => {
    // Narrow host with columnMode = "double" must resolve to 1 (no center gutter over single-column text).
    expect(
      resolveEffectiveSpread({
        columnMode: "double",
        renderHostWidth: BOOKS_SPREAD_MIN_WIDTH - 40,
      })
    ).toBe(1);

    // Wide host with columnMode = "double" resolves to 2.
    expect(
      resolveEffectiveSpread({
        columnMode: "double",
        renderHostWidth: BOOKS_SPREAD_MIN_WIDTH + 40,
      })
    ).toBe(2);

    // Explicit epub.js layoutDivisor = 1 wins even if host width is on the boundary.
    expect(
      resolveEffectiveSpread({
        columnMode: "double",
        renderHostWidth: BOOKS_SPREAD_MIN_WIDTH,
        layoutDivisor: 1,
      })
    ).toBe(1);

    // Single column mode and vertical text always stay 1 even if wide or divisor = 2.
    expect(
      resolveEffectiveSpread({
        columnMode: "single",
        renderHostWidth: 1200,
        layoutDivisor: 2,
      })
    ).toBe(1);
    expect(
      resolveEffectiveSpread({
        columnMode: "double",
        isVerticalText: true,
        renderHostWidth: 1200,
        layoutDivisor: 2,
      })
    ).toBe(1);
  });

  test("buildEpubTheme pins width-independent root and body font sizing with text-size-adjust disabled", () => {
    const rules = buildEpubTheme(
      { ...DEFAULT_BOOKS_SETTINGS, fontSizePct: 125 },
      getReadingPalette("paper")
    );
    expect(rules.html["font-size"]).toBe("16px !important");
    expect(rules.html["-webkit-text-size-adjust"]).toBe("100% !important");
    expect(rules.html["text-size-adjust"]).toBe("100% !important");
    expect(rules.body["font-size"]).toBe("125% !important");
    expect(rules.body["-webkit-text-size-adjust"]).toBe("100% !important");
    expect(rules.body["text-size-adjust"]).toBe("100% !important");
  });
});
