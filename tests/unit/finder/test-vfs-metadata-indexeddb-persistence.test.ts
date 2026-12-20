import "fake-indexeddb/auto";
import { resetFakeIndexedDB } from "../../helpers/reset-fake-indexeddb";
import {
  installHappyDom,
  uninstallHappyDom,
} from "../../helpers/register-happy-dom";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installTestLocalStorage } from "../../setup";
import {
  resetPersistWritesForTests,
  settleAllPersistWrites,
} from "../../../src/utils/persistWriteQueue";

const resetDb = () =>
  new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("ryOS");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });

/**
 * `onRehydrateStorage` fetches the default library without awaiting it.
 * Fail `/data/*` fetches with HTTP 404 here so rehydration finishes
 * immediately without hitting the network or retrying into another suite.
 */
let savedFetch: typeof fetch = globalThis.fetch;

afterEach(async () => {
  try {
    const { resetDefaultLibraryCacheForTests, settleFilesRehydrationTasks } =
      await import("../../../src/stores/useFilesStore");
    resetDefaultLibraryCacheForTests();
    await settleFilesRehydrationTasks();
  } finally {
    globalThis.fetch = savedFetch;
  }
});

beforeEach(async () => {
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("/data/")) return new Response(null, { status: 404 });
    return savedFetch(input, init);
  }) as typeof fetch;
  // A disposed DOM fixture can strand another suite's IDB promises forever.
  // Reset the adapters before installing an independent factory for this test.
  resetPersistWritesForTests();
  resetFakeIndexedDB();
  // Earlier suites in the same process may have seeded the default library
  // into this store instance and may still have a debounced write in flight.
  // Abort any stale default-library fetches and settle writes first: an
  // in-flight transaction blocks deleteDatabase (resetDb resolves on `blocked`,
  // silently keeping the stale rows).
  const {
    useFilesStore,
    resetDefaultLibraryCacheForTests,
    settleFilesRehydrationTasks,
  } = await import("../../../src/stores/useFilesStore");
  // The store's first import auto-hydrates and may still be initializing the
  // default library, which would replace the items this test rehydrates.
  resetDefaultLibraryCacheForTests();
  await settleFilesRehydrationTasks();
  useFilesStore.setState({ items: {}, libraryState: "uninitialized" });
  await settleAllPersistWrites();
  resetPersistWritesForTests();
  // Drop whatever that initialization persisted so hydration reads the
  // legacy localStorage snapshot the test seeds.
  resetFakeIndexedDB();
  installTestLocalStorage();
  localStorage.clear();
  await resetDb();
});

describe("Files metadata normalized persistence", () => {
  test("migrates the items map into path-keyed VFS rows", async () => {
    const item = {
      path: "/Documents",
      name: "Documents",
      isDirectory: true,
      type: "directory",
      status: "active",
      createdAt: 1,
      modifiedAt: 1,
    };
    const { useFilesStore } = await import("../../../src/stores/useFilesStore");
    // Seed after the import await. Hydration snapshots legacy localStorage
    // synchronously, before its IndexedDB read, so a concurrent suite cannot
    // clear this value during that wait.
    localStorage.setItem(
      "ryos:files",
      JSON.stringify({
        state: {
          items: { "/Documents": item },
          libraryState: "loaded",
        },
        version: 14,
      })
    );
    await useFilesStore.persist.rehydrate();
    // onRehydrateStorage kicks off a background root-directory sync that may
    // decorate default folders (icon, modifiedAt) when an earlier suite cached
    // /data/filesystem.json, so assert only the fields migration must keep.
    expect(useFilesStore.getState().items["/Documents"]).toMatchObject({
      path: item.path,
      name: item.name,
      isDirectory: true,
      type: "directory",
      status: "active",
      createdAt: item.createdAt,
    });
    expect(localStorage.getItem("ryos:files")).toBeNull();

    const { ensureIndexedDBInitialized, STORES } = await import(
      "../../../src/utils/indexedDB"
    );
    const db = await ensureIndexedDBInitialized();
    try {
      const metadata = await new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          const request = db
            .transaction(STORES.PERSISTED_STATE, "readonly")
            .objectStore(STORES.PERSISTED_STATE)
            .get("ryos:files");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }
      );
      const row = await new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          const request = db
            .transaction(STORES.VFS_ITEMS, "readonly")
            .objectStore(STORES.VFS_ITEMS)
            .get("/Documents");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }
      );
      expect(metadata.state).toEqual({
        items: {},
        libraryState: "loaded",
      });
      expect(row.item).toEqual(item);
    } finally {
      db.close();
    }

    useFilesStore.getState().updateItemMetadata("/Documents", {
      name: "My Documents",
    });
    await settleAllPersistWrites();

    const verifyDb = await ensureIndexedDBInitialized();
    try {
      const updated = await new Promise<Record<string, unknown>>(
        (resolve, reject) => {
          const request = verifyDb
            .transaction(STORES.VFS_ITEMS, "readonly")
            .objectStore(STORES.VFS_ITEMS)
            .get("/Documents");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }
      );
      expect((updated.item as { name: string }).name).toBe("My Documents");
    } finally {
      verifyDb.close();
    }
  });

  test("settleFilesRehydrationTasks does not hang after happy-dom unregisters mid-rehydration", async () => {
    const {
      useFilesStore,
      resetDefaultLibraryCacheForTests,
      settleFilesRehydrationTasks,
    } = await import("../../../src/stores/useFilesStore");

    const installedHappyDom = installHappyDom();
    try {
      // Simulate a happy-dom suite whose GlobalRegistrator owns fetch/setTimeout
      // on about:blank while useFilesStore rehydrates and kicks off default
      // library loading.
      useFilesStore.setState({ items: {}, libraryState: "uninitialized" });
      await useFilesStore.persist.rehydrate();
    } finally {
      await uninstallHappyDom(installedHappyDom);
      installTestLocalStorage();
    }

    const outcome = await Promise.race([
      settleFilesRehydrationTasks().then(() => "settled"),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("timed-out"), 2000)
      ),
    ]);
    expect(outcome).toBe("settled");

    // Even if a transient fetch error enters a retry backoff on happy-dom's
    // timer and happy-dom unregisters before the timer fires, resetting the
    // default library cache aborts the backoff and unblocks settlement.
    const installedForRetry = installHappyDom();
    try {
      globalThis.fetch = (async () => {
        throw new Error("transient network failure");
      }) as typeof fetch;
      useFilesStore.setState({ items: {}, libraryState: "uninitialized" });
      await useFilesStore.persist.rehydrate();
      // Let attempt 1 reject and enter waitForRetryDelay on happy-dom's timer.
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      await uninstallHappyDom(installedForRetry);
      installTestLocalStorage();
    }

    resetDefaultLibraryCacheForTests();
    const retryOutcome = await Promise.race([
      settleFilesRehydrationTasks().then(() => "settled"),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("timed-out"), 2000)
      ),
    ]);
    expect(retryOutcome).toBe("settled");
  });
});
