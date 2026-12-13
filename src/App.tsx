import { AppManager } from "./apps/base/AppManager";
import { appRegistry } from "./config/appRegistry";
import { Suspense, lazy, useEffect, useMemo, useReducer, useCallback } from "react";
import { applyDisplayMode } from "./utils/displayMode";
import { Toaster } from "./components/ui/sonner";
import { toast } from "@/hooks/useToast";
import { useAppStore, useAppStoreShallow } from "@/stores/useAppStore";
import { useDisplaySettingsStoreShallow } from "@/stores/useDisplaySettingsStore";
import { BootScreen } from "./components/dialogs/BootScreen";
import { getNextBootMessage, clearNextBootMessage, isBootDebugMode } from "./utils/bootMessage";
import { AnyApp } from "./apps/base/types";
import { useThemeFlags } from "./hooks/useThemeFlags";
import { useIsMobile } from "./hooks/useIsMobile";
import { useDockLayout } from "./hooks/useDockLayout";
import { useOffline } from "./hooks/useOffline";
import { useWindowViewportConstraints } from "./hooks/useWindowViewportConstraints";
import { useTranslation } from "react-i18next";
import { getDesktopCapabilities } from "./utils/platform";
import {
  onDesktopUpdate,
  type DesktopUpdateResult,
} from "./utils/desktopUpdateBridge";
import {
  getDesktopDownloadUrl,
  getSupportedDesktopDownloadTarget,
  RYOS_IOS_APP_STORE_URL,
  shouldOfferIosAppDownload,
} from "./utils/desktopDownload";
import { DownloadSimple } from "@phosphor-icons/react";
import { ScreenSaverOverlay } from "./components/screensavers/ScreenSaverOverlay";
import { DeferredBackgroundChatNotifications } from "./hooks/DeferredBackgroundChatNotifications";
import { DesktopErrorBoundary } from "@/components/errors/ErrorBoundaries";
import { DeferredAutoCloudSync } from "@/hooks/useDeferredAutoCloudSync";
import { DeferredGoogleSync } from "@/hooks/useDeferredGoogleSync";
import { DeferredAirDropListener } from "@/components/DeferredAirDropListener";
import { WallpaperAccentRunner } from "@/hooks/WallpaperAccentRunner";
import { MediaCoreRunner } from "@/hooks/MediaCoreRunner";
import { DesktopCornerMask } from "@/components/layout/desktop/DesktopCornerMask";
import { installNativeToastNotifications } from "@/utils/nativeToastNotifications";
import { createClientLogger } from "@/utils/logger";
import { SignInRequestHost } from "@/components/auth/SignInRequestHost";

// Code-split: the debug overlay (console/network panels + live dashboard) is
// a large component tree that only renders while Debug Mode is enabled, so
// normal sessions never download or parse it.
const DebugLogOverlay = lazy(() =>
  import("@/components/debug/DebugLogOverlay").then((m) => ({
    default: m.DebugLogOverlay,
  }))
);

// Convert registry to array
const apps: AnyApp[] = Object.values(appRegistry);
const appShellLog = createClientLogger("AppShell");
const APP_DOWNLOAD_PROMPT_DELAY_MS = 2000;

function showAppDownloadToast(options: {
  id: string;
  message: string;
  actionLabel: string;
  url: string;
}): void {
  toast(options.message, {
    id: options.id,
    icon: <DownloadSimple className="size-4" weight="bold" />,
    duration: Infinity,
    action: {
      label: options.actionLabel,
      onClick: () => {
        window.open(options.url, "_blank", "noopener,noreferrer");
      },
    },
  });
}

installNativeToastNotifications();

interface BootUiState {
  bootScreenMessage: string | null;
  showBootScreen: boolean;
  bootDebugMode: boolean;
}

const bootUiInitialState: BootUiState = {
  bootScreenMessage: null,
  showBootScreen: false,
  bootDebugMode: false,
};

type BootUiAction =
  | { type: "setMessage"; value: string | null }
  | { type: "setVisible"; value: boolean }
  | { type: "setDebugMode"; value: boolean };

function bootUiReducer(state: BootUiState, action: BootUiAction): BootUiState {
  switch (action.type) {
    case "setMessage":
      return { ...state, bootScreenMessage: action.value };
    case "setVisible":
      return { ...state, showBootScreen: action.value };
    case "setDebugMode":
      return { ...state, bootDebugMode: action.value };
    default:
      return state;
  }
}

export function App() {
  const { t } = useTranslation();
  const {
    isFirstBoot,
    setHasBooted,
    iosAppToastShown,
    setIosAppToastShown,
    setLastSeenDesktopVersion,
  } = useAppStoreShallow(
    (state) => ({
      isFirstBoot: state.isFirstBoot,
      setHasBooted: state.setHasBooted,
      iosAppToastShown: state.iosAppToastShown,
      setIosAppToastShown: state.setIosAppToastShown,
      setLastSeenDesktopVersion: state.setLastSeenDesktopVersion,
    })
  );
  const { displayMode, debugMode } = useDisplaySettingsStoreShallow((state) => ({
    displayMode: state.displayMode,
    debugMode: state.debugMode,
  }));
  const { isWindowsTheme, isMacOSTheme, isSystem7Theme, isAquaGlass } =
    useThemeFlags();
  const isMobile = useIsMobile();
  const dockPlacement = useDockLayout().placement;
  // Initialize offline detection
  useOffline();
  useWindowViewportConstraints();

  // Determine toast position and offset based on theme and device
  const toastConfig = useMemo(() => {
    // The Aqua glass dock sits a bit higher than the classic dock (6px lift +
    // 8px taller bar = 70px tall), so add a little extra clearance to clear it.
    const dockHeight =
      isMacOSTheme && dockPlacement === "bottom" ? (isAquaGlass ? 70 : 56) : 0;
    const taskbarHeight = isWindowsTheme ? 30 : 0;

    // Mobile: always show at bottom-center with dock/taskbar and safe area clearance
    if (isMobile) {
      // Tighten the gap above the (taller) glass dock so toasts don't float too high.
      const gap = isAquaGlass ? 12 : 16;
      const bottomOffset = dockHeight + taskbarHeight + gap;
      return {
        position: "bottom-center" as const,
        offset: `calc(env(safe-area-inset-bottom, 0px) + ${bottomOffset}px)`,
      };
    }

    if (isWindowsTheme) {
      // Windows themes: bottom-right with taskbar clearance (30px + padding)
      return {
        position: "bottom-right" as const,
        offset: `calc(env(safe-area-inset-bottom, 0px) + 42px)`,
      };
    } else {
      // macOS themes: top-right with menubar clearance
      const menuBarHeight = isSystem7Theme ? 30 : 25;
      return {
        position: "top-right" as const,
        offset: `calc(var(--menubar-safe-top, 0px) + ${menuBarHeight + 12}px)`,
      };
    }
  }, [
    isWindowsTheme,
    isMacOSTheme,
    isSystem7Theme,
    isAquaGlass,
    isMobile,
    dockPlacement,
  ]);

  const [bootUiState, dispatchBootUi] = useReducer(
    bootUiReducer,
    bootUiInitialState
  );
  const { bootScreenMessage, showBootScreen, bootDebugMode } = bootUiState;
  const setBootScreenMessage = useCallback((value: string | null) => {
    dispatchBootUi({ type: "setMessage", value });
  }, []);
  const setShowBootScreen = useCallback((value: boolean) => {
    dispatchBootUi({ type: "setVisible", value });
  }, []);
  const setBootDebugMode = useCallback((value: boolean) => {
    dispatchBootUi({ type: "setDebugMode", value });
  }, []);

  useEffect(() => {
    applyDisplayMode(displayMode);
    appShellLog.debug("Applied display mode", { displayMode });
  }, [displayMode]);

  useEffect(() => {
    // Only show boot screen for system operations (reset/restore/format/debug)
    const persistedMessage = getNextBootMessage();
    if (persistedMessage) {
      appShellLog.debug("Showing boot screen from persisted operation", {
        hasMessage: true,
        bootDebugMode: isBootDebugMode(),
      });
      setBootScreenMessage(persistedMessage);
      setBootDebugMode(isBootDebugMode());
      setShowBootScreen(true);
    }

    // Set first boot flag without showing boot screen
    if (isFirstBoot) {
      appShellLog.debug("Marking first boot complete");
      setHasBooted();
    }
  }, [
    isFirstBoot,
    setBootDebugMode,
    setBootScreenMessage,
    setHasBooted,
    setShowBootScreen,
  ]);

  // Show download toast for supported desktop platforms when a new shell is available
  // For web: show on first visit and updates
  // For desktop shell: only show on updates (not first time)
  useEffect(() => {
    const desktopDownloadTarget = getSupportedDesktopDownloadTarget();
    const isInDesktop = getDesktopCapabilities().selfUpdate;
    appShellLog.debug("Evaluating desktop update prompt", {
      hasDesktopDownloadTarget: !!desktopDownloadTarget,
      isInDesktop,
    });

    if (!desktopDownloadTarget) {
      return;
    }

    // Handler for showing the desktop update toast
    const showDesktopUpdateToast = (result: DesktopUpdateResult) => {
      appShellLog.debug("Desktop update check result", {
        type: result.type,
        hasVersion: !!result.version,
        isInDesktop,
      });
      if (result.type === 'update' && result.version) {
        const downloadUrl = getDesktopDownloadUrl(result.version, desktopDownloadTarget);
        if (!downloadUrl) {
          return;
        }
        // Mark as seen immediately so dismissing the toast won't show it again
        setLastSeenDesktopVersion(result.version);
        // New version available - show update toast (both web and desktop shell)
        showAppDownloadToast({
          id: "desktop-update",
          message: t("updates.desktopAvailable", {
            version: result.version,
            platform: desktopDownloadTarget.platformLabel,
          }),
          actionLabel: t("updates.download"),
          url: downloadUrl,
        });
      } else if (result.type === 'first-time' && result.version && !isInDesktop) {
        const downloadUrl = getDesktopDownloadUrl(result.version, desktopDownloadTarget);
        if (!downloadUrl) {
          return;
        }
        // Mark as seen immediately so dismissing the toast won't show it again
        setLastSeenDesktopVersion(result.version);
        // First time user on web - show initial download toast (not in desktop shell)
        showAppDownloadToast({
          id: "desktop-update",
          message: t("updates.desktopAppOffer", {
            platform: desktopDownloadTarget.platformLabel,
          }),
          actionLabel: t("updates.download"),
          url: downloadUrl,
        });
      } else if (result.type === 'first-time' && result.version && isInDesktop) {
        // First time in desktop shell - just store the version without showing toast
        setLastSeenDesktopVersion(result.version);
      }
    };

    // Register callback for periodic/manual update checks
    onDesktopUpdate(showDesktopUpdateToast);

    // Initial check on load (delayed to let app render first)
    let cancelled = false;
    const timer = setTimeout(() => {
      appShellLog.debug("Running initial desktop update check");
      void import("./utils/prefetch").then(async ({ checkDesktopUpdate }) => {
        const result = await checkDesktopUpdate();
        if (!cancelled) {
          showDesktopUpdateToast(result);
        }
      });
    }, APP_DOWNLOAD_PROMPT_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [setLastSeenDesktopVersion, t]);

  // Show App Store download toast once for visitors browsing on iOS
  useEffect(() => {
    if (showBootScreen || iosAppToastShown) {
      return;
    }

    const shouldShowIosOffer =
      !getSupportedDesktopDownloadTarget() && shouldOfferIosAppDownload();
    appShellLog.debug("Evaluating iOS app offer prompt", {
      shouldShowIosOffer,
    });

    if (!shouldShowIosOffer) {
      return;
    }

    const timer = setTimeout(() => {
      if (useAppStore.getState().iosAppToastShown) {
        return;
      }
      // Mark as seen immediately so dismissing the toast won't show it again
      setIosAppToastShown();
      showAppDownloadToast({
        id: "ios-app-offer",
        message: t("updates.iosAppOffer"),
        actionLabel: t("updates.iosAppAction"),
        url: RYOS_IOS_APP_STORE_URL,
      });
    }, APP_DOWNLOAD_PROMPT_DELAY_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [iosAppToastShown, setIosAppToastShown, showBootScreen, t]);

  if (showBootScreen) {
    return (
      <>
        <BootScreen
          isOpen={true}
          onOpenChange={() => {}}
          title={bootScreenMessage || t("common.system.systemRestoring")}
          debugMode={bootDebugMode}
          onBootComplete={() => {
            appShellLog.debug("Boot screen completed");
            clearNextBootMessage();
            setShowBootScreen(false);
          }}
        />
        <DesktopCornerMask />
      </>
    );
  }

  return (
    <>
      <DesktopErrorBoundary>
        <AppManager apps={apps} />
      </DesktopErrorBoundary>
      <Toaster position={toastConfig.position} offset={toastConfig.offset} />
      <SignInRequestHost />
      <DeferredAirDropListener />
      <DeferredAutoCloudSync />
      <DeferredGoogleSync />
      <DeferredBackgroundChatNotifications />
      <WallpaperAccentRunner />
      <MediaCoreRunner />
      <ScreenSaverOverlay />
      {debugMode && (
        <Suspense fallback={null}>
          <DebugLogOverlay />
        </Suspense>
      )}
    </>
  );
}
