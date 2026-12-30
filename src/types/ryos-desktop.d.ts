import type { ChatMessage, ChatRoom } from "@/shared/contracts/chat";
import type {
  DesktopChatNotificationConfig,
  DesktopChatNotificationManageResult,
  DesktopChatNotificationState,
} from "@/utils/desktopChatNotificationPolicy";

/**
 * Auto-update lifecycle status pushed from the Electron main process.
 * Mirrors `UpdateStatus` in electron/updater.ts — keep the two in sync.
 */
export type RyosDesktopUpdateStatus =
  | { state: "checking" }
  | { state: "available"; version: string }
  | { state: "not-available"; version: string }
  | { state: "downloading"; percent: number; version: string }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string };

export interface RyosDesktopFileFilter {
  name: string;
  extensions: string[];
}

export interface RyosDesktopOpenFileOptions {
  title?: string;
  filters?: RyosDesktopFileFilter[];
  multiSelections?: boolean;
}

export interface RyosDesktopOpenedFile {
  name: string;
  size: number;
  lastModified: number;
  data: ArrayBuffer;
}

export type RyosDesktopOpenFileResult =
  | { canceled: true }
  | { canceled: false; files: RyosDesktopOpenedFile[] };

export interface RyosDesktopSaveFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: RyosDesktopFileFilter[];
  data: ArrayBuffer;
}

export type RyosDesktopSaveFileResult =
  | { canceled: true }
  | { canceled: false; filePath: string };

export interface RyosDesktopNotificationOptions {
  title: string;
  body?: string;
  chatRoomId?: string | null;
}

export type RyosDesktopNotificationResult =
  | { shown: true }
  | {
      shown: false;
      reason: "untrusted" | "unsupported" | "invalid-payload" | "foreground";
    };

export type RyosDesktopChatNotificationManageResult =
  DesktopChatNotificationManageResult;

export type RyosDesktopChatNotificationStatus =
  DesktopChatNotificationManageResult;

export type RyosDesktopChatNotificationEvent =
  | { type: "room-created"; room: ChatRoom }
  | { type: "room-deleted"; roomId: string }
  | { type: "room-updated"; room: ChatRoom }
  | { type: "rooms-updated"; rooms: ChatRoom[] }
  | {
      type: "room-message";
      message: ChatMessage;
      incrementUnread: boolean;
      showInMain: boolean;
      showInRenderer: boolean;
    }
  | { type: "message-deleted"; roomId: string; messageId: string };

/**
 * Host-shell features the renderer may rely on. Any shell that injects
 * `window.ryosDesktop` (Electron, the iOS WKWebView wrapper, …) should declare
 * these explicitly; an omitted key means the shell does not provide it.
 */
export interface RyosDesktopCapabilities {
  /**
   * Frameless native desktop window: macOS traffic lights inset over the
   * menubar, CSS `-webkit-app-region: drag` areas, double-click to maximize,
   * and fullscreen change events.
   */
  windowChrome?: boolean;
  /**
   * ⌘/Ctrl+W and ⌘/Ctrl+M reach the renderer (the host does not reserve them),
   * so the real command-modifier window shortcuts are active and advertised.
   */
  windowShortcuts?: boolean;
  /**
   * The shell is a downloadable desktop build that updates itself via
   * `checkForUpdates` / `quitAndInstall` (desktop download/update prompts apply).
   */
  selfUpdate?: boolean;
}

/** Native haptic patterns; the iOS shell plays a selection tick for anything else. */
export type RyosHapticPattern =
  | "light"
  | "medium"
  | "heavy"
  | "rigid"
  | "soft"
  | "selection"
  | "success"
  | "warning"
  | "error";

/** iOS shell: what happened to a `window.open` popup sheet. */
export interface RyosAuthPopupStatus {
  status: "presented" | "failed" | "refused" | "closed";
  reason?: string;
  /** The URL the page passed to `window.open`. */
  url: string;
}

export interface RyosAuthSheetOptions {
  /** https page that starts the sign-in. */
  url: string;
  /** Custom scheme (optionally `scheme://prefix`) the sign-in finishes on. */
  callback: string;
  /** Why the sheet is being used; shows up in the shell's `[auth]` log. */
  reason?: string;
}

/**
 * Desktop shell API exposed by Electron preload (window.ryosDesktop) and the
 * iOS WKWebView wrapper. Optional members are only injected by some shells.
 */
export interface RyosDesktopApi {
  /** Electron reports `process.platform`; the iOS WKWebView shell reports `"ios"`. */
  platform: NodeJS.Platform | "ios";
  /** New iOS shells only. Register once, replay the current layout, unsubscribe on teardown. */
  connectTabletop?: (client: import("@/hooks/useTabletop").TabletopClient) => () => void;
  /**
   * Declared shell features. Electron builds that predate this field omit it;
   * see `resolveDesktopCapabilities` for the fallback.
   */
  capabilities?: RyosDesktopCapabilities;
  isFullscreen: () => Promise<boolean>;
  onFullscreenChange: (callback: (fullscreen: boolean) => void) => () => void;
  toggleMaximize: () => Promise<void>;
  /** Open one or more native files and return their contents to the sandboxed renderer. */
  openFile: (
    options?: RyosDesktopOpenFileOptions
  ) => Promise<RyosDesktopOpenFileResult>;
  /** Save bytes through a native save dialog without exposing Node APIs. */
  saveFile: (
    options: RyosDesktopSaveFileOptions
  ) => Promise<RyosDesktopSaveFileResult>;
  /** Native shell version (app.getVersion()). */
  getVersion: () => Promise<string>;
  /** Whether this trusted desktop renderer can ask the OS to show notifications. */
  canShowNotifications: () => Promise<boolean>;
  /** Whether the desktop shell should mirror the next toast to a native OS notification. */
  shouldShowNativeNotification: () => Promise<boolean>;
  /** Show a text-only native OS notification from the sandboxed renderer. */
  showNotification: (
    options: RyosDesktopNotificationOptions
  ) => Promise<RyosDesktopNotificationResult>;
  /**
   * Start/refresh the Electron main-process chat notification service with
   * public realtime config and minimal chat state. A `{ managed: true }`
   * result (even `ready: false`, which the iOS shell always returns) keeps
   * `updateChatNotificationState` flowing; only `ready: true` hands
   * notifications off from the renderer.
   */
  configureChatNotifications: (
    config: DesktopChatNotificationConfig,
    state: DesktopChatNotificationState
  ) => Promise<RyosDesktopChatNotificationManageResult>;
  /** Update minimal renderer state used by the main chat notification service. */
  updateChatNotificationState: (
    state: DesktopChatNotificationState
  ) => Promise<RyosDesktopChatNotificationManageResult>;
  /** Stop main-process chat notifications, usually on logout or unsupported config. */
  stopChatNotifications: () => Promise<void>;
  /** Subscribe to sanitized chat realtime events forwarded from Electron main. */
  onChatNotificationEvent: (
    callback: (event: RyosDesktopChatNotificationEvent) => void
  ) => () => void;
  /** Subscribe to service health/status changes from Electron main. */
  onChatNotificationStatus: (
    callback: (status: RyosDesktopChatNotificationStatus) => void
  ) => () => void;
  /** Subscribe to native notification click routing from Electron main. */
  onOpenChatRoomFromNotification: (
    callback: (roomId: string | null) => void
  ) => () => void;
  /** Manually trigger an update check; resolves with the available version, if any. */
  checkForUpdates: () => Promise<string | null>;
  /** Quit and install a downloaded update (no-op if none is ready). */
  quitAndInstall: () => Promise<void>;
  /** Subscribe to update lifecycle events. Returns an unsubscribe fn. */
  onUpdateStatus: (
    callback: (status: RyosDesktopUpdateStatus) => void
  ) => () => void;
  /** iOS shell: play a native haptic. */
  playHaptic?: (pattern: RyosHapticPattern) => void;
  /**
   * iOS shell: how far in CSS px the system status cluster (camera, clock,
   * Wi-Fi) reaches down the side status-bar strip. 150 on the folded iPhone
   * Duo, 88 open, 0 without a side bar. Absent on other shells; treat as 0.
   * Changes fire a `ryos-status-bar-extent` window event.
   */
  sideStatusBarExtent?: number;
  /** iOS shell: whether the camera is part of that cluster (folded iPhone Duo only). */
  sideStatusBarHasCamera?: boolean;
  /**
   * iOS shell: centre of the side status column, in CSS px from the screen
   * edge that holds the strip (about 48 in the 84px Duo strip). 0 or absent
   * when unknown; the side dock then centres in the strip.
   */
  sideStatusBarCenter?: number;
  /**
   * iOS shell: paint status-bar glyphs dark or light to match the wallpaper
   * behind them. "dark" means dark glyphs.
   */
  setStatusBarTone?: (tone: "light" | "dark") => Promise<void>;
  /**
   * iOS shell: run a redirect-based sign-in in the system auth sheet
   * (ASWebAuthenticationSession). Resolves with the URL that reached
   * `callback`; rejects with "cancelled" when the user closes the sheet.
   */
  openAuthSheet?: (options: RyosAuthSheetOptions) => Promise<{ url: string }>;
  /** iOS shell: subscribe to popup sheet outcomes. Returns an unsubscribe fn. */
  onAuthPopupStatus?: (
    callback: (status: RyosAuthPopupStatus) => void
  ) => () => void;
  /**
   * iOS shell: device battery. The shell also backs `navigator.getBattery()`
   * with it when the page has none (WKWebView). Changes fire a
   * `ryos-battery` window event (detail = the same object).
   */
  getBattery?: () => Promise<RyosBatteryStatus>;
  /** iOS shell: subscribe to battery changes. Returns an unsubscribe fn. */
  onBatteryChange?: (callback: (status: RyosBatteryStatus) => void) => () => void;
}

/**
 * iOS shell device battery. An unknown battery (the simulator) reads as
 * level 1, charging — the Battery Status API's no-battery values.
 */
export interface RyosBatteryStatus {
  /** 0..1 */
  level: number;
  charging: boolean;
  /** iOS Low Power Mode. */
  lowPowerMode: boolean;
}

/** Detail of the iOS shell's `ryos-status-bar-extent` window event. */
export interface RyosSideStatusBarExtentDetail {
  extent: number;
  hasCamera: boolean;
  /** Column centre from the strip's screen edge; 0 or absent when unknown. */
  center?: number;
}

declare global {
  interface Window {
    ryosDesktop?: RyosDesktopApi;
  }
}

export {};
