export const BOOKS_EDGE_TAP_RATIO = 0.2;

export type BooksPageTurnDirection = "prev" | "next";
export type BooksEdgeSide = "left" | "right";

interface ResolveBooksEdgeTapDirectionOptions {
  clientX: number;
  viewportWidth: number;
  isVerticalText: boolean;
  hasSelection: boolean;
  isInteractiveTarget: boolean;
}

/**
 * Resolve a short tap near an EPUB page edge into a page turn. Text selection
 * and interactive content always win over navigation.
 */
export function resolveBooksEdgeTapDirection({
  clientX,
  viewportWidth,
  isVerticalText,
  hasSelection,
  isInteractiveTarget,
}: ResolveBooksEdgeTapDirectionOptions): BooksPageTurnDirection | null {
  if (
    hasSelection ||
    isInteractiveTarget ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0
  ) {
    return null;
  }

  const edgeWidth = viewportWidth * BOOKS_EDGE_TAP_RATIO;
  if (clientX <= edgeWidth) {
    return isVerticalText ? "next" : "prev";
  }
  if (clientX >= viewportWidth - edgeWidth) {
    return isVerticalText ? "prev" : "next";
  }
  return null;
}

/**
 * Resolve which outer edge (`"left"` or `"right"`) a pointer event on the
 * `.books-volume` container hit, covering the leather binding surround,
 * stacked leaf edges, paper margin/gutter, and the full 20% edge-tap band with
 * zero dead gap beside the EPUB iframe.
 */
export function resolveBooksOuterEdgeSide({
  xInHost,
  hostWidth,
  sideClearance,
}: {
  xInHost: number;
  hostWidth: number;
  sideClearance: number;
}): BooksEdgeSide | null {
  if (
    !Number.isFinite(xInHost) ||
    !Number.isFinite(hostWidth) ||
    hostWidth <= 0
  ) {
    return null;
  }
  const safeClearance =
    Number.isFinite(sideClearance) && sideClearance > 0 ? sideClearance : 0;
  const edgeZone = Math.min(
    hostWidth * 0.45,
    Math.max(safeClearance + 28, hostWidth * BOOKS_EDGE_TAP_RATIO, 48)
  );
  if (xInHost <= edgeZone) return "left";
  if (xInHost >= hostWidth - edgeZone) return "right";
  return null;
}

/** Convert a physical book edge side into logical turn direction, respecting vertical RTL. */
export function edgeSideToTurnDirection(
  side: BooksEdgeSide,
  isVerticalText: boolean
): BooksPageTurnDirection {
  if (side === "right") {
    return isVerticalText ? "prev" : "next";
  }
  return isVerticalText ? "next" : "prev";
}
