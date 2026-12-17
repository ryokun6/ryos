import { motion } from "motion/react";
import { useCallback, useRef, type CSSProperties, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { usePointerLongPress } from "@/hooks/usePointerLongPress";
import type {
  BooksLibraryEntry,
  BookOriginRect,
} from "../hooks/useBooksLogic";
import type { BookProgress } from "@/stores/useBooksStore";
import { BookCover } from "./BookCover";
import { BookSpineOverlay } from "./BookSpineOverlay";
import { colorFromString } from "../utils/booksReader";
import { computeShelfBookTilt } from "../utils/booksTactileTheme";
import { useBookCover } from "../utils/useBookCover";
import type { BookCoverInfo } from "../utils/useBookCover";

interface ShelfBookProps {
  entry: BooksLibraryEntry;
  progress?: BookProgress;
  onOpen: (entry: BooksLibraryEntry, originRect?: BookOriginRect) => void;
  /** Open the right-click / long-press context menu at the given viewport point. */
  onContextMenu?: (entry: BooksLibraryEntry, x: number, y: number) => void;
  /** When true, the book shares a `layoutId` so it morphs to/from list view. */
  morphLayout?: boolean;
  /** Animate the layout change (only true on a grid<->list toggle). */
  layoutAnimated?: boolean;
  /** Dim the cover in dark mode (restored on hover). */
  isDark?: boolean;
}

// Shared-layout transition for the book morph between grid and list views.
export const COVER_LAYOUT_TRANSITION = {
  layout: { duration: 0.4, ease: [0.32, 0.72, 0, 1] as const },
};

// Instant (no-op) layout transition. Used for every layout change that ISN'T a
// grid<->list toggle (e.g. the async library populating, covers loading, the
// window-open resize reflow) so those settle silently — while `layout`/
// `layoutId` stay attached from mount, keeping Framer's projection snapshots
// fresh so the real toggle morph still starts from the correct position.
export const INSTANT_LAYOUT_TRANSITION = {
  layout: { duration: 0 },
};

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function captureMatrixPose(el: HTMLElement | null): number[] | undefined {
  if (!el || typeof window === "undefined" || typeof DOMMatrixReadOnly === "undefined") {
    return undefined;
  }
  const transform = window.getComputedStyle(el).transform;
  if (!transform || transform === "none") return undefined;
  try {
    return Array.from(new DOMMatrixReadOnly(transform).toFloat64Array());
  } catch {
    return undefined;
  }
}

/**
 * The whole visible "book" — cover + spine highlight + shadow + (grid-only)
 * 3D page slabs & reading-progress badge. It carries the shared `layoutId`, so
 * the entire book morphs between the grid and list layouts. The list variant
 * hides the on-cover progress badge and 3D slabs.
 */
export function BookMorphCover({
  entry,
  info,
  loading,
  percent,
  variant,
  morphLayout,
  layoutAnimated,
  isDark,
  coverRef,
  cover3dRef,
}: {
  entry: BooksLibraryEntry;
  info: BookCoverInfo | null;
  loading: boolean;
  percent: number;
  variant: "grid" | "list";
  morphLayout?: boolean;
  /** Animate layout changes (true only on a grid<->list toggle); otherwise the
   *  change applies instantly so initial load / reflow stays static. */
  layoutAnimated?: boolean;
  /** Dim the cover in dark mode (restored to full brightness on hover). */
  isDark?: boolean;
  coverRef?: Ref<HTMLDivElement>;
  cover3dRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const isGrid = variant === "grid";
  const displayTitle = info?.title || entry.name;
  const spineColor = colorFromString(entry.fileName).bg;

  if (!isGrid) {
    return (
      <motion.div
        ref={coverRef}
        data-book-path={entry.path}
        layoutId={morphLayout ? `bookcover-${entry.path}` : undefined}
        layout={morphLayout}
        transition={
          layoutAnimated ? COVER_LAYOUT_TRANSITION : INSTANT_LAYOUT_TRANSITION
        }
        className={cn(
          "relative h-[52px] w-[36px] shrink-0 overflow-hidden rounded-[2px] rounded-l-[3px] transition-[filter] duration-200",
          isDark && "brightness-[0.85] group-hover:brightness-100"
        )}
        style={{
          boxShadow:
            "0 1px 1px rgba(39,18,4,0.45), 1px 3px 6px rgba(24,10,0,0.52), 0 0 1px rgba(50,32,16,0.48)",
        }}
      >
        <BookCover
          title={entry.name}
          fileName={entry.fileName}
          info={info}
          loading={loading}
          progressInset={false}
        />
        <BookSpineOverlay variant="list" />
      </motion.div>
    );
  }

  return (
    <motion.div
      ref={coverRef}
      data-book-path={entry.path}
      layoutId={morphLayout ? `bookcover-${entry.path}` : undefined}
      layout={morphLayout}
      transition={
        layoutAnimated ? COVER_LAYOUT_TRANSITION : INSTANT_LAYOUT_TRANSITION
      }
      className={cn(
        "relative h-[160px] w-[104px] shrink-0 transition-[filter] duration-200",
        isDark && "brightness-[0.85] group-hover:brightness-100"
      )}
      style={{ transformStyle: "preserve-3d" }}
    >
      <div ref={cover3dRef} className="books-shelf-cover-3d">
        {/* 3D hardcover book depth slabs revealed as the book tilts on hover. */}
        <span aria-hidden className="books-slab-back" />
        <span
          aria-hidden
          className="books-slab-spine"
          style={{ "--books-spine-color": spineColor } as CSSProperties}
        >
          <span className="books-slab-spine-title">{displayTitle}</span>
        </span>
        <span aria-hidden className="books-slab-fore" />
        <span aria-hidden className="books-slab-head" />
        <span aria-hidden className="books-slab-tail" />

        {/* Front cover face */}
        <div
          className={cn(
            "relative h-full w-full overflow-hidden rounded-[2px] rounded-l-[4px] transition-shadow duration-200",
            "shadow-[0_2px_3px_rgba(33,11,0,0.6),0_6px_10px_-3px_rgba(32,9,0,0.68),-2px_0_3px_-2px_rgba(0,0,0,0.45)]",
            "group-hover:shadow-[0_1px_2px_rgba(35,19,6,0.65)]"
          )}
          style={{ transform: "translateZ(0.2px)" }}
        >
          <BookCover
            title={entry.name}
            fileName={entry.fileName}
            info={info}
            loading={loading}
            progressInset={percent > 0}
          />
          <BookSpineOverlay variant="grid" />
          {percent > 0 && (
            <span className="pointer-events-none absolute bottom-0 left-0 right-0 bg-black/55 px-1 py-[2px] text-center text-[9px] font-os-ui text-white">
              {percent >= 100
                ? t("apps.books.shelf.finished")
                : t("apps.books.shelf.percentRead", { percent })}
            </span>
          )}
        </div>
      </div>
    </motion.div>
  );
}

export function ShelfBook({
  entry,
  progress,
  onOpen,
  onContextMenu,
  morphLayout,
  layoutAnimated,
  isDark,
}: ShelfBookProps) {
  const { info, loading } = useBookCover(entry.path, entry.modifiedAt);
  const percent = progress ? Math.round(progress.percentage * 100) : 0;
  const slotRef = useRef<HTMLButtonElement>(null);
  const cover3dRef = useRef<HTMLDivElement>(null);

  // Long-press (mouse or touch) opens the context menu; the hook's
  // consumeClickIfLongPressFired guards the click-to-open that follows.
  const longPress = usePointerLongPress((e) => {
    onContextMenu?.(entry, e.clientX, e.clientY);
  });

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === "touch" || e.buttons !== 0 || prefersReducedMotion()) {
        return;
      }
      const slot = slotRef.current;
      if (!slot) return;
      const tilt = computeShelfBookTilt(
        e.clientX,
        e.clientY,
        slot.getBoundingClientRect()
      );
      slot.classList.add("is-hovered");
      slot.style.setProperty("--books-pitch", `${tilt.pitchDeg.toFixed(2)}deg`);
      slot.style.setProperty("--books-yaw", `${tilt.yawDeg.toFixed(2)}deg`);
      slot.style.setProperty("--books-shine", `${tilt.shinePct.toFixed(1)}%`);
      slot.style.setProperty("--books-cast-x", `${tilt.castXPx.toFixed(2)}px`);
    },
    []
  );

  const handlePointerLeave = useCallback(() => {
    slotRef.current?.classList.remove("is-hovered");
  }, []);

  return (
    <button
      ref={slotRef}
      type="button"
      onClick={(e) => {
        if (longPress.consumeClickIfLongPressFired()) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const pose = captureMatrixPose(cover3dRef.current);
        onOpen(entry, {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          pose,
        });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu?.(entry, e.clientX, e.clientY);
      }}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onMouseDown={longPress.onMouseDown}
      onMouseMove={longPress.onMouseMove}
      onMouseUp={longPress.onMouseUp}
      onMouseLeave={longPress.onMouseLeave}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
      onTouchCancel={longPress.onTouchCancel}
      // Stationary slot owns perspective & contact shadow so hover tilt
      // measures against a stable box and the morphing book is never clipped.
      className="books-shelf-slot group relative block h-[160px] w-[104px] shrink-0 touch-pan-y focus:outline-none"
      title={info?.title || entry.name}
    >
      <span aria-hidden className="books-contact-shadow" />
      <BookMorphCover
        entry={entry}
        info={info}
        loading={loading}
        percent={percent}
        variant="grid"
        morphLayout={morphLayout}
        layoutAnimated={layoutAnimated}
        isDark={isDark}
        cover3dRef={cover3dRef}
      />
    </button>
  );
}
