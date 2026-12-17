import type { CurlPhysicalDir } from "./booksPageCurl";

export interface EpubPageSnapshot {
  /** Sanitized deep clone of the section iframe's `<html>` element with inlined CSS. */
  clonedRoot: HTMLElement;
  /** Document rendering mode of the live section iframe (`CSS1Compat` vs `BackCompat`). */
  compatMode: "CSS1Compat" | "BackCompat";
  /** Already-loaded `FontFace` objects from the live section iframe for frame-0 paint. */
  loadedFontFaces: FontFace[];
  /** Clip viewport (renderHost) bounds relative to `.books-paper-well`. */
  clipLeft: number;
  clipTop: number;
  clipWidth: number;
  clipHeight: number;
  /** Visual offset of the section iframe inside the clip viewport. */
  offsetX: number;
  offsetY: number;
  /** Intrinsic layout size of the multi-column section iframe. */
  iframeWidth: number;
  iframeHeight: number;
  /** Horizontal page stride (px) for one paginated turn within the chapter. */
  pageDelta: number;
}

/**
 * Compute whether shifting a multi-column EPUB chapter snapshot by one page
 * stride along `physicalDir` lands inside the already-rendered chapter iframe.
 *
 * Works identically for LTR and RTL/vertical-rl layouts because pulling from
 * right->left (`physicalDir = 1`) always shifts the iframe strip left (`-delta`)
 * and pulling left->right (`physicalDir = -1`) always shifts it right (`+delta`).
 */
export function resolveSameChapterPeekOffset(
  snapshot: Pick<
    EpubPageSnapshot,
    "offsetX" | "clipWidth" | "iframeWidth" | "pageDelta"
  >,
  physicalDir: CurlPhysicalDir
): number | null {
  const { offsetX, clipWidth, iframeWidth, pageDelta } = snapshot;
  if (
    !Number.isFinite(pageDelta) ||
    pageDelta <= 1 ||
    !Number.isFinite(iframeWidth) ||
    iframeWidth <= clipWidth + 2
  ) {
    return null;
  }
  const nextOffsetX = offsetX - physicalDir * pageDelta;
  const viewLeft = -nextOffsetX;
  const viewRight = viewLeft + clipWidth;
  if (viewLeft < -2 || viewRight > iframeWidth + 2) {
    return null;
  }
  return nextOffsetX;
}

/** Create a sibling snapshot shifted by one page stride within the same chapter. */
export function createSameChapterPeekSnapshot(
  snapshot: EpubPageSnapshot,
  physicalDir: CurlPhysicalDir
): EpubPageSnapshot | null {
  const nextOffsetX = resolveSameChapterPeekOffset(snapshot, physicalDir);
  if (nextOffsetX === null) return null;
  return {
    ...snapshot,
    offsetX: nextOffsetX,
  };
}

const SNAPSHOT_TEXT_SIZE_GUARD_CSS =
  "html,body{-webkit-text-size-adjust:100% !important;text-size-adjust:100% !important;}";

const SNAPSHOT_STANDARDS_SHELL_HTML =
  "<!DOCTYPE html><html><head></head><body></body></html>";

function readSheetCssText(sheet: CSSStyleSheet | null | undefined): string | null {
  if (!sheet) return null;
  try {
    const rules = sheet.cssRules;
    if (!rules || rules.length === 0) return "";
    let css = "";
    for (let i = 0; i < rules.length; i++) {
      css += rules[i].cssText + "\n";
    }
    return css;
  } catch {
    return null;
  }
}

/**
 * Synchronously inline live stylesheets (both `<link rel="stylesheet">` blob
 * sheets and `<style>` sheets mutated via `CSSStyleSheet.insertRule()`) into a
 * cloned EPUB `<html>` tree so snapshot iframes paint with identical typography
 * and pagination on frame 0 without async stylesheet fetches or dropped rules.
 */
export function inlineSnapshotStylesheets(
  srcDoc: Document,
  clonedRoot: HTMLElement
): void {
  const selector = 'style, link[rel~="stylesheet" i]';
  const srcNodes = srcDoc.querySelectorAll<HTMLStyleElement | HTMLLinkElement>(
    selector
  );
  const dstNodes = clonedRoot.querySelectorAll<
    HTMLStyleElement | HTMLLinkElement
  >(selector);

  const count = Math.min(srcNodes.length, dstNodes.length);
  for (let i = 0; i < count; i++) {
    const srcNode = srcNodes[i];
    const dstNode = dstNodes[i];
    const sheet = srcNode.sheet as CSSStyleSheet | null | undefined;
    const cssText = readSheetCssText(sheet);
    if (cssText === null) continue;

    if (srcNode.tagName === "LINK") {
      const styleEl = srcDoc.createElement("style");
      styleEl.setAttribute("data-books-inlined-link", "true");
      if (srcNode.media) styleEl.media = srcNode.media;
      styleEl.textContent = cssText;
      dstNode.replaceWith(styleEl);
    } else if (cssText.length > 0) {
      const existing = dstNode.textContent?.trim() ?? "";
      if (existing.length === 0) {
        // `<style>` populated via `sheet.insertRule()` (e.g. epub.js
        // `addStylesheetRules` / `adjustImages`) has empty `textContent` when
        // cloned; materialize its live rules so they are never lost.
        dstNode.textContent = cssText;
      } else if (sheet) {
        // If rules were appended via `insertRule()` onto a `<style>` that also
        // has static text, replace with the full live `cssRules` serialization
        // unless `@import` is present (keep original `@import` text intact).
        const hasAtImport = existing.includes("@import");
        if (!hasAtImport && cssText.length > existing.length) {
          dstNode.textContent = cssText;
        }
      }
    }
  }

  const head =
    clonedRoot.querySelector("head") ??
    clonedRoot.insertBefore(srcDoc.createElement("head"), clonedRoot.firstChild);

  const adopted = (srcDoc as Document & { adoptedStyleSheets?: CSSStyleSheet[] })
    .adoptedStyleSheets;
  if (adopted && adopted.length > 0) {
    for (const sheet of adopted) {
      const cssText = readSheetCssText(sheet);
      if (cssText) {
        const styleEl = srcDoc.createElement("style");
        styleEl.setAttribute("data-books-adopted-sheet", "true");
        styleEl.textContent = cssText;
        head.appendChild(styleEl);
      }
    }
  }

  const guardStyle = srcDoc.createElement("style");
  guardStyle.setAttribute("data-books-snapshot-guard", "true");
  guardStyle.textContent = SNAPSHOT_TEXT_SIZE_GUARD_CSS;
  head.appendChild(guardStyle);
}

function collectLoadedFontFaces(srcDoc: Document): FontFace[] {
  const faces: FontFace[] = [];
  try {
    const fontSet = srcDoc.fonts;
    if (!fontSet) return faces;
    fontSet.forEach((face) => {
      if (face.status === "loaded") {
        faces.push(face);
      }
    });
  } catch {
    // ignore in environments without FontFaceSet iteration
  }
  return faces;
}

function fontFaceDescriptorKey(face: FontFace): string {
  return `${face.family}|${face.weight}|${face.style}|${face.stretch}|${face.unicodeRange}`;
}

function syncLoadedFontFaces(dstDoc: Document, faces: readonly FontFace[]): void {
  if (faces.length === 0) return;
  try {
    const dstFonts = dstDoc.fonts as
      | (FontFaceSet & { add?: (face: FontFace) => unknown })
      | undefined;
    if (!dstFonts || typeof dstFonts.add !== "function") return;
    const existingKeys = new Set<string>();
    if (typeof dstFonts.forEach === "function") {
      dstFonts.forEach((existing) => {
        if (existing.status === "loaded") {
          existingKeys.add(fontFaceDescriptorKey(existing));
        }
      });
    }
    for (const face of faces) {
      const key = fontFaceDescriptorKey(face);
      if (existingKeys.has(key)) continue;
      try {
        dstFonts.add(face);
        existingKeys.add(key);
      } catch {
        // ignore individual cross-realm or duplicate FontFace errors
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Synchronously snapshot the currently visible epub.js section iframe relative
 * to the reader's `.books-paper-well` container.
 */
export function captureEpubPageSnapshot(
  renderHost: HTMLElement | null,
  paperWell: HTMLElement | null,
  layoutDelta?: number
): EpubPageSnapshot | null {
  if (!renderHost || !paperWell) return null;
  const iframe = renderHost.querySelector<HTMLIFrameElement>("iframe");
  if (!iframe) return null;

  let srcDoc: Document | null = null;
  try {
    srcDoc = iframe.contentDocument;
  } catch {
    return null;
  }
  if (!srcDoc?.documentElement) return null;

  const wellRect = paperWell.getBoundingClientRect();
  const hostRect = renderHost.getBoundingClientRect();
  const iframeRect = iframe.getBoundingClientRect();

  if (
    hostRect.width < 2 ||
    hostRect.height < 2 ||
    iframeRect.width < 2 ||
    iframeRect.height < 2
  ) {
    return null;
  }

  const clonedRoot = srcDoc.documentElement.cloneNode(true) as HTMLElement;
  // Defense-in-depth: never allow scripts inside a snapshot iframe.
  clonedRoot.querySelectorAll("script").forEach((node) => node.remove());
  inlineSnapshotStylesheets(srcDoc, clonedRoot);

  const iframeWidth = Math.max(iframe.offsetWidth, Math.round(iframeRect.width));
  const iframeHeight = Math.max(
    iframe.offsetHeight,
    Math.round(iframeRect.height)
  );
  const pageDelta =
    typeof layoutDelta === "number" && Number.isFinite(layoutDelta) && layoutDelta > 1
      ? layoutDelta
      : hostRect.width;
  const compatMode: "CSS1Compat" | "BackCompat" =
    srcDoc.compatMode === "BackCompat" ? "BackCompat" : "CSS1Compat";

  return {
    clonedRoot,
    compatMode,
    loadedFontFaces: collectLoadedFontFaces(srcDoc),
    clipLeft: hostRect.left - wellRect.left,
    clipTop: hostRect.top - wellRect.top,
    clipWidth: hostRect.width,
    clipHeight: hostRect.height,
    offsetX: iframeRect.left - hostRect.left,
    offsetY: iframeRect.top - hostRect.top,
    iframeWidth,
    iframeHeight,
    pageDelta,
  };
}

/**
 * Paint a captured `EpubPageSnapshot` into a persistent same-origin overlay
 * iframe synchronously without triggering network navigation.
 */
export function mountSnapshotIntoIframe(
  targetIframe: HTMLIFrameElement | null,
  clipBox: HTMLElement | null,
  snapshot: EpubPageSnapshot | null,
  paneOffsetX = 0
): boolean {
  if (!targetIframe || !clipBox || !snapshot) {
    if (clipBox) clipBox.style.display = "none";
    return false;
  }

  let dstDoc: Document | null = null;
  try {
    dstDoc = targetIframe.contentDocument;
  } catch {
    clipBox.style.display = "none";
    return false;
  }
  if (!dstDoc) {
    clipBox.style.display = "none";
    return false;
  }

  try {
    // Match the live EPUB document's standards/quirks mode so `body` width,
    // table font-size inheritance, and font-size keywords match 1:1.
    if (
      snapshot.compatMode === "CSS1Compat" &&
      dstDoc.compatMode !== "CSS1Compat" &&
      typeof dstDoc.open === "function" &&
      typeof dstDoc.write === "function" &&
      typeof dstDoc.close === "function"
    ) {
      dstDoc.open();
      dstDoc.write(SNAPSHOT_STANDARDS_SHELL_HTML);
      dstDoc.close();
    }

    const imported = dstDoc.importNode(snapshot.clonedRoot, true);
    if (dstDoc.documentElement) {
      dstDoc.replaceChild(imported, dstDoc.documentElement);
    } else {
      dstDoc.appendChild(imported);
    }
    syncLoadedFontFaces(dstDoc, snapshot.loadedFontFaces);
  } catch {
    clipBox.style.display = "none";
    return false;
  }

  clipBox.style.display = "block";
  clipBox.style.left = `${(snapshot.clipLeft - paneOffsetX).toFixed(2)}px`;
  clipBox.style.top = `${snapshot.clipTop.toFixed(2)}px`;
  clipBox.style.width = `${snapshot.clipWidth.toFixed(2)}px`;
  clipBox.style.height = `${snapshot.clipHeight.toFixed(2)}px`;

  targetIframe.style.width = `${snapshot.iframeWidth}px`;
  targetIframe.style.height = `${snapshot.iframeHeight}px`;
  targetIframe.style.transform = `translate3d(${snapshot.offsetX.toFixed(2)}px,${snapshot.offsetY.toFixed(2)}px,0)`;
  return true;
}
