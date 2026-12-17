import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { motion } from "motion/react";
import { clampBooksGutter, type BooksReaderSettings } from "@/stores/useBooksStore";
import { useThemeStore } from "@/stores/useThemeStore";
import {
  getReadingOverlayBackground,
  resolveEffectiveSpread,
  resolveOsAccentBaseHex,
  resolveReadingPalette,
} from "../utils/booksReader";
import {
  BOOK_FLIGHT_CLOSE_DURATION_MS,
  resolveBooksTactileFinish,
} from "../utils/booksTactileTheme";
import { useBookCover } from "../utils/useBookCover";
import { BookCover } from "./BookCover";
import { BookFlightOverlay } from "./BookFlightOverlay";
import type {
  BooksLibraryEntry,
  BookOriginRect,
} from "../hooks/useBooksLogic";

// Escape a value for safe use inside a double-quoted attribute selector
// (only backslash and double-quote can break the selector string).
const cssEscape = (value: string): string =>
  value.replace(/(["\\])/g, "\\$1");

interface BookCloseZoomProps {
  entry: BooksLibraryEntry;
  /** The Books window content box; the overlay is absolutely placed within it. */
  containerRef: RefObject<HTMLDivElement | null>;
  settings: BooksReaderSettings;
  osIsDark: boolean;
  /** Top inset (px) reserved for the macOS window titlebar above the open book. */
  topInset?: number;
  progressPct?: number;
  onDone: () => void;
}

/**
 * Transient overlay that mirrors the 3D book-open flight in reverse: the front
 * hardcover swings shut over the open page and arcs back down onto the
 * destination book in the (freshly mounted) shelf, then clears so the real
 * shelf book is revealed underneath. Rendered above the shelf in
 * BooksAppComponent so it survives the reader -> shelf swap.
 */
export function BookCloseZoom({
  entry,
  containerRef,
  settings,
  osIsDark,
  topInset = 0,
  progressPct = 0,
  onDone,
}: BookCloseZoomProps) {
  const accentBaseHex = useThemeStore((state) => resolveOsAccentBaseHex(state));
  const palette = resolveReadingPalette(settings, osIsDark, accentBaseHex);
  const finish = useMemo(
    () => resolveBooksTactileFinish(settings, palette),
    [palette, settings]
  );
  const overlayBackground = getReadingOverlayBackground(palette);
  const { info: coverInfo, loading: coverLoading } = useBookCover(
    entry.path,
    entry.modifiedAt
  );

  const [full, setFull] = useState<BookOriginRect | null>(null);
  const [target, setTarget] = useState<BookOriginRect | null>(null);
  const [ready, setReady] = useState(false);
  const hiddenDestElRef = useRef<HTMLElement | null>(null);
  const doneRef = useRef(false);

  const restoreDestinationVisibility = () => {
    const el = hiddenDestElRef.current;
    if (el) {
      el.style.opacity = "";
      hiddenDestElRef.current = null;
    }
  };

  const finishClose = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    restoreDestinationVisibility();
    onDone();
  };

  useEffect(() => () => restoreDestinationVisibility(), []);

  // Measure full-bleed synchronously (before paint, so the overlay covers the
  // shelf with no flash), then resolve the destination book's rect once the
  // freshly-mounted shelf has genuinely settled.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      finishClose();
      return;
    }
    const cRect = container.getBoundingClientRect();
    setFull({
      top: topInset,
      left: 0,
      width: cRect.width,
      height: Math.max(1, cRect.height - topInset),
    });

    let raf = 0;

    const findBook = (): HTMLElement | null =>
      container.querySelector<HTMLElement>(
        `[data-book-path="${cssEscape(entry.path)}"]`
      );

    const scroller = (): HTMLElement =>
      container.querySelector<HTMLElement>("[data-books-scroll]") ?? container;

    const visibleEnough = (rect: DOMRect, viewport: DOMRect): boolean => {
      const visW =
        Math.min(rect.right, viewport.right) -
        Math.max(rect.left, viewport.left);
      const visH =
        Math.min(rect.bottom, viewport.bottom) -
        Math.max(rect.top, viewport.top);
      if (visW <= 0 || visH <= 0) return false;
      const area = rect.width * rect.height;
      return area > 0 && (visW * visH) / area >= 0.5;
    };

    const commit = (el: HTMLElement | null, rect: DOMRect | null) => {
      const c = containerRef.current;
      if (c) {
        const containerRect = c.getBoundingClientRect();
        // Synchronize full viewport dimensions with the exact same frame as target
        // measurement so closing coordinates cannot drift if the window settled.
        setFull({
          top: topInset,
          left: 0,
          width: containerRect.width,
          height: Math.max(1, containerRect.height - topInset),
        });
        if (el && rect && rect.width > 0 && rect.height > 0) {
          const viewport = scroller().getBoundingClientRect();
          if (visibleEnough(rect, viewport)) {
            // Clear any hover tilt on the parent slot before hiding the cover.
            el.closest(".books-shelf-slot")?.classList.remove("is-hovered");
            // Hide the resting shelf book during flight so there is no duplicate
            // copy sitting behind the landing hardcover.
            el.style.opacity = "0";
            hiddenDestElRef.current = el;
            setTarget({
              top: rect.top - containerRect.top - topInset,
              left: rect.left - containerRect.left,
              width: rect.width,
              height: rect.height,
            });
          }
        }
      }
      setReady(true);
    };

    const scrollIntoView = (el: HTMLElement) => {
      const sc = scroller();
      if (sc === container) return;
      const er = el.getBoundingClientRect();
      const sr = sc.getBoundingClientRect();
      const margin = 12;
      if (er.top < sr.top + margin) {
        sc.scrollTop -= sr.top + margin - er.top;
      } else if (er.bottom > sr.bottom - margin) {
        sc.scrollTop += er.bottom - (sr.bottom - margin);
      }
    };

    const MAX_FRAMES = 40;
    const REQUIRED_STABLE = 3;
    let frames = 0;
    let stableCount = 0;
    let prev: DOMRect | null = null;
    let didScroll = false;

    const rectsClose = (a: DOMRect, b: DOMRect): boolean =>
      Math.abs(a.top - b.top) < 0.5 &&
      Math.abs(a.left - b.left) < 0.5 &&
      Math.abs(a.width - b.width) < 0.5 &&
      Math.abs(a.height - b.height) < 0.5;

    const tick = () => {
      const c = containerRef.current;
      if (!c) {
        finishClose();
        return;
      }
      frames += 1;
      const containerRect = c.getBoundingClientRect();
      const el = findBook();
      const rect = el?.getBoundingClientRect() ?? null;

      if (containerRect.width < 1 || containerRect.height < 1 || !rect) {
        if (frames < MAX_FRAMES) {
          raf = requestAnimationFrame(tick);
        } else {
          commit(null, null);
        }
        return;
      }

      const stable = !!prev && rectsClose(rect, prev);
      stableCount = stable ? stableCount + 1 : 0;
      prev = rect;

      if (stableCount < REQUIRED_STABLE) {
        if (frames < MAX_FRAMES) {
          raf = requestAnimationFrame(tick);
        } else {
          commit(null, null);
        }
        return;
      }

      if (el && !didScroll) {
        didScroll = true;
        scrollIntoView(el);
        prev = null;
        stableCount = 0;
        raf = requestAnimationFrame(tick);
        return;
      }

      commit(el, rect);
    };

    raf = requestAnimationFrame(tick);

    const safety = window.setTimeout(
      finishClose,
      BOOK_FLIGHT_CLOSE_DURATION_MS + 1200
    );

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(safety);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.path]);

  if (!full) return null;

  const estimatedRenderHostWidth = Math.max(
    0,
    full.width - 2 * clampBooksGutter(settings.gutterPx) - (finish.isTransparentGlass ? 0 : 24)
  );
  const spread = resolveEffectiveSpread({
    columnMode: settings.columnMode,
    renderHostWidth: estimatedRenderHostWidth,
  });

  // Before the shelf target resolves, hold an opaque page-colored veil so the
  // newly mounted shelf never flashes before the book folds shut.
  if (!ready) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-50"
        style={{ top: full.top, backgroundColor: overlayBackground }}
      />
    );
  }

  // Destination book is visible on the shelf: play the 3D hardcover close flight.
  if (target) {
    return (
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-50 overflow-hidden"
        style={{ top: full.top }}
      >
        <BookFlightOverlay
          direction="close"
          entry={entry}
          coverInfo={coverInfo}
          coverLoading={coverLoading}
          originRect={target}
          viewportWidth={full.width}
          viewportHeight={full.height}
          spread={spread}
          progressPct={progressPct}
          isDarkShelf={osIsDark}
          finish={finish}
          overlayBackground={overlayBackground}
          onComplete={finishClose}
        />
      </div>
    );
  }

  // Off-screen fallback: clean fade out without flying to an arbitrary edge.
  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-50 overflow-hidden"
      style={{ top: full.top, backgroundColor: overlayBackground }}
      initial={{ opacity: 1 }}
      animate={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: "easeOut" }}
      onAnimationComplete={finishClose}
    >
      <BookCover
        title={entry.name}
        fileName={entry.fileName}
        info={coverInfo}
        loading={coverLoading}
        large
        fit="contain"
      />
    </motion.div>
  );
}
