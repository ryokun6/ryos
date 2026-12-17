interface BookSpineOverlayProps {
  variant: "grid" | "list";
}

/**
 * Tactile spine groove, hinge highlight, edge bevels, and pointer-tracked
 * specular sheen on book covers (grid and list miniatures).
 */
export function BookSpineOverlay({ variant }: BookSpineOverlayProps) {
  return (
    <span
      aria-hidden
      className={
        variant === "grid"
          ? "books-cover-lighting"
          : "books-cover-lighting-list"
      }
    />
  );
}
