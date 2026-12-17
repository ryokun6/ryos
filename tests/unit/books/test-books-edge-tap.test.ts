import { describe, expect, test } from "bun:test";
import {
  BOOKS_EDGE_TAP_RATIO,
  edgeSideToTurnDirection,
  resolveBooksEdgeTapDirection,
  resolveBooksOuterEdgeSide,
} from "../../../src/apps/books/utils/booksEdgeTap";

const base = {
  viewportWidth: 1000,
  isVerticalText: false,
  hasSelection: false,
  isInteractiveTarget: false,
};

describe("Books edge-tap navigation", () => {
  test("turns horizontal pages only within the edge regions", () => {
    expect(
      resolveBooksEdgeTapDirection({ ...base, clientX: 100 })
    ).toBe("prev");
    expect(
      resolveBooksEdgeTapDirection({ ...base, clientX: 900 })
    ).toBe("next");
    expect(
      resolveBooksEdgeTapDirection({ ...base, clientX: 500 })
    ).toBeNull();
    expect(BOOKS_EDGE_TAP_RATIO).toBe(0.2);
  });

  test("reverses physical edges for vertical text", () => {
    expect(
      resolveBooksEdgeTapDirection({
        ...base,
        clientX: 100,
        isVerticalText: true,
      })
    ).toBe("next");
    expect(
      resolveBooksEdgeTapDirection({
        ...base,
        clientX: 900,
        isVerticalText: true,
      })
    ).toBe("prev");
  });

  test("never turns while selecting text or using interactive content", () => {
    expect(
      resolveBooksEdgeTapDirection({
        ...base,
        clientX: 100,
        hasSelection: true,
      })
    ).toBeNull();
    expect(
      resolveBooksEdgeTapDirection({
        ...base,
        clientX: 900,
        isInteractiveTarget: true,
      })
    ).toBeNull();
  });

  test("wires taps inside EPUB documents without parent overlays", async () => {
    const source = await Bun.file(
      "src/apps/books/components/BooksReaderPane.tsx"
    ).text();

    expect(source).toContain(
      'document.addEventListener("click", handleClick)'
    );
    // Edge zones are measured in the parent host's coordinate space — the
    // paginated iframe is wider than the visible page, so its own widths lie.
    expect(source).toContain("const hostRect = host.getBoundingClientRect();");
    expect(source).toContain(
      "frameRect.left + event.clientX - hostRect.left"
    );
    expect(source).toContain("resolveBooksEdgeTapDirection({");
    expect(source).not.toContain('aria-label={isVerticalText ? "Next page"');
    expect(source).not.toContain("w-[14%]");
  });

  test("covers binding surround, leaf edges, and wide margins with no dead gap", () => {
    // Very outer edges (leather rim & stacked leaf edges at x = 2 and x = width - 2).
    expect(
      resolveBooksOuterEdgeSide({ xInHost: 2, hostWidth: 720, sideClearance: 24 })
    ).toBe("left");
    expect(
      resolveBooksOuterEdgeSide({ xInHost: 718, hostWidth: 720, sideClearance: 24 })
    ).toBe("right");

    // Wide margins (sideClearance = 64px + ~16px rail = 80px) must have no dead zone.
    expect(
      resolveBooksOuterEdgeSide({ xInHost: 84, hostWidth: 420, sideClearance: 64 })
    ).toBe("left");
    expect(
      resolveBooksOuterEdgeSide({ xInHost: 336, hostWidth: 420, sideClearance: 64 })
    ).toBe("right");

    // Center reading area returns null so text selection is never intercepted.
    expect(
      resolveBooksOuterEdgeSide({ xInHost: 360, hostWidth: 720, sideClearance: 24 })
    ).toBeNull();

    // Respects LTR and vertical RTL turn directions.
    expect(edgeSideToTurnDirection("left", Boolean(0))).toBe("prev");
    expect(edgeSideToTurnDirection("right", Boolean(0))).toBe("next");
    expect(edgeSideToTurnDirection("left", true)).toBe("next");
    expect(edgeSideToTurnDirection("right", true)).toBe("prev");
  });
});
