import type { CurlPhysicalDir } from "./booksPageCurl";

export interface EpubPageSnapshot {
  /** Sanitized deep clone of the section iframe's `<html>` element. */
  clonedRoot: HTMLElement;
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

  const iframeWidth = Math.max(iframe.offsetWidth, Math.round(iframeRect.width));
  const iframeHeight = Math.max(
    iframe.offsetHeight,
    Math.round(iframeRect.height)
  );
  const pageDelta =
    typeof layoutDelta === "number" && Number.isFinite(layoutDelta) && layoutDelta > 1
      ? layoutDelta
      : hostRect.width;

  return {
    clonedRoot,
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
 * Paint a captured `EpubPageSnapshot` into a persistent same-origin `about:blank`
 * overlay iframe synchronously without triggering network navigation.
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
    const imported = dstDoc.importNode(snapshot.clonedRoot, true);
    if (dstDoc.documentElement) {
      dstDoc.replaceChild(imported, dstDoc.documentElement);
    } else {
      dstDoc.appendChild(imported);
    }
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
