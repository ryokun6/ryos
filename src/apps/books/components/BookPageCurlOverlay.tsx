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
import {
  mountSnapshotIntoIframe,
  type EpubPageSnapshot,
} from "../utils/booksPageSnapshot";
import type { BooksTactileFinish } from "../utils/booksTactileTheme";

export interface BookPageCurlHandle {
  /**
   * Freeze the real outgoing page synchronously before calling `rendition.next()`
   * / `rendition.prev()` so epub.js can navigate underneath with zero flicker.
   */
  prepareTurn: (
    physicalDir: CurlPhysicalDir,
    outgoingSnapshot: EpubPageSnapshot | null
  ) => void;
  /**
   * Start the 60fps page-curl animation once epub.js has rendered the real
   * incoming page underneath.
   */
  playPreparedTurn: (
    physicalDir: CurlPhysicalDir,
    yRatio?: number,
    incomingSnapshot?: EpubPageSnapshot | null,
    onSettle?: () => void
  ) => void;
  /** Begin a live pointer/touch drag-curl with real outgoing & peek snapshots. */
  beginDrag: (
    physicalDir: CurlPhysicalDir,
    edge: CurlVerticalEdge,
    outgoingSnapshot: EpubPageSnapshot | null,
    incomingPeekSnapshot: EpubPageSnapshot | null
  ) => void;
  /** Update the live drag-curl position and diagonal slope. */
  updateDrag: (pos: number, slope: number, edge: CurlVerticalEdge) => void;
  /**
   * Release an active drag with critically-damped spring physics.
   * When `complete` is true, `commitNavigation` runs and resolves once epub.js
   * has painted the destination page underneath, then the leaf glides to 1.
   */
  releaseDrag: (
    complete: boolean,
    velocityPxPerMs: number,
    commitNavigation?: () => Promise<EpubPageSnapshot | null> | EpubPageSnapshot | null | void,
    onSettle?: () => void
  ) => void;
  /** Settle any active turn cleanly before starting a new one. */
  finish: () => void;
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
  mode: "prepared" | "tap" | "drag" | "glide";
  dir: CurlPhysicalDir;
  edge: CurlVerticalEdge;
  pos: number;
  slope: number;
  /** True once epub.js underneath is showing the destination page. */
  committed: boolean;
  hasOutgoingSnapshot: boolean;
  hasIncomingBackface: boolean;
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
 * Uses persistent same-origin `about:blank` snapshot iframes so the curling
 * outgoing leaf, non-turning spread half, live drag peek, and spread backface
 * all display real rendered EPUB content with zero fake stripes or seam lines.
 */
export const BookPageCurlOverlay = forwardRef<
  BookPageCurlHandle,
  BookPageCurlOverlayProps
>(function BookPageCurlOverlay({ spread, finish, overlayBackground }, ref) {
  const rootRef = useRef<HTMLDivElement>(null);

  // Layer A: Static non-turning half of a 2-page spread (keeps the opposite
  // outgoing page rock-steady while the active leaf flips over the spine).
  const staticHalfRef = useRef<HTMLDivElement>(null);
  const staticClipRef = useRef<HTMLDivElement>(null);
  const staticFrameRef = useRef<HTMLIFrameElement>(null);

  // Layer B: Pre-commit drag destination preview (clipped strictly to peeledClipPath).
  const previewCornerRef = useRef<HTMLDivElement>(null);
  const previewClipRef = useRef<HTMLDivElement>(null);
  const previewFrameRef = useRef<HTMLIFrameElement>(null);

  // Layer C: Outgoing turning leaf (clipped by keptClipPath).
  const outgoingRef = useRef<HTMLDivElement>(null);
  const outgoingClipRef = useRef<HTMLDivElement>(null);
  const outgoingFrameRef = useRef<HTMLIFrameElement>(null);

  // Layer D: Directional cast shadow (clipped strictly to peeledClipPath).
  const castClipRef = useRef<HTMLDivElement>(null);
  const castRef = useRef<HTMLDivElement>(null);

  // Layer E: Curled-back leaf (clipped by bentClipPath) + specular crease gloss.
  const foldRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetClipRef = useRef<HTMLDivElement>(null);
  const sheetFrameRef = useRef<HTMLIFrameElement>(null);
  const glossRef = useRef<HTMLDivElement>(null);

  const stateRef = useRef<ActiveCurlState | null>(null);
  const outgoingSnapshotRef = useRef<EpubPageSnapshot | null>(null);
  const rafRef = useRef<number>(0);
  const lastTurnAtRef = useRef<number>(-Infinity);
  const releaseSeqRef = useRef<number>(0);
  const spreadRef = useRef(spread);
  spreadRef.current = spread;

  const hideLayers = useCallback(() => {
    const root = rootRef.current;
    if (root) root.style.visibility = "hidden";

    if (staticHalfRef.current) staticHalfRef.current.style.display = "none";
    if (previewCornerRef.current) {
      previewCornerRef.current.style.display = "none";
      previewCornerRef.current.style.clipPath = "inset(100%)";
    }
    if (outgoingRef.current) {
      outgoingRef.current.style.display = "none";
      outgoingRef.current.style.clipPath = "none";
    }
    if (castClipRef.current) {
      castClipRef.current.style.display = "none";
      castClipRef.current.style.clipPath = "inset(100%)";
    }
    if (foldRef.current) {
      foldRef.current.style.display = "none";
      foldRef.current.style.clipPath = "inset(100%)";
    }
  }, []);

  const stopRaf = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const settle = useCallback(() => {
    releaseSeqRef.current += 1;
    stopRaf();
    const active = stateRef.current;
    stateRef.current = null;
    outgoingSnapshotRef.current = null;
    hideLayers();
    active?.onSettle?.();
  }, [hideLayers, stopRaf]);

  const mountOutgoingLayers = useCallback(
    (dir: CurlPhysicalDir, outgoingSnapshot: EpubPageSnapshot | null): boolean => {
      const root = rootRef.current;
      const W = root?.clientWidth ?? 0;
      const isSpread = spreadRef.current === 2;
      const halfW = W / 2;

      const outgoing = outgoingRef.current;
      const staticHalf = staticHalfRef.current;
      if (!outgoing || !staticHalf || W < 2) return false;

      const outgoingOffsetX = isSpread && dir > 0 ? halfW : 0;
      outgoing.style.width = isSpread ? "50%" : "100%";
      outgoing.style.left = isSpread && dir > 0 ? "50%" : "0%";
      const mountedOutgoing = mountSnapshotIntoIframe(
        outgoingFrameRef.current,
        outgoingClipRef.current,
        outgoingSnapshot,
        outgoingOffsetX
      );

      if (isSpread) {
        const staticOffsetX = dir > 0 ? 0 : halfW;
        staticHalf.style.width = "50%";
        staticHalf.style.left = dir > 0 ? "0%" : "50%";
        mountSnapshotIntoIframe(
          staticFrameRef.current,
          staticClipRef.current,
          outgoingSnapshot,
          staticOffsetX
        );
      } else {
        staticHalf.style.display = "none";
      }

      return mountedOutgoing;
    },
    []
  );

  const mountBackfaceLayer = useCallback(
    (
      incomingSnapshot: EpubPageSnapshot | null,
      outgoingSnapshot: EpubPageSnapshot | null
    ): boolean => {
      const isSpread = spreadRef.current === 2;
      const sheetClip = sheetClipRef.current;
      if (isSpread) {
        const mounted = mountSnapshotIntoIframe(
          sheetFrameRef.current,
          sheetClip,
          incomingSnapshot,
          0
        );
        if (sheetClip) sheetClip.style.opacity = mounted ? "1" : "0";
        return mounted;
      }

      // Single-page mode: subtle mirrored ghost of the outgoing page on the
      // reverse side of the paper (just like curl.js), never opaque stripes.
      const mounted = mountSnapshotIntoIframe(
        sheetFrameRef.current,
        sheetClip,
        outgoingSnapshot,
        0
      );
      if (sheetClip) sheetClip.style.opacity = mounted ? "0.08" : "0";
      return false;
    },
    []
  );

  const drawFrame = useCallback(
    (
      t: number,
      slope: number,
      dir: CurlPhysicalDir,
      edge: CurlVerticalEdge,
      committed: boolean,
      hasIncomingBackface: boolean
    ) => {
      const root = rootRef.current;
      const staticHalf = staticHalfRef.current;
      const outgoing = outgoingRef.current;
      const preview = previewCornerRef.current;
      const castClip = castClipRef.current;
      const cast = castRef.current;
      const fold = foldRef.current;
      const sheet = sheetRef.current;
      const sheetClip = sheetClipRef.current;
      const gloss = glossRef.current;
      if (
        !root ||
        !staticHalf ||
        !outgoing ||
        !preview ||
        !castClip ||
        !cast ||
        !fold ||
        !sheet ||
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

      // In 2-page spread mode after epub.js has swapped underneath, keep the
      // non-turning outgoing half mounted so it stays still until the curled
      // leaf lands on top of it.
      staticHalf.style.display = isSpread && committed ? "block" : "none";

      if (committed) {
        preview.style.display = "none";
        outgoing.style.display = "block";
        outgoing.style.clipPath = geom.keptClipPath;
      } else {
        // Pre-commit drag: live epub.js page stays visible in the unpeeled area,
        // while `preview` shows the peeked destination page inside `peeledClipPath`.
        outgoing.style.display = "none";
        preview.style.display = "block";
        preview.style.clipPath = geom.peeledClipPath;
      }

      // Clip cast shadow strictly to the peeled/revealed area so it can never
      // bleed across the fold line or leave stray lines on the opposite page.
      castClip.style.display = geom.bandOpacity > 0.002 ? "block" : "none";
      castClip.style.clipPath = geom.peeledClipPath;

      const bandHeight = `${2 * geom.bandHalfHeight}px`;
      cast.style.width = `${(geom.bandRadius * 1.7).toFixed(1)}px`;
      cast.style.height = bandHeight;
      cast.style.transform = geom.castTransform;
      cast.style.opacity = geom.bandOpacity.toFixed(3);

      fold.style.display = "block";
      fold.style.clipPath = geom.bentClipPath;
      sheet.style.transform = geom.sheetTransform;
      if (sheetClip && !isSpread) {
        sheetClip.style.opacity = geom.versoOpacity.toFixed(3);
      } else if (sheetClip && isSpread) {
        sheetClip.style.opacity = hasIncomingBackface ? "1" : "0";
      }

      gloss.style.width = `${(geom.bandRadius * 3.4).toFixed(1)}px`;
      gloss.style.height = bandHeight;
      gloss.style.transform = geom.glossTransform;
      gloss.style.opacity = geom.bandOpacity.toFixed(3);

      root.style.visibility = "visible";
    },
    [hideLayers]
  );

  const prepareTurn = useCallback(
    (
      physicalDir: CurlPhysicalDir,
      outgoingSnapshot: EpubPageSnapshot | null
    ) => {
      if (prefersReducedMotion()) return;
      if (stateRef.current) settle();

      const root = rootRef.current;
      const outgoing = outgoingRef.current;
      const staticHalf = staticHalfRef.current;
      if (!root || !outgoing || !staticHalf || root.clientWidth < 2) return;

      outgoingSnapshotRef.current = outgoingSnapshot;
      const mountedOutgoing = mountOutgoingLayers(physicalDir, outgoingSnapshot);
      const isSpread = spreadRef.current === 2;

      // Hold the exact outgoing page covering the viewport while epub.js
      // navigates underneath (so cross-chapter or async scroll never flashes).
      if (previewCornerRef.current) {
        previewCornerRef.current.style.display = "none";
      }
      if (castClipRef.current) castClipRef.current.style.display = "none";
      if (foldRef.current) foldRef.current.style.display = "none";

      staticHalf.style.display = isSpread ? "block" : "none";
      outgoing.style.display = "block";
      outgoing.style.clipPath = "none";
      root.style.visibility = "visible";

      stateRef.current = {
        mode: "prepared",
        dir: physicalDir,
        edge: 1,
        pos: 0,
        slope: 0,
        committed: true,
        hasOutgoingSnapshot: mountedOutgoing,
        hasIncomingBackface: false,
      };
    },
    [mountOutgoingLayers, settle]
  );

  const playPreparedTurn = useCallback(
    (
      physicalDir: CurlPhysicalDir,
      yRatio = 0.72,
      incomingSnapshot: EpubPageSnapshot | null = null,
      onSettle?: () => void
    ) => {
      if (prefersReducedMotion()) {
        settle();
        onSettle?.();
        return;
      }

      const root = rootRef.current;
      const W = root?.clientWidth ?? 0;
      const H = root?.clientHeight ?? 0;
      if (!root || W < 2 || H < 2) {
        settle();
        onSettle?.();
        return;
      }

      const outgoingSnapshot = outgoingSnapshotRef.current;
      if (!stateRef.current || stateRef.current.mode !== "prepared") {
        mountOutgoingLayers(physicalDir, outgoingSnapshot);
      }

      const hasIncomingBackface = mountBackfaceLayer(
        incomingSnapshot,
        outgoingSnapshot
      );

      const now = performance.now();
      const gap = now - lastTurnAtRef.current;
      lastTurnAtRef.current = now;

      const edge: CurlVerticalEdge = yRatio < 0.5 ? -1 : 1;
      const leafWidth = spreadRef.current === 2 ? W / 2 : W;
      const durationMs = clamp(gap * 0.84, 175, 340);

      const active: ActiveCurlState = {
        mode: "tap",
        dir: physicalDir,
        edge,
        pos: 0,
        slope: 0,
        committed: true,
        hasOutgoingSnapshot: Boolean(outgoingSnapshot),
        hasIncomingBackface,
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
        drawFrame(
          t,
          slope,
          active.dir,
          active.edge,
          true,
          active.hasIncomingBackface
        );
        rafRef.current = requestAnimationFrame(tick);
      };

      const initial = evaluateTapCurlCurve(0.02, leafWidth, H);
      drawFrame(
        initial.t,
        initial.slope,
        active.dir,
        active.edge,
        true,
        active.hasIncomingBackface
      );
      rafRef.current = requestAnimationFrame(tick);
    },
    [drawFrame, mountBackfaceLayer, mountOutgoingLayers, settle]
  );

  const beginDrag = useCallback(
    (
      physicalDir: CurlPhysicalDir,
      edge: CurlVerticalEdge,
      outgoingSnapshot: EpubPageSnapshot | null,
      incomingPeekSnapshot: EpubPageSnapshot | null
    ) => {
      if (prefersReducedMotion()) return;
      if (stateRef.current) settle();

      outgoingSnapshotRef.current = outgoingSnapshot;
      const mountedOutgoing = mountOutgoingLayers(physicalDir, outgoingSnapshot);

      // Mount real same-chapter next/prev page inside the peeled preview corner.
      mountSnapshotIntoIframe(
        previewFrameRef.current,
        previewClipRef.current,
        incomingPeekSnapshot,
        0
      );

      const hasIncomingBackface = mountBackfaceLayer(
        incomingPeekSnapshot,
        outgoingSnapshot
      );

      stateRef.current = {
        mode: "drag",
        dir: physicalDir,
        edge,
        pos: 0,
        slope: 0,
        committed: false,
        hasOutgoingSnapshot: mountedOutgoing,
        hasIncomingBackface,
      };
    },
    [mountBackfaceLayer, mountOutgoingLayers, settle]
  );

  const updateDrag = useCallback(
    (pos: number, slope: number, edge: CurlVerticalEdge) => {
      if (prefersReducedMotion()) return;
      const active = stateRef.current;
      if (!active || active.mode !== "drag") return;
      stopRaf();

      const clampedPos = clamp(pos, 0, 0.96);
      const clampedSlope = clamp(slope, 0, 0.88);
      active.pos = clampedPos;
      active.slope = clampedSlope;
      active.edge = edge;

      drawFrame(
        clampedPos,
        clampedSlope,
        active.dir,
        edge,
        false,
        active.hasIncomingBackface
      );
    },
    [drawFrame, stopRaf]
  );

  const releaseDrag = useCallback(
    (
      complete: boolean,
      velocityPxPerMs: number,
      commitNavigation?: () =>
        | Promise<EpubPageSnapshot | null>
        | EpubPageSnapshot
        | null
        | void,
      onSettle?: () => void
    ) => {
      const active = stateRef.current;
      if (!active) {
        if (complete && commitNavigation) void commitNavigation();
        onSettle?.();
        return;
      }

      const seq = ++releaseSeqRef.current;

      const startGlide = (incomingSnapshot?: EpubPageSnapshot | null) => {
        if (releaseSeqRef.current !== seq || stateRef.current !== active) {
          return;
        }

        if (complete) {
          active.committed = true;
          if (incomingSnapshot) {
            active.hasIncomingBackface = mountBackfaceLayer(
              incomingSnapshot,
              outgoingSnapshotRef.current
            );
          }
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
          drawFrame(
            t,
            nextSlope,
            active.dir,
            active.edge,
            active.committed,
            active.hasIncomingBackface
          );
          rafRef.current = requestAnimationFrame(run);
        };

        drawFrame(
          from,
          initialSlope,
          active.dir,
          active.edge,
          active.committed,
          active.hasIncomingBackface
        );
        rafRef.current = requestAnimationFrame(run);
      };

      if (complete && commitNavigation) {
        lastTurnAtRef.current = performance.now();
        // Freeze the unpeeled outgoing spread half & leaf over the viewport
        // while keeping the peeled preview visible so epub.js can navigate
        // underneath without flashing the incoming spread onto the left half.
        const root = rootRef.current;
        const staticHalf = staticHalfRef.current;
        const outgoing = outgoingRef.current;
        if (root && staticHalf && outgoing && active.hasOutgoingSnapshot) {
          const W = root.clientWidth;
          const H = root.clientHeight;
          const isSpread = spreadRef.current === 2;
          if (W >= 2 && H >= 2) {
            const geom = computePageCurlGeometry({
              t: active.pos,
              slope: active.slope,
              dir: active.dir,
              edge: active.edge,
              width: W,
              height: H,
              spread: isSpread,
            });
            if (geom.visible) {
              staticHalf.style.display = isSpread ? "block" : "none";
              outgoing.style.display = "block";
              outgoing.style.clipPath = geom.keptClipPath;
            }
          }
        }
        Promise.resolve(commitNavigation())
          .then((incoming) => startGlide(incoming ?? null))
          .catch(() => startGlide(null));
      } else {
        startGlide(null);
      }
    },
    [drawFrame, mountBackfaceLayer, settle, stopRaf]
  );

  const cancel = useCallback(() => {
    releaseSeqRef.current += 1;
    stopRaf();
    stateRef.current = null;
    outgoingSnapshotRef.current = null;
    hideLayers();
  }, [hideLayers, stopRaf]);

  const finishCurl = useCallback(() => {
    if (stateRef.current) settle();
  }, [settle]);

  const isDragging = useCallback(
    () => stateRef.current?.mode === "drag",
    []
  );

  useImperativeHandle(
    ref,
    () => ({
      prepareTurn,
      playPreparedTurn,
      beginDrag,
      updateDrag,
      releaseDrag,
      finish: finishCurl,
      cancel,
      isDragging,
    }),
    [
      beginDrag,
      cancel,
      finishCurl,
      isDragging,
      playPreparedTurn,
      prepareTurn,
      releaseDrag,
      updateDrag,
    ]
  );

  useEffect(() => () => cancel(), [cancel]);

  const pageColor = finish.isTransparentGlass
    ? overlayBackground
    : finish.cssVars["--books-paper"] || overlayBackground;

  return (
    <div ref={rootRef} aria-hidden="true" className="books-curl-root">
      {/* Static non-turning half of a 2-page spread while the opposite page curls over. */}
      <div
        ref={staticHalfRef}
        className="books-curl-pane"
        style={{ display: "none", backgroundColor: pageColor }}
      >
        <div
          ref={staticClipRef}
          className="books-curl-snapshot-clip"
          style={{ display: "none" }}
        >
          <iframe
            ref={staticFrameRef}
            title="Book page static half"
            srcDoc="<!DOCTYPE html><html><head></head><body></body></html>"
            sandbox="allow-same-origin"
            tabIndex={-1}
            className="books-curl-snapshot-frame"
          />
        </div>
        {!finish.isTransparentGlass && <div className="books-paper-grain" />}
      </div>

      {/* Pre-commit peeled corner preview showing the real next/prev page while dragging. */}
      <div
        ref={previewCornerRef}
        className="books-curl-layer"
        style={{ display: "none", backgroundColor: pageColor }}
      >
        <div
          ref={previewClipRef}
          className="books-curl-snapshot-clip"
          style={{ display: "none" }}
        >
          <iframe
            ref={previewFrameRef}
            title="Book page drag preview"
            srcDoc="<!DOCTYPE html><html><head></head><body></body></html>"
            sandbox="allow-same-origin"
            tabIndex={-1}
            className="books-curl-snapshot-frame"
          />
        </div>
        {!finish.isTransparentGlass && <div className="books-paper-grain" />}
      </div>

      {/* Outgoing leaf (post-commit) holding the real outgoing page as it peels away. */}
      <div
        ref={outgoingRef}
        className="books-curl-pane"
        style={{ display: "none", backgroundColor: pageColor }}
      >
        <div
          ref={outgoingClipRef}
          className="books-curl-snapshot-clip"
          style={{ display: "none" }}
        >
          <iframe
            ref={outgoingFrameRef}
            title="Book outgoing page"
            srcDoc="<!DOCTYPE html><html><head></head><body></body></html>"
            sandbox="allow-same-origin"
            tabIndex={-1}
            className="books-curl-snapshot-frame"
          />
        </div>
        {!finish.isTransparentGlass && <div className="books-paper-grain" />}
      </div>

      {/* Directional cast shadow clipped strictly to the peeled/revealed page region. */}
      <div
        ref={castClipRef}
        className="books-curl-layer"
        style={{ display: "none" }}
      >
        <div
          ref={castRef}
          className="books-curl-band"
          style={{
            background: `linear-gradient(90deg, ${finish.curlCastGradient})`,
          }}
        />
      </div>

      {/* Folded-back reverse side of the turning leaf + specular crease gloss. */}
      <div
        ref={foldRef}
        className="books-curl-layer"
        style={{ display: "none" }}
      >
        <div
          ref={sheetRef}
          className="books-curl-sheet"
          style={{
            backgroundColor:
              spread === 2 ? pageColor : finish.curlBackfaceColor,
          }}
        >
          <div
            ref={sheetClipRef}
            className="books-curl-snapshot-clip"
            style={{ display: "none" }}
          >
            <iframe
              ref={sheetFrameRef}
              title="Book curled page reverse"
              srcDoc="<!DOCTYPE html><html><head></head><body></body></html>"
              sandbox="allow-same-origin"
              tabIndex={-1}
              className="books-curl-snapshot-frame"
            />
          </div>
          {!finish.isTransparentGlass && <div className="books-paper-grain" />}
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
