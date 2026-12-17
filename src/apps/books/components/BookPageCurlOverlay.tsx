import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import {
  computePageCurlGeometry,
  evaluateCurlSpring,
  evaluateTapCurlCurve,
  type CurlPhysicalDir,
  type CurlVerticalEdge,
} from "../utils/booksPageCurl";
import type { BooksTactileFinish } from "../utils/booksTactileTheme";

export interface BookPageCurlHandle {
  /** Start a smooth click/tap/keyboard/TTS page-curl turn. */
  startTapTurn: (
    physicalDir: CurlPhysicalDir,
    yRatio?: number,
    onSettle?: () => void
  ) => void;
  /** Update a live pre-commit drag preview (finger/pointer tracking). */
  updateDrag: (
    physicalDir: CurlPhysicalDir,
    pos: number,
    slope: number,
    edge: CurlVerticalEdge
  ) => void;
  /**
   * Release an active drag with critically-damped spring physics.
   * When `complete` is true, `onCommit` runs immediately so the real next/prev
   * epub.js page is revealed underneath as the leaf sweeps across.
   */
  releaseDrag: (
    complete: boolean,
    velocityPxPerMs: number,
    onCommit?: () => void,
    onSettle?: () => void
  ) => void;
  /** Cancel any in-flight curl immediately (e.g. chapter jump or resize). */
  cancel: () => void;
  /** Whether a live drag preview is currently active. */
  isDragging: () => boolean;
}

interface BookPageCurlOverlayProps {
  spread: 1 | 2;
  finish: BooksTactileFinish;
  overlayBackground: string;
}

interface ActiveCurlState {
  mode: "tap" | "drag" | "glide";
  dir: CurlPhysicalDir;
  edge: CurlVerticalEdge;
  pos: number;
  slope: number;
  /** True after epub.js has already switched to the destination page underneath. */
  committed: boolean;
  onSettle?: () => void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Imperative 60fps geometric page-curl overlay adapted from bookcase's `curl.js`.
 *
 * All frame updates mutate DOM element transforms/clip-paths directly via refs,
 * avoiding React re-renders during animations and pointer drags.
 */
export const BookPageCurlOverlay = forwardRef<
  BookPageCurlHandle,
  BookPageCurlOverlayProps
>(function BookPageCurlOverlay({ spread, finish, overlayBackground }, ref) {
  const rootRef = useRef<HTMLDivElement>(null);
  const outgoingRef = useRef<HTMLDivElement>(null);
  const previewCornerRef = useRef<HTMLDivElement>(null);
  const castRef = useRef<HTMLDivElement>(null);
  const foldRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const versoRef = useRef<HTMLDivElement>(null);
  const glossRef = useRef<HTMLDivElement>(null);

  const stateRef = useRef<ActiveCurlState | null>(null);
  const rafRef = useRef<number>(0);
  const lastTurnAtRef = useRef<number>(-Infinity);
  const spreadRef = useRef(spread);
  spreadRef.current = spread;

  const hideLayers = useCallback(() => {
    const root = rootRef.current;
    if (root) root.style.visibility = "hidden";
    const outgoing = outgoingRef.current;
    if (outgoing) {
      outgoing.style.display = "none";
      outgoing.style.clipPath = "none";
    }
    const preview = previewCornerRef.current;
    if (preview) {
      preview.style.display = "none";
      preview.style.clipPath = "inset(100%)";
    }
    const fold = foldRef.current;
    if (fold) fold.style.clipPath = "inset(100%)";
  }, []);

  const stopRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const settle = useCallback(() => {
    stopRaf();
    const active = stateRef.current;
    stateRef.current = null;
    hideLayers();
    active?.onSettle?.();
  }, [hideLayers, stopRaf]);

  const drawFrame = useCallback(
    (
      t: number,
      slope: number,
      dir: CurlPhysicalDir,
      edge: CurlVerticalEdge,
      committed: boolean
    ) => {
      const root = rootRef.current;
      const outgoing = outgoingRef.current;
      const preview = previewCornerRef.current;
      const cast = castRef.current;
      const fold = foldRef.current;
      const sheet = sheetRef.current;
      const verso = versoRef.current;
      const gloss = glossRef.current;
      if (
        !root ||
        !outgoing ||
        !preview ||
        !cast ||
        !fold ||
        !sheet ||
        !verso ||
        !gloss
      ) {
        return;
      }

      const W = root.clientWidth;
      const H = root.clientHeight;
      if (W < 2 || H < 2) {
        hideLayers();
        return;
      }

      const isSpread = spreadRef.current === 2;
      const geom = computePageCurlGeometry({
        t,
        slope,
        dir,
        edge,
        width: W,
        height: H,
        spread: isSpread,
        returning: false,
      });

      if (!geom.visible) {
        hideLayers();
        return;
      }

      // Outgoing page (post-commit) covers the active leaf and peels away to
      // reveal the real live epub.js destination page underneath.
      // Pre-commit drag shows the peeled corner mask over the still-live
      // current page instead.
      if (committed) {
        preview.style.display = "none";
        outgoing.style.display = "block";
        outgoing.style.width = isSpread ? "50%" : "100%";
        outgoing.style.left = isSpread && dir > 0 ? "50%" : "0%";
        outgoing.style.clipPath = geom.keptClipPath;
      } else {
        outgoing.style.display = "none";
        preview.style.display = "block";
        preview.style.clipPath = geom.peeledClipPath;
      }

      fold.style.clipPath = geom.bentClipPath;
      sheet.style.transform = geom.sheetTransform;
      verso.style.opacity = geom.versoOpacity.toFixed(3);

      const bandHeight = `${2 * geom.bandHalfHeight}px`;
      cast.style.width = `${(geom.bandRadius * 1.7).toFixed(1)}px`;
      cast.style.height = bandHeight;
      cast.style.transform = geom.castTransform;
      cast.style.opacity = geom.bandOpacity.toFixed(3);

      gloss.style.width = `${(geom.bandRadius * 3.4).toFixed(1)}px`;
      gloss.style.height = bandHeight;
      gloss.style.transform = geom.glossTransform;
      gloss.style.opacity = geom.bandOpacity.toFixed(3);

      root.style.visibility = "visible";
    },
    [hideLayers]
  );

  const startTapTurn = useCallback(
    (
      physicalDir: CurlPhysicalDir,
      yRatio = 0.72,
      onSettle?: () => void
    ) => {
      // Settle any prior turn cleanly so rapid flips stay responsive.
      if (stateRef.current) settle();

      if (prefersReducedMotion()) {
        onSettle?.();
        return;
      }

      const root = rootRef.current;
      const W = root?.clientWidth ?? 0;
      const H = root?.clientHeight ?? 0;
      if (!root || W < 2 || H < 2) {
        onSettle?.();
        return;
      }

      const now = performance.now();
      const gap = now - lastTurnAtRef.current;
      lastTurnAtRef.current = now;

      const edge: CurlVerticalEdge = yRatio < 0.5 ? -1 : 1;
      const leafWidth = spreadRef.current === 2 ? W / 2 : W;
      // Snappy duration, accelerating slightly on rapid consecutive page flips.
      const durationMs = clamp(gap * 0.84, 150, 310);

      const active: ActiveCurlState = {
        mode: "tap",
        dir: physicalDir,
        edge,
        pos: 0,
        slope: 0,
        committed: true,
        onSettle,
      };
      stateRef.current = active;

      let prevTime = now;
      let phase = 0;

      const tick = (timestamp: number) => {
        if (stateRef.current !== active) return;
        const dt = clamp(timestamp - prevTime, 0, 60);
        prevTime = Math.max(prevTime, timestamp);
        phase = clamp(phase + dt / durationMs, 0, 1);

        if (phase >= 1) {
          settle();
          return;
        }

        const { t, slope } = evaluateTapCurlCurve(phase, leafWidth, H);
        active.pos = t;
        active.slope = slope;
        drawFrame(t, slope, active.dir, active.edge, true);
        rafRef.current = requestAnimationFrame(tick);
      };

      const initial = evaluateTapCurlCurve(0.02, leafWidth, H);
      drawFrame(initial.t, initial.slope, active.dir, active.edge, true);
      rafRef.current = requestAnimationFrame(tick);
    },
    [drawFrame, settle]
  );

  const updateDrag = useCallback(
    (
      physicalDir: CurlPhysicalDir,
      pos: number,
      slope: number,
      edge: CurlVerticalEdge
    ) => {
      if (prefersReducedMotion()) return;
      stopRaf();

      const clampedPos = clamp(pos, 0, 0.96);
      const clampedSlope = clamp(slope, 0, 0.88);

      const active: ActiveCurlState = {
        mode: "drag",
        dir: physicalDir,
        edge,
        pos: clampedPos,
        slope: clampedSlope,
        committed: false,
      };
      stateRef.current = active;
      drawFrame(clampedPos, clampedSlope, physicalDir, edge, false);
    },
    [drawFrame, stopRaf]
  );

  const releaseDrag = useCallback(
    (
      complete: boolean,
      velocityPxPerMs: number,
      onCommit?: () => void,
      onSettle?: () => void
    ) => {
      const active = stateRef.current;
      if (!active) {
        if (complete) onCommit?.();
        onSettle?.();
        return;
      }

      if (complete) {
        lastTurnAtRef.current = performance.now();
        onCommit?.();
        active.committed = true;
      }

      const root = rootRef.current;
      const W = root?.clientWidth ?? 1;
      const leafWidth = spreadRef.current === 2 ? W / 2 : W;

      const from = active.pos;
      const to = complete ? 1 : 0;
      const delta = to - from;
      const dist = Math.abs(delta);

      if (prefersReducedMotion() || dist < 0.018) {
        active.onSettle = onSettle;
        settle();
        return;
      }

      stopRaf();
      active.mode = "glide";
      active.onSettle = onSettle;

      const ms = clamp(
        (110 + dist * 260) / (1 + Math.abs(velocityPxPerMs) * 1.9),
        75,
        340
      );
      const velocity =
        Math.max(0, Math.sign(delta) * velocityPxPerMs) / (leafWidth * 2);
      const speed0 = Math.min(6, (velocity * ms) / Math.max(0.01, dist));
      const initialSlope = active.slope;
      const begin = performance.now();

      const run = (now: number) => {
        if (stateRef.current !== active) return;
        const f = clamp((now - begin) / ms, 0, 1);
        if (f >= 1) {
          settle();
          return;
        }
        const p = evaluateCurlSpring(f, speed0);
        const t = clamp(from + delta * p, 0, 1);
        const nextSlope = Math.max(0, initialSlope * (1 - p));
        active.pos = t;
        active.slope = nextSlope;
        drawFrame(t, nextSlope, active.dir, active.edge, active.committed);
        rafRef.current = requestAnimationFrame(run);
      };

      drawFrame(from, initialSlope, active.dir, active.edge, active.committed);
      rafRef.current = requestAnimationFrame(run);
    },
    [drawFrame, settle, stopRaf]
  );

  const cancel = useCallback(() => {
    stopRaf();
    stateRef.current = null;
    hideLayers();
  }, [hideLayers, stopRaf]);

  const isDragging = useCallback(
    () => stateRef.current?.mode === "drag",
    []
  );

  useImperativeHandle(
    ref,
    () => ({
      startTapTurn,
      updateDrag,
      releaseDrag,
      cancel,
      isDragging,
    }),
    [cancel, isDragging, releaseDrag, startTapTurn, updateDrag]
  );

  useEffect(() => () => cancel(), [cancel]);

  const pageColor = finish.isTransparentGlass
    ? overlayBackground
    : finish.cssVars["--books-paper"] || overlayBackground;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="books-curl-root"
      style={
        {
          "--books-curl-verso": finish.curlVersoTint,
        } as React.CSSProperties
      }
    >
      {/* Pre-commit peeled corner preview (visible only during live drag before page swap). */}
      <div
        ref={previewCornerRef}
        className="books-curl-layer"
        style={{
          display: "none",
          backgroundColor: pageColor,
        }}
      >
        {!finish.isTransparentGlass && <div className="books-paper-grain" />}
      </div>

      {/* Outgoing leaf (post-commit) that peels away to reveal the live epub.js page. */}
      <div
        ref={outgoingRef}
        className="books-curl-outgoing"
        style={{
          display: "none",
          backgroundColor: pageColor,
        }}
      >
        {!finish.isTransparentGlass && <div className="books-paper-grain" />}
        <div className="books-curl-verso-lines" style={{ opacity: 0.45 }} />
      </div>

      {/* Directional cast shadow falling onto the revealed page along the fold angle. */}
      <div className="books-curl-layer" style={{ overflow: "hidden" }}>
        <div
          ref={castRef}
          className="books-curl-band"
          style={{
            background: `linear-gradient(90deg, ${finish.curlCastGradient})`,
          }}
        />
      </div>

      {/* Folded-back reverse side of the turning leaf + crease specular gloss. */}
      <div ref={foldRef} className="books-curl-layer">
        <div
          ref={sheetRef}
          className="books-curl-sheet"
          style={{
            backgroundColor: finish.curlBackfaceColor,
          }}
        >
          {!finish.isTransparentGlass && <div className="books-paper-grain" />}
          <div ref={versoRef} className="books-curl-verso-lines" />
        </div>
        <div
          ref={glossRef}
          className="books-curl-band"
          style={{
            background: `linear-gradient(90deg, ${finish.curlGlossGradient})`,
          }}
        />
      </div>
    </div>
  );
});
