import { expect, test } from "bun:test";
import { connectTabletop, getTabletopWindowInsets, type TabletopClient } from "../../../src/hooks/useTabletop";
import type { RyosDesktopApi } from "../../../src/types/ryos-desktop";
import { measureWindowSafeTop } from "../../../src/components/layout/menu-bar/menubarEdgePadding";
import { computeWindowChromeInsets } from "../../../src/utils/windowInsets";
import { constrainWindowToViewport } from "../../../src/utils/constrainWindowToViewport";
import {
  desktopContentBounds, maximizedWindowFrame, windowDragLimits,
  windowResizeMaxWidth, windowResizeMinLeft,
} from "../../../src/utils/desktopContentBounds";

test("tabletop windows follow the menu row, side margins and Dock", () => {
  const scale = 0.72;
  const viewportWidth = 669 / scale;
  const viewportHeight = 475 / scale;
  let client!: TabletopClient;
  const shell = {
    platform: "ios",
    connectTabletop(next: TabletopClient) {
      client = next;
      next.layout({ scale, clearance: 114 });
      return () => {};
    },
  } as RyosDesktopApi;
  expect(getTabletopWindowInsets()).toBeNull();
  const disconnect = connectTabletop(shell, () => ({
    pointer() {}, system() {}, type() {}, dispose() {},
  }));
  try {
    const { left, right } = getTabletopWindowInsets()!;
    const bounds = {
      ...desktopContentBounds({ viewportWidth, viewportHeight, insets: { left, right } }),
      tabletop: true,
    };
    const { topInset, bottomInset } = computeWindowChromeInsets({
      menuBarHeight: 25, safeTop: measureWindowSafeTop(25), safeAreaBottom: 0,
      hasDock: true, baseDockHeight: 56, dockPlacement: "bottom", dockScale: 1,
      dockHiding: false, isAquaGlass: true, taskbarHeight: 0,
    });
    expect(topInset * scale).toBeCloseTo(59);
    expect((measureWindowSafeTop(22) + 22) * scale).toBeCloseTo(50 + 11 * scale);
    expect(measureWindowSafeTop(0) * scale).toBeCloseTo(77);
    expect(bottomInset).toBe(70);
    const frame = maximizedWindowFrame({
      viewportWidth, bounds, maxWidthConstraint: null, defaultWidth: 820, restoring: false,
    });
    expect(frame.x * scale).toBeCloseTo(2);
    expect((frame.x + frame.width) * scale).toBeCloseTo(667);
    expect(windowResizeMinLeft(bounds)).toBe(frame.x);
    expect(windowResizeMaxWidth(viewportWidth, bounds)).toBeCloseTo(frame.x + frame.width);
    const limits = windowDragLimits({ windowWidth: 820, viewportWidth, bounds });
    expect(limits.minX).toBe(frame.x);
    expect(limits.maxX + 820).toBeCloseTo(bounds.right);
    const ctx = { viewportWidth, viewportHeight, bounds, topInset, bottomInset };
    const finder = constrainWindowToViewport({ ...ctx, x: 16, y: topInset, width: 680, height: 400 });
    expect(finder.y * scale).toBeCloseTo(59);
    const opened = constrainWindowToViewport({ ...ctx, x: 150, y: 250, width: 820, height: 560 });
    expect(opened.width).toBe(820);
    expect(opened.x + opened.width).toBeCloseTo(bounds.right);
    expect(opened.y).toBeCloseTo(topInset);
    expect(opened.y + opened.height).toBeCloseTo(viewportHeight - bottomInset);
    const aqua = computeWindowChromeInsets({
      menuBarHeight: 25, safeTop: measureWindowSafeTop(25), safeAreaBottom: 0,
      hasDock: true, baseDockHeight: 56, dockPlacement: "bottom", dockScale: 1,
      dockHiding: false, isAquaGlass: false, taskbarHeight: 0,
    });
    expect(aqua.topInset).toBe(topInset);
    expect(aqua.bottomInset).toBe(56);
    client.layout({ scale, clearance: 204 });
    expect(getTabletopWindowInsets()?.right).toBe(right);
    client.layout(null);
    expect(getTabletopWindowInsets()).toBeNull();
  } finally {
    disconnect?.();
  }
});
