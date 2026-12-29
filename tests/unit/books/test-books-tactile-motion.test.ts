import { describe, expect, test } from "bun:test";
import {
  BOOKS_THEME_OVERRIDES,
  DEFAULT_BOOKS_SETTINGS,
} from "../../../src/stores/useBooksStore";
import { resolveReadingPalette } from "../../../src/apps/books/utils/booksReader";
import {
  buildBookFlightSamples,
  buildTactileStyle,
  computeBookFlightSample,
  computeShelfBookTilt,
  resolveBooksTactileFinish,
} from "../../../src/apps/books/utils/booksTactileTheme";

describe("Books tactile finishes and 3D motion", () => {
  test("resolves distinct tactile finishes for all reading themes including transparent Aqua Glass", () => {
    for (const themeOverride of BOOKS_THEME_OVERRIDES) {
      const settings = {
        ...DEFAULT_BOOKS_SETTINGS,
        themeOverride,
        customThemeTransparent: false,
      };
      const palette = resolveReadingPalette(settings, false, "#2765ca");
      const finish = resolveBooksTactileFinish(settings, palette);
      expect(finish.isTransparentGlass).toBe(false);
      expect(finish.curlCastGradient).toContain("transparent");
      expect(finish.curlGlossGradient).toContain("transparent");
      expect(finish.cssVars["--books-binding-base"]).toBeTruthy();
      expect(finish.cssVars["--books-leaf-hi"]).toBeTruthy();
    }

    const sepia = resolveBooksTactileFinish(
      { themeOverride: "sepia", customThemeTransparent: false },
      resolveReadingPalette(
        { ...DEFAULT_BOOKS_SETTINGS, themeOverride: "sepia" },
        false
      )
    );
    expect(sepia.material).toBe("calfskin-warm");

    const green = resolveBooksTactileFinish(
      { themeOverride: "green", customThemeTransparent: false },
      resolveReadingPalette(
        { ...DEFAULT_BOOKS_SETTINGS, themeOverride: "green" },
        false
      )
    );
    expect(green.material).toBe("bookcloth-cool");

    const night = resolveBooksTactileFinish(
      { themeOverride: "night", customThemeTransparent: false },
      resolveReadingPalette(
        { ...DEFAULT_BOOKS_SETTINGS, themeOverride: "night" },
        true
      )
    );
    expect(night.material).toBe("leather-night");

    const black = resolveBooksTactileFinish(
      { themeOverride: "black", customThemeTransparent: false },
      resolveReadingPalette(
        { ...DEFAULT_BOOKS_SETTINGS, themeOverride: "black" },
        true
      )
    );
    expect(black.material).toBe("leather-obsidian");

    // Transparent custom theme preserves Aqua Glass frost with zero opaque grain/leather.
    const glassSettings = {
      ...DEFAULT_BOOKS_SETTINGS,
      themeOverride: "custom" as const,
      customThemeTransparent: true,
    };
    const glass = resolveBooksTactileFinish(
      glassSettings,
      resolveReadingPalette(glassSettings, false)
    );
    expect(glass.material).toBe("glass");
    expect(glass.isTransparentGlass).toBe(true);
    expect(glass.cssVars["--books-grain-opacity"]).toBe("0");
    expect(glass.cssVars["--books-leather-opacity"]).toBe("0");
  });

  test("clamps progress into --books-read and --books-unread variables", () => {
    const finish = resolveBooksTactileFinish(
      { themeOverride: "paper", customThemeTransparent: false },
      resolveReadingPalette(
        { ...DEFAULT_BOOKS_SETTINGS, themeOverride: "paper" },
        false
      )
    );
    const mid = buildTactileStyle(finish, 0.35) as Record<string, string>;
    expect(mid["--books-read"]).toBe("0.35");
    expect(Number(mid["--books-unread"])).toBeCloseTo(0.65, 5);

    const over = buildTactileStyle(finish, 1.8) as Record<string, string>;
    expect(over["--books-read"]).toBe("1");
    expect(over["--books-unread"]).toBe("0");
  });

  test("computes bounded 3D shelf hover tilt and shine from pointer coordinates", () => {
    const rect = { left: 100, top: 200, width: 104, height: 160 };
    const leftEdge = computeShelfBookTilt(100, 280, rect);
    const rightEdge = computeShelfBookTilt(204, 280, rect);
    const topEdge = computeShelfBookTilt(152, 200, rect);
    const bottomEdge = computeShelfBookTilt(152, 360, rect);

    expect(leftEdge.shinePct).toBe(0);
    expect(rightEdge.shinePct).toBe(100);
    // Left side tilts positively, right side tilts negatively.
    expect(leftEdge.yawDeg).toBeGreaterThan(0);
    expect(rightEdge.yawDeg).toBeLessThan(0);
    expect(topEdge.pitchDeg).toBeGreaterThan(bottomEdge.pitchDeg);

    // Coordinates outside the box clamp cleanly.
    const clamped = computeShelfBookTilt(9999, -500, rect);
    expect(clamped.shinePct).toBe(100);
    expect(Number.isFinite(clamped.castXPx)).toBe(true);
  });

  test("computes finite 3D book open/close flight keyframes for spread and single-page modes", () => {
    const origin = { top: 80, left: 120, width: 104, height: 160 };
    for (const spread of [1, 2] as const) {
      for (const reverse of [false, true]) {
        const samples = buildBookFlightSamples({
          origin,
          viewportWidth: 900,
          viewportHeight: 650,
          spread,
          reverse,
          pose: reverse
            ? null
            : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -6, 20, 1],
        });
        expect(samples.length).toBe(81);

        const first = samples[0];
        const mid = samples[40];
        const last = samples[samples.length - 1];

        expect(first.boardTransform).toContain("rotateY(0.00deg)");
        expect(last.boardTransform).toContain("rotateY(-180.00deg)");
        expect(mid.boardShadeOpacity).toBeGreaterThan(0);
        expect(first.liningOpacity).toBe(1);
        expect(last.liningOpacity).toBe(0);

        for (const s of [first, mid, last]) {
          expect(s.volumeTransform).not.toContain("NaN");
          expect(s.boardTransform).not.toContain("NaN");
          expect(s.obliqueTransform).not.toContain("NaN");
        }
      }
    }

    // Direct single-sample check at midpoint.
    const sample = computeBookFlightSample(0.5, {
      origin,
      viewportWidth: 800,
      viewportHeight: 600,
      spread: 2,
      reverse: false,
    });
    expect(sample.castOpacity).toBeGreaterThan(0);
    expect(sample.obliqueOpacity).toBeGreaterThan(0);
  });

  test("close-flight resting frame (t = 0) aligns pixel-for-pixel with target shelf cover", () => {
    const cases = [
      { viewportWidth: 718, viewportHeight: 558, spread: 2 as const, origin: { left: 32, top: 64, width: 104, height: 160 } },
      { viewportWidth: 420, viewportHeight: 620, spread: 1 as const, origin: { left: 32, top: 268, width: 104, height: 160 } },
      { viewportWidth: 960, viewportHeight: 600, spread: 2 as const, origin: { left: 16, top: 82, width: 36, height: 52 } },
      { viewportWidth: 500, viewportHeight: 520, spread: 1 as const, origin: { left: 260, top: 140, width: 104, height: 160 } },
    ];

    for (const c of cases) {
      const sample = computeBookFlightSample(0, {
        ...c,
        reverse: true,
        pose: null,
      });
      // At t = 0 with no hover pose, the transform must be flat (no perspective Z drift).
      expect(sample.volumeTransform).not.toContain("perspective(");
      const match = sample.volumeTransform.match(
        /^translate3d\(([-\d.]+)px,([-\d.]+)px,0\) scale3d\(([-\d.]+),([-\d.]+),1\)$/
      );
      expect(match).not.toBeNull();
      const [, dxStr, dyStr, sxStr, syStr] = match!;
      const dx = Number(dxStr);
      const dy = Number(dyStr);
      const sx = Number(sxStr);
      const sy = Number(syStr);

      const leafWidth = c.viewportWidth / c.spread;
      const shellLeft = c.viewportWidth - leafWidth;
      const originX = shellLeft;
      const originY = c.viewportHeight / 2;

      const project = (px: number, py: number) => ({
        x: originX + (px - originX) * sx + dx,
        y: originY + (py - originY) * sy + dy,
      });

      const topLeft = project(shellLeft, 0);
      const bottomRight = project(shellLeft + leafWidth, c.viewportHeight);

      expect(Math.abs(topLeft.x - c.origin.left)).toBeLessThan(0.01);
      expect(Math.abs(topLeft.y - c.origin.top)).toBeLessThan(0.01);
      expect(Math.abs(bottomRight.x - topLeft.x - c.origin.width)).toBeLessThan(0.01);
      expect(Math.abs(bottomRight.y - topLeft.y - c.origin.height)).toBeLessThan(0.01);
    }
  });

  test("tactile stylesheet respects prefers-reduced-motion, has no external hotlinks, and avoids duplicate shelf shadows or fake curl lines", async () => {
    const css = await Bun.file(
      "src/apps/books/styles/booksTactile.css"
    ).text();
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).not.toContain("bookcase.ghosttyped.chatgpt.site");
    expect(css).not.toMatch(/url\(\s*["']?https?:\/\//i);
    // Fake verso lines and double perspective on flight root must remain removed.
    expect(css).not.toContain("books-curl-verso-lines");
    // `.books-shelf-bay` must not paint a top-down dark shadow duplicating WoodShelfLedge.
    const bayBlock = css.match(/\.books-shelf-bay\s*\{[^}]*\}/)?.[0] ?? "";
    expect(bayBlock).not.toContain("linear-gradient");
  });
});
