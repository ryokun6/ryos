import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./index.css";
import { useThemeStore } from "./stores/useThemeStore";
import { useLanguageStore } from "./stores/useLanguageStore";
import {
  ensureCurrentLanguageResources,
  initializeI18nForFirstPaint,
} from "./lib/i18n";
import { primeReactResources } from "./lib/reactResources";
import { initializeAnalytics, track, SYSTEM_ANALYTICS } from "./utils/analytics";
import {
  isInReloadLoop,
  trackReload,
  isStaleReloadOnCooldown,
  markStaleReload,
  clearStaleReload,
} from "./utils/reloadGuard";
import { installConsoleCapture } from "./utils/consoleCapture";
import { installNetworkCapture } from "./utils/networkCapture";
import { createClientLogger } from "./utils/logger";
import { removeStaleStorageKeys } from "./utils/storageKeys";
import { installPersistEpochListener } from "./utils/persistWriteQueue";
import { markIosShellDocument } from "./utils/platform";
import { connectTabletop } from "./hooks/useTabletop";

markIosShellDocument();
const disconnectTabletop = connectTabletop();

const bootstrapLog = createClientLogger("Bootstrap");

removeStaleStorageKeys();
installPersistEpochListener();

// Patch console output and fetch as early as possible; buffering is enabled
// only when Debug Mode is on so normal sessions do not retain in-memory
// log/network history.
installConsoleCapture();
installNetworkCapture();
bootstrapLog.debug("Installed debug capture hooks");

// Prime React 19 resource hints before anything else runs
primeReactResources();

// ============================================================================
// POST-RECOVERY CLEANUP — must run synchronously before any imports can fail
//
// After a stale-bundle recovery redirect (URL contains ?_cb=), clear the
// cooldown flag immediately so that if a *different* chunk still 404s on
// this fresh page load we get another recovery attempt instead of bailing
// out due to the previous page's cooldown.  The prefetch module also does
// this, but it runs later (after async i18n init), which is too late if a
// lazy chunk fails during early bootstrap.
// ============================================================================
try {
  if (new URL(window.location.href).searchParams.has("_cb")) {
    clearStaleReload();
    bootstrapLog.debug("Cleared stale reload cooldown after cache-bust navigation");
  }
} catch {
  // URL parsing or sessionStorage may throw in edge cases
}

// ============================================================================
// CHUNK LOAD ERROR HANDLING - Reload when old assets 404 after deployment
//
// Vite wraps dynamic imports with a preload helper that catches 404s and
// dispatches "vite:preloadError" instead of letting them become unhandled
// rejections. This means the index.html stale-bundle detection (which
// listens for unhandledrejection) never fires for lazy-loaded chunks.
//
// We must do the FULL recovery here: clear Cache Storage, unregister the
// service worker, then redirect with a cache-busting param — identical to
// what index.html does for script-tag errors.  A bare reload() would just
// serve the same stale SW-cached HTML/JS again, hit the 10 s cooldown,
// and leave a blank page.
// ============================================================================
let isPreloadReloading = false;

const RECOVERY_PROBE_TIMEOUT_MS = 5000;

/**
 * `navigator.onLine` can report true while the network is actually unusable
 * (Wi-Fi without internet, captive portal, server down). Confirm the server
 * is reachable before treating a chunk failure as a stale deploy — the
 * recovery below deletes the Workbox precache and unregisters the service
 * worker, which would permanently break offline use when run disconnected.
 */
const verifyServerReachable = async (): Promise<boolean> => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      RECOVERY_PROBE_TIMEOUT_MS
    );
    try {
      // Any response (even an error status) proves the server is reachable.
      // The unique query param prevents the service worker's cached
      // version.json from answering the probe while offline.
      await fetch(`/version.json?_probe=${Date.now()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      return true;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
};

const handlePreloadError = (event: Event) => {
  console.warn("[ryOS] Chunk load failed:", event);

  if (isPreloadReloading) return;

  if (!navigator.onLine) {
    // Offline + chunk missing means the chunk wasn't precached/cached. Don't
    // reload (it can't help offline); just record it so we can tune what we
    // precache. Most chunks are precached by the service worker now.
    console.warn("[ryOS] Skipping reload - device is offline");
    track(SYSTEM_ANALYTICS.OFFLINE_CHUNK_FAILURE, { category: "errors" });
    return;
  }

  // Shared reload-loop + cooldown guards (see utils/reloadGuard).
  if (isInReloadLoop()) {
    console.warn("[ryOS] Too many reloads, stopping to prevent loop");
    return;
  }
  trackReload();

  if (isStaleReloadOnCooldown()) {
    console.warn("[ryOS] Recently reloaded for stale bundle, skipping to prevent loop");
    return;
  }

  isPreloadReloading = true;

  const doNavigate = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("_cb", String(Date.now()));
    window.location.replace(url.toString());
  };

  const unregisterAndNavigate = () => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .getRegistration()
        .then((reg) => (reg ? reg.unregister() : undefined))
        .then(() => doNavigate())
        .catch(() => doNavigate());
    } else {
      doNavigate();
    }
  };

  const clearCachesAndRecover = () => {
    markStaleReload();
    console.warn(
      "[ryOS] Stale chunk detected — clearing caches and reloading..."
    );
    if (typeof caches !== "undefined") {
      caches
        .keys()
        .then((names) => Promise.all(names.map((n) => caches.delete(n))))
        .then(() => unregisterAndNavigate())
        .catch(() => unregisterAndNavigate());
    } else {
      unregisterAndNavigate();
    }
  };

  void verifyServerReachable().then((reachable) => {
    if (!reachable) {
      // Effectively offline despite navigator.onLine — reloading can't help,
      // and nuking caches/SW would break the app entirely until reconnect.
      isPreloadReloading = false;
      console.warn("[ryOS] Skipping reload - server unreachable (offline?)");
      track(SYSTEM_ANALYTICS.OFFLINE_CHUNK_FAILURE, { category: "errors" });
      return;
    }
    clearCachesAndRecover();
  });
};

window.addEventListener("vite:preloadError", handlePreloadError);

// HMR cleanup - prevent listener stacking during development
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disconnectTabletop?.();
    window.removeEventListener("vite:preloadError", handlePreloadError);
  });
}

const scheduleIdleWork = (fn: () => void, timeoutMs = 2500) => {
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    bootstrapLog.debug("Scheduling idle bootstrap work with requestIdleCallback", {
      timeoutMs,
    });
    window.requestIdleCallback(() => fn(), { timeout: timeoutMs });
  } else {
    bootstrapLog.debug("Scheduling idle bootstrap work with setTimeout fallback", {
      timeoutMs,
    });
    setTimeout(fn, 0);
  }
};

const renderApp = () => {
  bootstrapLog.debug("Rendering React app");
  initializeAnalytics();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
};

const bootstrap = async () => {
  bootstrapLog.debug("Starting client bootstrap", {
    development: import.meta.env.DEV === true,
    mode: import.meta.env.MODE,
  });
  // Theme attributes for first paint (before React)
  useThemeStore.getState().hydrate();
  bootstrapLog.debug("Hydrated theme store for first paint");

  try {
    await initializeI18nForFirstPaint();
    bootstrapLog.debug("Initialized i18n for first paint");
  } catch (error) {
    console.error("[ryOS] Failed to initialize i18n during bootstrap:", error);
  }

  useLanguageStore.getState().hydrate();
  bootstrapLog.debug("Hydrated language store");

  // Leftover production SWs on localhost will keep serving a cached shell
  // even though VitePWA is disabled in dev. Drop them before first paint
  // so hard-refresh is enough to get live modules.
  if (import.meta.env.DEV && "serviceWorker" in navigator) {
    void navigator.serviceWorker.getRegistrations().then((registrations) => {
      if (registrations.length === 0) return;
      bootstrapLog.debug("Unregistering leftover service workers in dev", {
        count: registrations.length,
      });
      return Promise.all(
        registrations.map((registration) => registration.unregister())
      );
    });
    if (typeof caches !== "undefined") {
      void caches.keys().then((names) =>
        Promise.all(names.map((name) => caches.delete(name)))
      );
    }
  }

  renderApp();

  // Non-critical network work after first paint so it does not compete with
  // the initial JS/CSS/i18n critical path.
  scheduleIdleWork(() => {
    bootstrapLog.debug("Running idle bootstrap work");
    void import("./stores/ipodPreload").then((module) =>
      module.preloadIpodData()
    );
    void ensureCurrentLanguageResources();
    if (import.meta.env.PROD) {
      void import("./utils/pwaRegistration").then((module) =>
        module.initPwaRegistration()
      );
    }
    void import("./utils/prefetch").then((module) => module.initPrefetch());
  });
};

void bootstrap();
