import type { CSSProperties } from "react";
import type { BooksReaderSettings } from "@/stores/useBooksStore";
import type { ReadingPalette } from "./booksReader";

export type BooksTactileMaterial =
  | "calfskin-warm"
  | "bookcloth-cool"
  | "leather-dark"
  | "leather-night"
  | "leather-obsidian"
  | "glass";

export interface BooksTactileFinish {
  material: BooksTactileMaterial;
  isTransparentGlass: boolean;
  /** Inline CSS variables to attach to the open-book volume root. */
  cssVars: Record<string, string>;
  /** Cast shadow gradient stops for the page-curl fold onto the revealed page. */
  curlCastGradient: string;
  /** Specular paper crease & highlight gradient stops on the turning leaf. */
  curlGlossGradient: string;
  /** Reverse-side paper tint on the curled-back leaf. */
  curlBackfaceColor: string;
  /** Faint verso ink-bleed color on the curled-back leaf. */
  curlVersoTint: string;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const clamp01 = (value: number): number => clamp(value, 0, 1);

const smoothstep = (u: number): number => {
  const x = clamp01(u);
  return x * x * (3 - 2 * x);
};

const smootherstep = (u: number): number => {
  const x = clamp01(u);
  return x * x * x * (10 + x * (6 * x - 15));
};

/**
 * Resolve tactile binding, paper grain, leaf-edge, gutter shadow, and curl
 * lighting parameters for the active ryOS reading palette.
 *
 * Adapts across all 11 ryOS Books reading themes (including transparent Aqua
 * Glass and OLED black) while keeping every texture procedural (no external
 * hotlinks).
 */
export function resolveBooksTactileFinish(
  settings: Pick<BooksReaderSettings, "themeOverride" | "customThemeTransparent">,
  palette: ReadingPalette
): BooksTactileFinish {
  if (palette.background === "transparent") {
    return {
      material: "glass",
      isTransparentGlass: true,
      cssVars: {
        "--books-paper": "transparent",
        "--books-binding-base": "transparent",
        "--books-binding-edge": "rgba(255, 255, 255, 0.14)",
        "--books-binding-mid": "transparent",
        "--books-binding-spine-hi": "rgba(255, 255, 255, 0.18)",
        "--books-binding-spine-lo": "rgba(0, 0, 0, 0.16)",
        "--books-board-bevel": "none",
        "--books-leaf-hi": "rgba(255, 255, 255, 0.2)",
        "--books-leaf-mid": "rgba(255, 255, 255, 0.12)",
        "--books-leaf-lo": "rgba(0, 0, 0, 0.18)",
        "--books-gutter-strong": palette.isDark
          ? "rgba(0, 0, 0, 0.22)"
          : "rgba(0, 0, 0, 0.11)",
        "--books-gutter-mid": palette.isDark
          ? "rgba(0, 0, 0, 0.1)"
          : "rgba(0, 0, 0, 0.05)",
        "--books-gutter-soft": "rgba(0, 0, 0, 0.02)",
        "--books-grain-opacity": "0",
        "--books-grain-blend": "normal",
        "--books-leather-opacity": "0",
      },
      curlCastGradient: palette.isDark
        ? "rgba(0, 0, 0, 0.42), rgba(0, 0, 0, 0.14) 48%, transparent"
        : "rgba(20, 24, 34, 0.24), rgba(20, 24, 34, 0.08) 48%, transparent",
      curlGlossGradient: palette.isDark
        ? "rgba(0, 0, 0, 0.28), rgba(255, 255, 255, 0.18) 9%, rgba(255, 255, 255, 0.05) 16%, rgba(0, 0, 0, 0.14) 34%, transparent"
        : "rgba(24, 28, 38, 0.2), rgba(255, 255, 255, 0.5) 9%, rgba(255, 255, 255, 0.1) 16%, rgba(24, 28, 38, 0.09) 34%, transparent",
      curlBackfaceColor: palette.isDark
        ? "rgba(38, 40, 46, 0.88)"
        : "rgba(245, 246, 248, 0.88)",
      curlVersoTint: palette.isDark
        ? "rgba(255, 255, 255, 0.06)"
        : "rgba(24, 28, 36, 0.06)",
    };
  }

  const override = settings.themeOverride;

  if (palette.isDark) {
    if (override === "black") {
      return {
        material: "leather-obsidian",
        isTransparentGlass: false,
        cssVars: {
          "--books-paper": palette.background,
          "--books-binding-base": "#121110",
          "--books-binding-edge": "rgba(0, 0, 0, 0.72)",
          "--books-binding-mid": "rgba(44, 38, 34, 0.26)",
          "--books-binding-spine-hi": "rgba(120, 108, 96, 0.16)",
          "--books-binding-spine-lo": "rgba(0, 0, 0, 0.72)",
          "--books-board-bevel":
            "inset 0 0 0 1px rgba(255, 255, 255, 0.06), inset 0 1px 1px rgba(255, 255, 255, 0.07), inset 0 -1px 2px rgba(0, 0, 0, 0.65)",
          "--books-leaf-hi": "#242424",
          "--books-leaf-mid": "#181818",
          "--books-leaf-lo": "#0d0d0d",
          "--books-gutter-strong": "rgba(0, 0, 0, 0.52)",
          "--books-gutter-mid": "rgba(0, 0, 0, 0.24)",
          "--books-gutter-soft": "rgba(0, 0, 0, 0.08)",
          "--books-grain-opacity": "0.025",
          "--books-grain-blend": "screen",
          "--books-leather-opacity": "0.18",
        },
        curlCastGradient:
          "rgba(0, 0, 0, 0.65), rgba(0, 0, 0, 0.24) 48%, transparent",
        curlGlossGradient:
          "rgba(0, 0, 0, 0.48), rgba(255, 255, 255, 0.12) 9%, rgba(255, 255, 255, 0.03) 16%, rgba(0, 0, 0, 0.22) 34%, transparent",
        curlBackfaceColor: "#141416",
        curlVersoTint: "rgba(255, 255, 255, 0.05)",
      };
    }

    if (override === "night") {
      return {
        material: "leather-night",
        isTransparentGlass: false,
        cssVars: {
          "--books-paper": palette.background,
          "--books-binding-base": "#182233",
          "--books-binding-edge": "rgba(6, 11, 20, 0.68)",
          "--books-binding-mid": "rgba(52, 74, 108, 0.24)",
          "--books-binding-spine-hi": "rgba(138, 170, 218, 0.18)",
          "--books-binding-spine-lo": "rgba(6, 10, 18, 0.68)",
          "--books-board-bevel":
            "inset 0 0 0 1px rgba(138, 174, 232, 0.12), inset 0 1px 1px rgba(186, 210, 248, 0.1), inset 0 -2px 3px rgba(4, 8, 16, 0.6)",
          "--books-leaf-hi": "#2d3b52",
          "--books-leaf-mid": "#1f2b3f",
          "--books-leaf-lo": "#111927",
          "--books-gutter-strong": "rgba(4, 9, 18, 0.56)",
          "--books-gutter-mid": "rgba(7, 14, 28, 0.28)",
          "--books-gutter-soft": "rgba(9, 18, 34, 0.1)",
          "--books-grain-opacity": "0.035",
          "--books-grain-blend": "soft-light",
          "--books-leather-opacity": "0.22",
        },
        curlCastGradient:
          "rgba(3, 8, 18, 0.62), rgba(5, 11, 24, 0.22) 48%, transparent",
        curlGlossGradient:
          "rgba(6, 12, 24, 0.44), rgba(188, 212, 250, 0.16) 9%, rgba(188, 212, 250, 0.04) 16%, rgba(8, 15, 28, 0.2) 34%, transparent",
        curlBackfaceColor: "#1b273b",
        curlVersoTint: "rgba(194, 203, 219, 0.07)",
      };
    }

    // Standard dark / dark auto / dark accent / dark custom
    return {
      material: "leather-dark",
      isTransparentGlass: false,
      cssVars: {
        "--books-paper": palette.background,
        "--books-binding-base": "#2b2019",
        "--books-binding-edge": "rgba(10, 6, 3, 0.68)",
        "--books-binding-mid": "rgba(92, 66, 48, 0.24)",
        "--books-binding-spine-hi": "rgba(182, 138, 98, 0.22)",
        "--books-binding-spine-lo": "rgba(10, 5, 2, 0.72)",
        "--books-board-bevel":
          "inset 0 0 0 1px rgba(176, 140, 104, 0.14), inset 0 1px 1px rgba(255, 232, 202, 0.11), inset 0 -2px 3px rgba(0, 0, 0, 0.58)",
        "--books-leaf-hi": "#363330",
        "--books-leaf-mid": "#292725",
        "--books-leaf-lo": "#181716",
        "--books-gutter-strong": "rgba(0, 0, 0, 0.52)",
        "--books-gutter-mid": "rgba(0, 0, 0, 0.25)",
        "--books-gutter-soft": "rgba(0, 0, 0, 0.09)",
        "--books-grain-opacity": "0.04",
        "--books-grain-blend": "soft-light",
        "--books-leather-opacity": "0.24",
      },
      curlCastGradient:
        "rgba(6, 4, 2, 0.62), rgba(6, 4, 2, 0.22) 48%, transparent",
      curlGlossGradient:
        "rgba(8, 5, 3, 0.42), rgba(255, 245, 232, 0.15) 9%, rgba(255, 245, 232, 0.04) 16%, rgba(12, 8, 4, 0.2) 34%, transparent",
      curlBackfaceColor: "#252427",
      curlVersoTint: "rgba(214, 214, 214, 0.06)",
    };
  }

  // Cool / sage / gray / accent light palettes -> refined bookcloth binding
  if (override === "gray" || override === "green" || override === "accent") {
    const bindingBase =
      override === "green"
        ? "#4a5d4e"
        : override === "gray"
          ? "#57575a"
          : "#565a62";
    return {
      material: "bookcloth-cool",
      isTransparentGlass: false,
      cssVars: {
        "--books-paper": palette.background,
        "--books-binding-base": bindingBase,
        "--books-binding-edge": "rgba(18, 22, 20, 0.44)",
        "--books-binding-mid": "rgba(255, 255, 255, 0.1)",
        "--books-binding-spine-hi": "rgba(255, 255, 255, 0.26)",
        "--books-binding-spine-lo": "rgba(16, 20, 18, 0.52)",
        "--books-board-bevel":
          "inset 0 0 0 1px rgba(42, 46, 44, 0.42), inset 0 1px 2px rgba(255, 255, 255, 0.45), inset 0 -2px 3px rgba(20, 24, 22, 0.34)",
        "--books-leaf-hi": "#f4f4f1",
        "--books-leaf-mid": "#dcdcd6",
        "--books-leaf-lo": "#a6a69e",
        "--books-gutter-strong": "rgba(32, 36, 34, 0.24)",
        "--books-gutter-mid": "rgba(48, 54, 50, 0.12)",
        "--books-gutter-soft": "rgba(64, 70, 66, 0.05)",
        "--books-grain-opacity": "0.055",
        "--books-grain-blend": "multiply",
        "--books-leather-opacity": "0.2",
      },
      curlCastGradient:
        "rgba(24, 28, 26, 0.36), rgba(24, 28, 26, 0.12) 48%, transparent",
      curlGlossGradient:
        "rgba(28, 32, 30, 0.26), rgba(255, 255, 255, 0.62) 9%, rgba(255, 255, 255, 0.12) 15%, rgba(28, 32, 30, 0.11) 33%, transparent",
      curlBackfaceColor: palette.background,
      curlVersoTint: "rgba(34, 38, 36, 0.06)",
    };
  }

  // Warm calfskin chestnut binding for classic light / paper / sepia / custom light
  const isWarmPaper = override === "sepia" || override === "paper";
  return {
    material: "calfskin-warm",
    isTransparentGlass: false,
    cssVars: {
      "--books-paper": palette.background,
      "--books-binding-base": "#70442c",
      "--books-binding-edge": "rgba(42, 16, 5, 0.36)",
      "--books-binding-mid": "rgba(197, 131, 69, 0.26)",
      "--books-binding-spine-hi": "rgba(228, 167, 107, 0.36)",
      "--books-binding-spine-lo": "rgba(41, 17, 5, 0.58)",
      "--books-board-bevel":
        "inset 0 0 0 1px rgba(87, 56, 24, 0.58), inset 0 1px 2px rgba(255, 243, 202, 0.72), inset 0 -2px 3px rgba(98, 51, 20, 0.34)",
      "--books-leaf-hi": isWarmPaper ? "#fffdf4" : "#ffffff",
      "--books-leaf-mid": isWarmPaper ? "#ede5d5" : "#efece4",
      "--books-leaf-lo": isWarmPaper ? "#b4a58d" : "#bdb7aa",
      "--books-gutter-strong": isWarmPaper
        ? "rgba(55, 41, 22, 0.32)"
        : "rgba(55, 41, 22, 0.24)",
      "--books-gutter-mid": isWarmPaper
        ? "rgba(92, 79, 57, 0.16)"
        : "rgba(92, 79, 57, 0.12)",
      "--books-gutter-soft": "rgba(119, 109, 84, 0.06)",
      "--books-grain-opacity": isWarmPaper ? "0.08" : "0.05",
      "--books-grain-blend": "multiply",
      "--books-leather-opacity": "0.26",
    },
    curlCastGradient:
      "rgba(48, 28, 9, 0.38), rgba(50, 26, 10, 0.13) 48%, transparent",
    curlGlossGradient:
      "rgba(48, 29, 17, 0.28), rgba(255, 255, 255, 0.62) 9%, rgba(255, 255, 255, 0.12) 15%, rgba(49, 33, 16, 0.12) 33%, transparent",
    curlBackfaceColor: isWarmPaper ? "#f7f1e3" : "#f7f6f1",
    curlVersoTint: "rgba(44, 34, 24, 0.065)",
  };
}

/** Merge tactile CSS variables onto a React style object cleanly. */
export function buildTactileStyle(
  finish: BooksTactileFinish,
  progressPct: number,
  extra?: CSSProperties
): CSSProperties {
  const clamped = clamp01(progressPct);
  return {
    ...finish.cssVars,
    "--books-read": String(clamped),
    "--books-unread": String(1 - clamped),
    ...extra,
  } as CSSProperties;
}

export interface ShelfBookTilt {
  pitchDeg: number;
  yawDeg: number;
  shinePct: number;
  castXPx: number;
}

/**
 * Compute 3D pointer-tracked book tilt from a stationary slot's bounding box,
 * adapted from bookcase's `tiltCover` curve.
 */
export function computeShelfBookTilt(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number }
): ShelfBookTilt {
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const x = clamp01((clientX - rect.left) / width);
  const y = clamp01((clientY - rect.top) / height);
  const yawDeg = -23 * Math.tanh(3.2 * (x - 0.5) + 0.35);
  const pitchDeg = (1 - 2 * y) * 9.5 - 2.5;
  const shinePct = x * 100;
  const castXPx = 2 - ((yawDeg * Math.PI) / 180) * width * 0.105;
  return { pitchDeg, yawDeg, shinePct, castXPx };
}

export interface BookFlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface BookFlightParams {
  origin: BookFlightRect;
  viewportWidth: number;
  viewportHeight: number;
  spread: 1 | 2;
  reverse: boolean;
  hingePx?: number;
  /** Optional 16-element matrix3d from the hovered shelf cover. */
  pose?: readonly number[] | null;
}

export interface BookFlightSample {
  t: number;
  volumeTransform: string;
  boardTransform: string;
  castOpacity: number;
  shadeOpacity: number;
  obliqueTransform: string;
  obliqueOpacity: number;
  boardShadeOpacity: number;
  liningOpacity: number;
  edgeOpacity: number;
}

/**
 * Sample one normalized timestamp `t ∈ [0, 1]` along the 3D book open/close
 * trajectory, adapted from bookcase's `fly(reverse)` in `reader.js`.
 */
export function computeBookFlightSample(
  rawT: number,
  params: BookFlightParams
): BookFlightSample {
  const t = clamp01(rawT);
  const { origin: r, viewportWidth: W, viewportHeight: H, spread, reverse } =
    params;
  const w = Math.max(1, W / spread);
  const x = W - w;
  const hinge = spread === 1 ? (params.hingePx ?? 0) : 0;
  const depth = Math.max(w * 5.6, 1800);
  const pose = params.pose && params.pose.length === 16 ? params.pose : null;

  const openness = smootherstep(
    reverse ? (t - 0.095) / 0.748 : (t - 0.12) / 0.72
  );

  const reach =
    1 -
    Math.pow(1 - t, 3) * (1 + 3 * t) +
    (reverse ? 0 : 0.86 * t * Math.pow(1 - t, 4));
  const lift = 16 * t * t * (1 - t) * (1 - t);
  const lean = lift * (1 - t) * 1.62;
  const roll = lean * (r.left + r.width / 2 < W / 2 ? -1.8 : 1.8);
  const pickup = reverse ? 0.75 : 0.83;
  const zoom =
    pickup * reach +
    (1 - pickup) * smoothstep(t) +
    0.013 * Math.sin(Math.PI * smoothstep((t - 0.55) / 0.45));

  const sx = r.width / w + (1 - r.width / w) * zoom;
  const sy = r.height / Math.max(1, H) + (1 - r.height / Math.max(1, H)) * zoom;
  const carry = pose ? 1 - smoothstep(t / 0.29) : 0;
  const pivot = carry * w * sx * 0.5;
  const dx = (r.left - x) * (1 - reach) + pivot;
  const dy =
    (r.top + r.height / 2 - H / 2) * (1 - reach) -
    Math.min(22, H * 0.034) * lift;
  const perspective = 1 / ((1 - carry) / depth + carry / 850);

  let rotationPrefix = "";
  if (pose && carry > 0.0001) {
    const blended = pose
      .map((v, k) => (carry * v + (k % 5 === 0 ? 1 - carry : 0)).toFixed(5))
      .join(",");
    rotationPrefix = `matrix3d(${blended}) `;
  }

  // At the exact shelf resting pose (t = 0 with no hover pose), emit a flat
  // 2D-projected transform so perspective/Z cannot introduce subpixel drift on handoff.
  const isFlatRest = t <= 0.00001 && !rotationPrefix;
  const volumeTransform = isFlatRest
    ? `translate3d(${dx.toFixed(3)}px,${dy.toFixed(3)}px,0) scale3d(${sx.toFixed(6)},${sy.toFixed(6)},1)`
    : `translate3d(${dx.toFixed(2)}px,${dy.toFixed(2)}px,0) ` +
      `perspective(${perspective.toFixed(1)}px) ` +
      `${rotationPrefix}` +
      `rotateZ(${roll.toFixed(3)}deg) ` +
      `rotateX(${(lean * 5.33).toFixed(3)}deg) ` +
      `rotateY(${(-lean * 13).toFixed(3)}deg) ` +
      `translateX(${(-pivot).toFixed(2)}px) ` +
      `scale3d(${sx.toFixed(5)},${sy.toFixed(5)},${sx.toFixed(5)})`;

  const boardShiftX = (hinge * (1 - Math.cos(Math.PI * openness))) / 2;
  const boardTransform = `translateX(${boardShiftX.toFixed(2)}px) rotateY(${(-180 * openness).toFixed(2)}deg)`;

  const movingCast =
    0.47 * smootherstep(t / 0.29) * (1 - smootherstep((t - 0.48) / 0.49));
  const castOpacity = clamp01(movingCast + 0.65 * carry);

  const shadeOpacity = clamp01(
    1 - (1 - 0.52 * smootherstep(t)) * (1 - smootherstep((t - 0.926) / 0.074))
  );

  const obliqueOpacity = clamp01(
    0.72 * (1 - smoothstep((openness - 0.17) / 0.54))
  );
  const obliqueScaleX = Math.max(
    0.01,
    1 - 0.965 * smoothstep(openness * 1.54)
  );
  const obliqueTransform = `translateZ(0.1px) scaleX(${obliqueScaleX.toFixed(4)})`;

  const boardShadeOpacity = clamp01(0.42 * Math.sin(Math.PI * openness));

  const liningOpacity =
    t <= 0.86
      ? 1
      : t >= 0.965
        ? 0
        : clamp01(1 - (t - 0.86) / (0.965 - 0.86));

  const edgeOpacity = clamp01(
    smoothstep(t * 9) * (1 - smoothstep((t - 0.47) * 4))
  );

  return {
    t,
    volumeTransform,
    boardTransform,
    castOpacity,
    shadeOpacity,
    obliqueTransform,
    obliqueOpacity,
    boardShadeOpacity,
    liningOpacity,
    edgeOpacity,
  };
}

export const BOOK_FLIGHT_OPEN_DURATION_MS = 600;
export const BOOK_FLIGHT_CLOSE_DURATION_MS = 560;

/** Generate sampled keyframes (81 points) for GPU-composited WAAPI playback. */
export function buildBookFlightSamples(
  params: BookFlightParams,
  steps = 80
): BookFlightSample[] {
  const count = Math.max(2, steps);
  return Array.from({ length: count + 1 }, (_, i) =>
    computeBookFlightSample(i / count, params)
  );
}
