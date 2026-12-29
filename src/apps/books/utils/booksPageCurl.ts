/**
 * Geometric page-curl math & critically-damped spring physics adapted from
 * bookcase's `curl.js`.
 *
 * All geometry is computed in pure TypeScript so both the imperative 60fps
 * overlay (`BookPageCurlOverlay`) and unit tests share the exact same formulas.
 */

const clamp = (value: number, min = 0, max = 1): number =>
  Math.min(max, Math.max(min, value));

export type CurlPhysicalDir = 1 | -1;
export type CurlVerticalEdge = 1 | -1;

export interface PageCurlGeometryInput {
  /** Normalized curl progress in [0, 1]. */
  t: number;
  /** Diagonal fold slope (>= 0). */
  slope: number;
  /** Physical turn direction: 1 pulls from right -> left, -1 pulls left -> right. */
  dir: CurlPhysicalDir;
  /** Vertical corner origin: 1 = bottom corner, -1 = top corner. */
  edge: CurlVerticalEdge;
  /** Total page surface width (px). */
  width: number;
  /** Total page surface height (px). */
  height: number;
  /** True for a two-page spread (each leaf is half the surface width). */
  spread: boolean;
  /**
   * True when unfolding a single page back from the binding edge (e.g.
   * turning to the previous page in portrait / single-page mode).
   */
  returning?: boolean;
}

export interface PageCurlGeometry {
  visible: boolean;
  /** Clip-path for the outgoing front page (hiding what has already peeled away). */
  keptClipPath: string;
  /** Clip-path for the peeled corner area exposed during drag preview & cast-shadow clipping. */
  peeledClipPath: string;
  /** Clip-path for the curled-back reverse leaf. */
  bentClipPath: string;
  /** 2D reflection matrix applied to the curled-back leaf's inner sheet. */
  sheetTransform: string;
  /** Transform for the directional cast shadow falling on the revealed page. */
  castTransform: string;
  /** Transform for the specular crease/gloss highlight along the fold spine. */
  glossTransform: string;
  /** Opacity of both cast shadow and specular gloss bands. */
  bandOpacity: number;
  /** Opacity of the faint verso ghosting on the curled-back leaf (single-page mode). */
  versoOpacity: number;
  /** Half-height (diagonal span) used to size the shadow & gloss bands. */
  bandHalfHeight: number;
  /** Base radius (px) for shadow & gloss band widths. */
  bandRadius: number;
}

/**
 * Remove near-duplicate consecutive vertices and reject degenerate zero-area
 * polygons so `clip-path: polygon(...)` never rasterizes 1px stray hairlines.
 */
function sanitizePolygon(
  points: ReadonlyArray<readonly [number, number]>
): Array<[number, number]> {
  const cleaned: Array<[number, number]> = [];
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = cleaned[cleaned.length - 1];
    if (prev && Math.hypot(x - prev[0], y - prev[1]) < 0.15) continue;
    cleaned.push([x, y]);
  }
  while (
    cleaned.length > 1 &&
    Math.hypot(
      cleaned[0][0] - cleaned[cleaned.length - 1][0],
      cleaned[0][1] - cleaned[cleaned.length - 1][1]
    ) < 0.15
  ) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return [];

  // Shoelace area check — discard razor-thin slivers (< 0.5 px^2) that cause seam lines.
  let twiceArea = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const [x1, y1] = cleaned[i];
    const [x2, y2] = cleaned[(i + 1) % cleaned.length];
    twiceArea += x1 * y2 - x2 * y1;
  }
  if (Math.abs(twiceArea) < 1) return [];
  return cleaned;
}

function toPolygonClipPath(
  points: ReadonlyArray<readonly [number, number]>
): string {
  const clean = sanitizePolygon(points);
  if (clean.length < 3) return "inset(100%)";
  return `polygon(${clean
    .map(([x, y]) => `${x.toFixed(2)}px ${y.toFixed(2)}px`)
    .join(",")})`;
}

/**
 * Compute exact fold polygon clips, reflection matrix, and shadow/gloss band
 * transforms for a turning book leaf.
 */
export function computePageCurlGeometry(
  input: PageCurlGeometryInput
): PageCurlGeometry {
  const { width: W, height: H, edge, spread } = input;
  const returning = Boolean(input.returning);
  const w = spread ? W / 2 : W;
  const D = Math.ceil(Math.hypot(w, H)) + 4;
  const rad = Math.min(78, w * 0.15);

  const rawT = clamp(input.t, 0, 1);
  if (W <= 0 || H <= 0 || rawT < 0.002 || rawT >= 0.998) {
    return {
      visible: false,
      keptClipPath: rawT >= 0.998 !== returning ? "inset(100%)" : "none",
      peeledClipPath: "inset(100%)",
      bentClipPath: "inset(100%)",
      sheetTransform: "none",
      castTransform: "none",
      glossTransform: "none",
      bandOpacity: 0,
      versoOpacity: 0,
      bandHalfHeight: D,
      bandRadius: rad,
    };
  }

  let t = rawT;
  let slope = Math.max(0, Number.isFinite(input.slope) ? input.slope : 0);
  const dir: CurlPhysicalDir = returning ? (input.dir > 0 ? -1 : 1) : input.dir;
  if (returning) {
    slope = Math.min(slope, ((t * w) / Math.max(1, H)) * 0.65);
    t = 1 - t;
  }

  const k = Math.min(slope, Math.sqrt((1 - t) / Math.max(0.0001, t)));
  const a = dir / Math.hypot(1, k);
  const b = edge * k * Math.abs(a);
  const px = dir > 0 ? W : 0;
  const py = edge > 0 ? H : 0;
  const c = a * px + b * py - (w * t) / Math.abs(a);

  const dist = ([x, y]: readonly [number, number]): number => a * x + b * y - c;
  const rect: ReadonlyArray<readonly [number, number]> = [
    [px, 0],
    [px, H],
    [px - dir * w, H],
    [px - dir * w, 0],
  ];

  const kept: Array<[number, number]> = [];
  const peeled: Array<[number, number]> = [];
  const bent: Array<[number, number]> = [];
  const leftOffset = spread && dir > 0 ? w : 0;

  for (let i = 0; i < 4; i++) {
    const [x, y] = rect[i];
    const [u, v] = rect[(i + 1) % 4];
    const d = dist(rect[i]);
    const h = dist(rect[(i + 1) % 4]);
    if (d <= 0) kept.push([x - leftOffset, y]);
    if (d >= 0) {
      peeled.push([x, y]);
      bent.push([x - 2 * a * d, y - 2 * b * d]);
    }
    if (d < 0 !== h < 0) {
      const r = d / (d - h);
      const X = x + (u - x) * r;
      const Y = y + (v - y) * r;
      // Keep exact shared fold intersection points (no offset) so the seam
      // between the outgoing leaf and curled backface never leaves a gap/line.
      kept.push([X - leftOffset, Y]);
      peeled.push([X, Y]);
      bent.push([X, Y]);
    }
  }

  // Exact 2D reflection matrix across the fold line ax + by = c.
  const m = 1 - 2 * a * a;
  const n = -2 * a * b;
  const o = 1 - 2 * b * b;
  const sign = spread ? -1 : 1;
  const tx = spread ? W : 0;
  const sheetTransform = `matrix(${(m * sign).toFixed(5)},${(n * sign).toFixed(5)},${n.toFixed(5)},${o.toFixed(5)},${(m * tx + 2 * a * c).toFixed(2)},${(n * tx + 2 * b * c).toFixed(2)})`;

  const lift = Math.pow(Math.sin(Math.PI * t), 0.62);
  const edgeFade = clamp(Math.min(t, 1 - t) / 0.04, 0, 1);
  const foldX = px - (a * w * t) / Math.abs(a);
  const foldY = py - (b * w * t) / Math.abs(a) - D;
  const angle = Math.atan2(b, a);
  const scaleFactor = 0.14 + 0.86 * lift;
  const bandPrefix = `translate3d(${foldX.toFixed(2)}px,${foldY.toFixed(2)}px,0) rotate(${angle.toFixed(5)}rad) scaleX(`;

  return {
    visible: true,
    keptClipPath: toPolygonClipPath(kept),
    peeledClipPath: toPolygonClipPath(peeled),
    bentClipPath: toPolygonClipPath(bent),
    sheetTransform,
    castTransform: `${bandPrefix}${scaleFactor.toFixed(4)})`,
    glossTransform: `${bandPrefix}${(-scaleFactor).toFixed(4)})`,
    bandOpacity: Math.min(1, 3.6 * lift) * edgeFade,
    versoOpacity: lift * edgeFade * (spread ? 0.06 : 0.11),
    bandHalfHeight: D,
    bandRadius: rad,
  };
}

const CURL_SPRING_DAMPING = 6.15;
const CURL_SPRING_FREQUENCY = 3.45;

/**
 * Evaluate the release spring curve at normalized progress `f ∈ [0, 1]`
 * given initial dimensionless velocity `speed0`.
 */
export function evaluateCurlSpring(f: number, speed0 = 0): number {
  const clampedF = clamp(f, 0, 1);
  if (clampedF <= 0) return 0;
  if (clampedF >= 1) return 1;
  const d = CURL_SPRING_DAMPING;
  const w = CURL_SPRING_FREQUENCY;
  const v0 = clamp(speed0, -4, 6);
  return (
    1 -
    Math.exp(-d * clampedF) *
      (Math.cos(w * clampedF) + ((d - v0) / w) * Math.sin(w * clampedF))
  );
}

/**
 * Evaluate the smooth tap/keyboard page-turn progress and natural corner bend
 * at linear phase `phase ∈ [0, 1]`.
 */
export function evaluateTapCurlCurve(
  phase: number,
  leafWidth: number,
  height: number
): { t: number; slope: number } {
  const p = clamp(phase, 0, 1);
  const t = p * (1 + p * (1 - p));
  const bend = Math.min(0.16, (leafWidth / Math.max(1, height)) * 0.29);
  const slope = bend * Math.sin(Math.PI * Math.sqrt(t));
  return { t, slope };
}

/**
 * Determine whether a released interactive drag-curl should complete the page
 * turn or spring back to the current page (adapted from `curl.js` `release`).
 */
export function shouldCompleteCurlDrag({
  pos,
  velocity,
  distancePx,
  viewportWidth,
}: {
  pos: number;
  /** Signed release velocity in px/ms along the turn direction. */
  velocity: number;
  /** Signed drag travel in px along the turn direction. */
  distancePx: number;
  viewportWidth: number;
}): boolean {
  if (velocity <= -0.32) return false;
  return (
    pos >= 0.175 ||
    (velocity > 0.3 && distancePx > 10) ||
    distancePx > Math.min(95, viewportWidth * 0.22)
  );
}

/**
 * Compute interactive drag slope from pointer deltas, matching `curl.js`
 * `track()`.
 */
export function computeDragCurlSlope({
  pos,
  dx,
  dy,
  leafWidth,
  height,
  edge,
}: {
  pos: number;
  dx: number;
  dy: number;
  leafWidth: number;
  height: number;
  edge: CurlVerticalEdge;
}): number {
  const arc = Math.min(0.19, (leafWidth / Math.max(1, height)) * 0.32);
  return clamp(
    arc * Math.sin(Math.PI * Math.sqrt(clamp(pos, 0, 1))) +
      (dy * edge) / Math.max(90, Math.abs(dx)),
    0,
    0.88
  );
}
