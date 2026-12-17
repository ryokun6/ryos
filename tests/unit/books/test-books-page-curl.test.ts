import { describe, expect, test } from "bun:test";
import {
  computeDragCurlSlope,
  computePageCurlGeometry,
  evaluateCurlSpring,
  evaluateTapCurlCurve,
  shouldCompleteCurlDrag,
} from "../../../src/apps/books/utils/booksPageCurl";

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
});
