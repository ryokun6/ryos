import type { ReactNode } from "react";

export interface MenuBarProps {
  children?: ReactNode;
  inWindowFrame?: boolean;
}

export interface ClockProps {
  enableExposeToggle?: boolean;
  enableCalendarOpen?: boolean;
  /** Desktop scale when the native clock already displays the time. */
  shortDateScale?: number;
}
