import type { ReactNode } from "react";

export interface MenuBarProps {
  children?: ReactNode;
  inWindowFrame?: boolean;
}

export interface ClockProps {
  enableExposeToggle?: boolean;
  enableCalendarOpen?: boolean;
  /** Show only the date when the native clock already displays the time. */
  shortDate?: boolean;
}
