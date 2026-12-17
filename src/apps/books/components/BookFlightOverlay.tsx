import { useEffect, useRef, type CSSProperties } from "react";
import type { BooksLibraryEntry } from "../hooks/useBooksLogic";
import type { BookCoverInfo } from "../utils/useBookCover";
import {
  BOOK_FLIGHT_CLOSE_DURATION_MS,
  BOOK_FLIGHT_OPEN_DURATION_MS,
  buildBookFlightSamples,
  type BookFlightRect,
  type BooksTactileFinish,
  buildTactileStyle,
} from "../utils/booksTactileTheme";
import { BookCover } from "./BookCover";

interface BookFlightOverlayProps {
  direction: "open" | "close";
  entry: BooksLibraryEntry;
  coverInfo: BookCoverInfo | null;
  coverLoading: boolean;
  /** Shelf book rect in viewport-local coordinates. */
  originRect: BookFlightRect;
  /** Optional 16-element matrix3d captured from the hovered 3D shelf cover. */
  originPose?: readonly number[] | null;
  viewportWidth: number;
  viewportHeight: number;
  spread: 1 | 2;
  progressPct: number;
  finish: BooksTactileFinish;
  overlayBackground: string;
  onComplete: () => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 3D hardcover book open/close flight transition adapted from bookcase's
 * `#shell` / `#board` / `#lining` / `#oblique` / `#cast` choreography.
 *
 * Uses GPU-composited Web Animations API keyframes with automatic fallback to a
 * short fade when `prefers-reduced-motion: reduce` is active or WAAPI is
 * unavailable.
 */
export function BookFlightOverlay({
  direction,
  entry,
  coverInfo,
  coverLoading,
  originRect,
  originPose,
  viewportWidth,
  viewportHeight,
  spread,
  progressPct,
  finish,
  overlayBackground,
  onComplete,
}: BookFlightOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const shadeRef = useRef<HTMLDivElement>(null);
  const castRef = useRef<HTMLDivElement>(null);
  const volumeRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const liningRef = useRef<HTMLDivElement>(null);
  const boardShadeRef = useRef<HTMLDivElement>(null);
  const obliqueRef = useRef<HTMLDivElement>(null);
  const foreRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const reverse = direction === "close";
  const leafWidth = Math.max(1, viewportWidth / spread);
  const shellLeft = viewportWidth - leafWidth;
  const flightDepth = Math.min(34, Math.max(10, leafWidth * 0.056));

  useEffect(() => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      onCompleteRef.current();
    };

    const root = rootRef.current;
    const volume = volumeRef.current;
    const board = boardRef.current;
    const shade = shadeRef.current;
    const cast = castRef.current;
    const lining = liningRef.current;
    const boardShade = boardShadeRef.current;
    const oblique = obliqueRef.current;
    const fore = foreRef.current;
    const foot = footRef.current;

    if (
      !root ||
      !volume ||
      !board ||
      viewportWidth < 2 ||
      viewportHeight < 2
    ) {
      done();
      return;
    }

    const canAnimate = typeof volume.animate === "function";
    if (prefersReducedMotion() || !canAnimate) {
      if (canAnimate && root) {
        const fade = root.animate(
          reverse
            ? [{ opacity: 1 }, { opacity: 0 }]
            : [{ opacity: 0.92 }, { opacity: 0 }],
          { duration: 180, easing: "ease-out", fill: "both" }
        );
        fade.onfinish = done;
        const safety = window.setTimeout(done, 240);
        return () => {
          window.clearTimeout(safety);
          fade.cancel();
        };
      }
      const timer = window.setTimeout(done, 16);
      return () => window.clearTimeout(timer);
    }

    const duration = reverse
      ? BOOK_FLIGHT_CLOSE_DURATION_MS
      : BOOK_FLIGHT_OPEN_DURATION_MS;

    const samples = buildBookFlightSamples({
      origin: originRect,
      viewportWidth,
      viewportHeight,
      spread,
      reverse,
      hingePx: spread === 1 ? 6 : 0,
      pose: reverse ? null : originPose,
    });

    const opts: KeyframeAnimationOptions = {
      duration,
      fill: "both",
      direction: reverse ? "reverse" : "normal",
    };

    const animations: Animation[] = [];
    const play = (el: HTMLElement | null, frames: Keyframe[]) => {
      if (!el) return null;
      const anim = el.animate(frames, opts);
      animations.push(anim);
      return anim;
    };

    const travel = play(
      volume,
      samples.map((s) => ({ transform: s.volumeTransform }))
    );

    play(
      cast,
      samples.map((s) => ({
        transform: s.volumeTransform,
        opacity: s.castOpacity,
      }))
    );

    play(
      board,
      samples.map((s) => ({ transform: s.boardTransform }))
    );

    play(
      shade,
      samples.map((s) => ({ opacity: s.shadeOpacity }))
    );

    play(
      oblique,
      samples.map((s) => ({
        opacity: s.obliqueOpacity,
        transform: s.obliqueTransform,
      }))
    );

    play(
      boardShade,
      samples.map((s) => ({ opacity: s.boardShadeOpacity }))
    );

    play(
      lining,
      samples.map((s) => ({ opacity: s.liningOpacity }))
    );

    const edgeFrames = samples.map((s) => ({ opacity: s.edgeOpacity }));
    play(fore, edgeFrames);
    play(foot, edgeFrames);

    // Fade the page bed out at the very tail of the open flight so the live
    // epub.js surface underneath settles cleanly without a hard cut.
    if (!reverse) {
      play(root, [
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: 0.9 },
        { opacity: 0, offset: 1 },
      ]);
    }

    if (travel) {
      travel.onfinish = done;
    }

    const safety = window.setTimeout(done, duration + 250);

    return () => {
      window.clearTimeout(safety);
      for (const anim of animations) {
        try {
          anim.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [
    originPose,
    originRect,
    reverse,
    spread,
    viewportHeight,
    viewportWidth,
  ]);

  const rootStyle = buildTactileStyle(finish, progressPct, {
    "--books-flight-depth": `${flightDepth.toFixed(1)}px`,
  } as CSSProperties);

  const pageColor = finish.isTransparentGlass
    ? overlayBackground
    : finish.cssVars["--books-paper"] || overlayBackground;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="books-flight-root"
      style={rootStyle}
    >
      <div ref={shadeRef} className="books-flight-shade" />
      <div
        ref={castRef}
        className="books-flight-cast"
        style={{
          left: shellLeft,
          width: leafWidth,
          transformOrigin: `${shellLeft}px 50%`,
        }}
      />
      <div
        ref={volumeRef}
        className="books-flight-volume"
        style={{ transformOrigin: `${shellLeft}px 50%` }}
      >
        <div
          className="books-flight-shell"
          style={{ left: shellLeft, width: leafWidth }}
        >
          <div ref={foreRef} className="books-flight-fore" />
          <div ref={footRef} className="books-flight-foot" />

          {/* Right-hand / base page bed revealed as the front board opens. */}
          <div
            className="books-flight-page-bed"
            style={{ backgroundColor: pageColor }}
          >
            {!finish.isTransparentGlass && (
              <div className="books-paper-grain" />
            )}
          </div>

          {/* Oblique shadow cast by the opening cover onto the page bed. */}
          <div ref={obliqueRef} className="books-flight-oblique" />

          {/* Front hardcover board that swings 0deg -> -180deg on its left spine. */}
          <div ref={boardRef} className="books-flight-board">
            <div
              className="books-flight-jacket"
              style={{ backgroundColor: overlayBackground }}
            >
              <BookCover
                title={entry.name}
                fileName={entry.fileName}
                info={coverInfo}
                loading={coverLoading}
                fit="cover"
              />
              <span className="books-cover-lighting" />
            </div>

            {/* Inner endpaper / facing left page on the back of the board. */}
            <div ref={liningRef} className="books-flight-lining">
              <div
                className="books-flight-lining-paper"
                style={{ backgroundColor: pageColor }}
              >
                {!finish.isTransparentGlass && (
                  <div className="books-paper-grain" />
                )}
              </div>
              <div
                ref={boardShadeRef}
                className="books-flight-board-shade"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
