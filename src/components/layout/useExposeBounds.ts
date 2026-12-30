import { useDesktopContentBounds } from "@/hooks/useDesktopContentBounds";
import type { DesktopContentBounds } from "@/utils/desktopContentBounds";
import { SIDE_STATUS_BAR_ATTRIBUTE } from "@/utils/platform";
import { readLiveWindowInsets } from "@/utils/windowInsets";
import { readMenubarBesideStatusPill } from "./menu-bar/menubarEdgePadding";

/** Both thumbnails and labels use the same viewport below the Duo menu row.
 * Preserve the horizontal bounds, which already account for side status bars. */
export function exposeBounds(
  bounds: DesktopContentBounds,
  besideStatusPill: boolean,
  sideStatusBar: boolean,
  readInsets: () => { topInset: number } = readLiveWindowInsets,
): DesktopContentBounds {
  if (!bounds.tabletop && !besideStatusPill && !sideStatusBar) return bounds;
  const y = Math.min(bounds.bottom, readInsets().topInset);
  return { ...bounds, y, height: bounds.bottom - y };
}

export function useExposeBounds(active: boolean) {
  const bounds = useDesktopContentBounds();
  if (!active) return bounds;
  return exposeBounds(
    bounds,
    readMenubarBesideStatusPill(),
    typeof document !== "undefined" && document.documentElement.hasAttribute(SIDE_STATUS_BAR_ATTRIBUTE),
  );
}
