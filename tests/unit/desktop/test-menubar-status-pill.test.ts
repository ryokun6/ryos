import { describe, expect, test } from "bun:test";
import { computeWindowChromeInsets } from "../../../src/utils/windowInsets";
import { balanceSideInsetsBesideStatusPill } from "../../../src/utils/desktopContentBounds";
import {
  INNER_STATUS_PILL_CENTER_Y_PX,
  INNER_STATUS_PILL_LEFT_PX,
  STATUS_PILL_CLEARANCE_PX,
  raisedMenubarBox,
  shouldRaiseMenubarBesideStatusPill,
  statusPillRightClearance,
  tabletopMenubarStyle,
  windowSafeTopBesideStatusPill,
} from "../../../src/components/layout/menu-bar/menubarEdgePadding";

const innerUpright = {
  iosShell: true,
  coarseTouch: true,
  viewportWidth: 669,
  viewportHeight: 951,
  safeTop: 82,
};

describe("menubar beside the status pill (inner display upright)", () => {
  test("raises only on the inner display held upright inside the iOS shell", () => {
    expect(shouldRaiseMenubarBesideStatusPill(innerUpright)).toBe(true);
  });

  test("the browser never raises", () => {
    expect(
      shouldRaiseMenubarBesideStatusPill({ ...innerUpright, iosShell: false }),
    ).toBe(false);
    expect(
      shouldRaiseMenubarBesideStatusPill({ ...innerUpright, coarseTouch: false }),
    ).toBe(false);
  });

  test("other displays and orientations keep the layout", () => {
    // Inner display sideways.
    expect(
      shouldRaiseMenubarBesideStatusPill({
        ...innerUpright,
        viewportWidth: 951,
        viewportHeight: 669,
        safeTop: 20,
      }),
    ).toBe(false);
    // Folded cover display.
    expect(
      shouldRaiseMenubarBesideStatusPill({
        ...innerUpright,
        viewportWidth: 466,
        viewportHeight: 678,
        safeTop: 20,
      }),
    ).toBe(false);
    // Regular iPhone portrait.
    expect(
      shouldRaiseMenubarBesideStatusPill({
        ...innerUpright,
        viewportWidth: 440,
        viewportHeight: 956,
        safeTop: 62,
      }),
    ).toBe(false);
    // iPad full screen portrait.
    expect(
      shouldRaiseMenubarBesideStatusPill({
        ...innerUpright,
        viewportWidth: 1032,
        viewportHeight: 1376,
        safeTop: 24,
      }),
    ).toBe(false);
    // An iPad window the same size as the inner display has a short top inset.
    expect(
      shouldRaiseMenubarBesideStatusPill({ ...innerUpright, safeTop: 32 }),
    ).toBe(false);
  });

  test("the row stops 12px short of the pill's left edge", () => {
    expect(INNER_STATUS_PILL_LEFT_PX).toBe(542);
    expect(STATUS_PILL_CLEARANCE_PX).toBe(12);
    // 669 - 542 + 12 = 139 from the right edge, so the row ends at x = 530.
    expect(statusPillRightClearance(669)).toBe(139);
  });

  test("an inset bar is centred on the pill's centre line at its own height", () => {
    expect(INNER_STATUS_PILL_CENTER_Y_PX).toBe(47);
    const box = raisedMenubarBox({
      fillsSafeArea: false,
      contentHeight: "var(--os-metrics-menubar-height)",
      viewportWidth: 669,
    });
    expect(box.top).toBe("calc(47px - (var(--os-metrics-menubar-height)) / 2)");
    expect(box.height).toBe("var(--os-metrics-menubar-height)");
    expect(box.right).toBe("139px");
    expect(box.paddingTop).toBe("0px");
    expect(box.paddingRight).toBe("0.5rem");
  });

  test("an opaque bar still paints from the top edge, row moved by padding", () => {
    const box = raisedMenubarBox({
      fillsSafeArea: true,
      contentHeight: "var(--os-metrics-menubar-height)",
      viewportWidth: 669,
    });
    expect(box.top).toBe("0px");
    expect(box.right).toBe("0px");
    expect(box.height).toBe("calc(47px + (var(--os-metrics-menubar-height)) / 2)");
    expect(box.paddingTop).toBe(
      "calc(47px - (var(--os-metrics-menubar-height)) / 2)",
    );
    expect(box.paddingRight).toBe("calc(139px + 0.5rem)");
  });
});

describe("menubar beside the native clock (tabletop)", () => {
  test("centres the row at 48pt and reserves the shell clearance exactly once", () => {
    const scale = 0.72;
    const style = tabletopMenubarStyle({ scale, clearance: 114 }, "25px");
    expect(style["--menubar-safe-top"]).toBe(`calc(${48 / scale}px - 25px / 2)`);
    expect(style.right).toBe("0px");
    expect(parseFloat(style.paddingRight) * scale).toBeCloseTo(114);
  });

  test("opaque tabletop bar ends at 63pt, keeping text centred on the 48pt clock", () => {
    const scale = 0.72;
    const style = tabletopMenubarStyle({ scale, clearance: 114 }, "25px", true);
    const top = parseFloat(style["--menubar-safe-top"]) * scale;
    const bottom = parseFloat(style.height!) * scale;
    expect(bottom).toBeCloseTo(63);
    expect((top + bottom) / 2).toBeCloseTo(48);
    expect(parseFloat(style["--tabletop-menu-padding"]) * scale).toBeCloseTo(6);
    expect(style.minHeight).toEqual(style.height);
    expect(style.maxHeight).toEqual(style.height);
  });

  test("tracks a changed clearance and the active theme height", () => {
    expect(tabletopMenubarStyle({ scale: 0.8, clearance: 120 }, "30px")).toEqual({
      "--tabletop-menu-padding": "7.5px",
      "--menubar-safe-top": "calc(60px - 30px / 2)",
      right: "0px",
      paddingRight: "150px",
    });
  });
});

describe("windows beside the status pill (inner display upright)", () => {
  const chrome = (safeTop: number, menuBarHeight: number) =>
    computeWindowChromeInsets({
      menuBarHeight,
      taskbarHeight: 0,
      hasDock: false,
      baseDockHeight: 0,
      dockScale: 1,
      dockHiding: false,
      dockPlacement: "bottom",
      isAquaGlass: true,
      safeAreaBottom: 34,
      safeTop,
    });

  test("the window top limit is the raised menubar's bottom", () => {
    // Aqua: 25px row centred on 47 ends at 59.5.
    expect(windowSafeTopBesideStatusPill(25)).toBe(34.5);
    expect(chrome(windowSafeTopBesideStatusPill(25), 25).topInset).toBe(59.5);
    // System 7: 30px row ends at 62.
    expect(chrome(windowSafeTopBesideStatusPill(30), 30).topInset).toBe(62);
  });

  test("the limit moves up by exactly what the menubar moved", () => {
    const before = chrome(82, 25).topInset; // row bottom under the 82px inset
    const after = chrome(windowSafeTopBesideStatusPill(25), 25).topInset;
    const rowTopBefore = 82;
    const rowTopAfter = 47 - 25 / 2;
    expect(before - after).toBe(rowTopBefore - rowTopAfter);
  });

  test("bottom limit does not change", () => {
    expect(chrome(windowSafeTopBesideStatusPill(25), 25).bottomInset).toBe(
      chrome(82, 25).bottomInset,
    );
  });

  test("left inset matches the right inset only in the pose", () => {
    expect(
      balanceSideInsetsBesideStatusPill({ left: 12, right: 0 }, true),
    ).toEqual({ left: 0, right: 0 });
    expect(
      balanceSideInsetsBesideStatusPill({ left: 12, right: 0 }, false),
    ).toEqual({ left: 12, right: 0 });
  });
});
