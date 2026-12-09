import { describe, expect, test } from "bun:test";
import { aquaGlassThemeCss, extractRuleBlock } from "../../helpers/theme-css-fixtures";

describe("Aqua Glass corner radii", () => {
  test("does not define squircle or corner-shape overrides", () => {
    expect(aquaGlassThemeCss).not.toMatch(/corner-shape/i);
    expect(aquaGlassThemeCss).not.toMatch(/squircle/i);
    expect(aquaGlassThemeCss).not.toMatch(/superellipse/i);
    expect(aquaGlassThemeCss).not.toContain("--os-corner-shape");
    expect(aquaGlassThemeCss).not.toContain("--os-glass-radius-factor: 1.84");
  });

  test("uses standard rounded-rect fallback radius tokens as the default", () => {
    const tokenBlock = extractRuleBlock(
      aquaGlassThemeCss,
      ':root[data-os-theme="macosx"][data-os-aqua-material="glass"] {'
    );

    expect(tokenBlock.length).toBeGreaterThan(0);
    expect(tokenBlock).toContain("--os-glass-radius-factor: 1.3;");
    expect(tokenBlock).toContain(
      "--os-metrics-radius: calc(0.45rem * var(--os-glass-radius-factor));"
    );
    expect(tokenBlock).toContain("--os-glass-r-select: 6px;");
    expect(tokenBlock).toContain("--os-glass-r-select-gloss: 5px;");
    expect(tokenBlock).toContain("--os-glass-r-select-group: 6px;");
    expect(tokenBlock).toContain("--os-glass-r-bubble: 16px;");
  });

  test("applies standard glass border-radius tokens across windows, controls, menus, and dialogs", () => {
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-lg) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-metal) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-dock) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-md) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-xs) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-inset) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-select) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-dialog) !important;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-sm) var(--os-glass-r-sm) 0 0;");
    expect(aquaGlassThemeCss).toContain("border-radius: var(--os-glass-r-bubble) !important;");
  });
});
