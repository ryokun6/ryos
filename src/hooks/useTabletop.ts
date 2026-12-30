import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { isIosShell } from "@/utils/platform";
import { createTabletopInput } from "@/utils/tabletopInput";

/** Measurements in display points. Only the desktop is scaled, not the controls. */
export interface TabletopLayout {
  scale: number;
  clearance: number;
}

type Input = ReturnType<typeof createTabletopInput>;
export interface TabletopClient extends Pick<Input, "pointer" | "type" | "system"> {
  layout: (next: TabletopLayout | null) => void;
}

const layout = createStore<TabletopLayout | null>(() => null);
export function useTabletop() {
  return useStore(layout);
}

/** The shell replays the current fold state on connection. Never infer it from
 * screen size: browsers, Electron and older shells own their existing layout. */
export function connectTabletop(
  shell = window.ryosDesktop,
  makeInput = createTabletopInput,
) {
  if (!shell || !isIosShell(shell) || !shell.connectTabletop) return;
  let input: Input | undefined;
  function update(next: TabletopLayout | null) {
    if (next && (!Number.isFinite(next.scale) || next.scale <= 0 ||
      !Number.isFinite(next.clearance) || next.clearance < 0)) return;
    const previous = layout.getState();
    if (previous?.scale === next?.scale && previous?.clearance === next?.clearance) return;
    if (previous?.scale !== next?.scale) {
      input?.dispose();
      input = next ? makeInput(next.scale) : undefined;
    }
    layout.setState(next, true);
  }
  const disconnect = shell.connectTabletop({
    layout: update,
    pointer: (...args) => input?.pointer(...args),
    type: (...args) => input?.type(...args),
    system: (...args) => input?.system(...args),
  });
  return () => {
    disconnect();
    update(null);
  };
}
