import { expect, test } from "bun:test";
import { exposeBounds } from "../../../src/components/layout/useExposeBounds";
import { calculateExposeGrid, getExposeCellCenter, getExposeTransform } from "../../../src/components/layout/exposeUtils";
import { shouldRaiseMenubarBesideStatusPill, windowSafeTopBesideStatusPill } from "../../../src/components/layout/menu-bar/menubarEdgePadding";
import { desktopContentBounds, type DesktopContentBounds } from "../../../src/utils/desktopContentBounds";

function checkGrid({ width, height, x, y, bottom }: DesktopContentBounds, mobile: boolean) {
  const grid = calculateExposeGrid(4, width, height, 60, 24, mobile);
  for (let i = 0; i < 4; i++) {
    const center = getExposeCellCenter(i, grid, width, height, x, y);
    const frame = getExposeTransform(15, 32, 450, 800, i, grid, width, height, x, y);
    expect(frame.translateX + 240).toBeCloseTo(center.x);
    expect(frame.translateY + 432).toBeCloseTo(center.y);
    expect(center.y - grid.cellHeight / 2).toBeGreaterThanOrEqual(y + 20);
    expect(center.y + grid.cellHeight / 2 + 50).toBeLessThanOrEqual(bottom);
  }
}

test("upright Duo starts below the raised menu row, not the raw 82pt inset", () => {
  const viewport = { viewportWidth: 669, viewportHeight: 951 };
  const bounds = desktopContentBounds({ ...viewport, insets: { left: 0, right: 0 } });
  const raised = shouldRaiseMenubarBesideStatusPill({ ...viewport, iosShell: true, coarseTouch: true, safeTop: 82 });
  const rect = exposeBounds(bounds, raised, false, () => ({ dockHeight: 0, bottomInset: 0, topInset: 25 + windowSafeTopBesideStatusPill(25) }));
  expect(rect.y).toBe(59.5);
  expect(rect.height).toBe(951 - rect.y);
  checkGrid(rect, true);
});

test("scaled tabletop reserves the menu clearance once in CSS pixels", () => {
  const scale = 0.72;
  const bounds = desktopContentBounds({ viewportWidth: 669 / scale, viewportHeight: 475 / scale,
    insets: { left: 2 / scale, right: 2 / scale } });
  const rect = exposeBounds({ ...bounds, tabletop: true }, false, false, () => ({ dockHeight: 0, bottomInset: 0, topInset: 59 / scale }));
  expect(rect.y * scale).toBeCloseTo(59);
  expect(rect.height * scale).toBeCloseTo(416);
  checkGrid(rect, true);
  checkGrid(rect, false);
});

test("Duo landscape reserves the small menu inset once and keeps the side strip", () => {
  const bounds = desktopContentBounds({ viewportWidth: 951, viewportHeight: 669,
    insets: { left: 12, right: 84 } });
  const rect = exposeBounds(bounds, false, true, () => ({ dockHeight: 0, bottomInset: 0, topInset: 20 + 25 }));
  expect(rect).toEqual({ ...bounds, y: 45, height: 624 });
  checkGrid(rect, true);
});

for (const [viewportWidth, viewportHeight, safeTop, right] of [[440, 956, 62, 0], [1440, 900, 0, 0]]) {
  test(`${viewportWidth}×${viewportHeight} keeps the existing Exposé rectangle`, () => {
    const viewport = { viewportWidth, viewportHeight };
    const bounds = desktopContentBounds({ ...viewport, insets: { left: 0, right } });
    const raised = shouldRaiseMenubarBesideStatusPill({ ...viewport, iosShell: safeTop > 0, coarseTouch: true, safeTop });
    expect(exposeBounds(bounds, raised, false)).toBe(bounds);
    checkGrid(bounds, safeTop > 0);
  });
}

for (const count of [3, 4]) {
  for (const [width, height, scale, top, dock] of [[669, 475, 0.72, 59, 51], [951, 669, 1, 45, 70]]) {
    test(`${count} windows and labels fit above a visible Dock at ${width}×${height}`, () => {
      const bounds = desktopContentBounds({ viewportWidth: width / scale, viewportHeight: height / scale,
        insets: { left: 0, right: scale === 1 ? 84 : 0 } });
      const rect = exposeBounds({ ...bounds, tabletop: scale !== 1 }, false, scale === 1,
        () => ({ topInset: top / scale, dockHeight: (dock - 5) / scale, bottomInset: dock / scale }));
      expect(rect.bottom * scale).toBeCloseTo(height - dock);
      expect(rect.y * scale).toBeCloseTo(top);
      const grid = calculateExposeGrid(count, rect.width, rect.height, 60, 24, true);
      for (let i = 0; i < count; ++i) {
        const center = getExposeCellCenter(i, grid, rect.width, rect.height, rect.x, rect.y);
        const frame = getExposeTransform(0, 0, 440, 600, i, grid, rect.width, rect.height, rect.x, rect.y);
        expect(center.y + 300 * frame.scale + 8 + 32).toBeLessThan(rect.bottom);
        expect(center.y - 300 * frame.scale).toBeGreaterThan(rect.y);
      }
    });
  }
}
