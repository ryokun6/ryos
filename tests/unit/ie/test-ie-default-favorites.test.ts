#!/usr/bin/env bun
import { MemoryStorage } from "../../helpers/local-storage-stub";
import { afterEach, describe, expect, test } from "bun:test";
import { createJSONStorage } from "zustand/middleware";
import {
  CURRENT_IE_STORE_VERSION,
  DEFAULT_FAVORITES,
  DEFAULT_URL,
  DEFAULT_YEAR,
  ensureLakeDefaultFavorite,
  migrateInternetExplorerPersistedState,
  useInternetExplorerStore,
  type Favorite,
} from "../../../src/stores/useInternetExplorerStore.ts";
import {
  buildIeTrustContext,
  classifyIeTarget,
} from "../../../src/apps/internet-explorer/utils/ieFirstParty.ts";

const STORAGE_KEY = "ryos:internet-explorer";

const LEGACY_V6_FAVORITES: Favorite[] = DEFAULT_FAVORITES.filter(
  (fav) => fav.url !== "https://lake.ryo.lu"
);

describe("DEFAULT_FAVORITES — 日月潭 (https://lake.ryo.lu)", () => {
  test("places 日月潭 immediately after ryOS Docs with matching conventions", () => {
    const ryosDocsIndex = DEFAULT_FAVORITES.findIndex(
      (fav) => fav.title === "ryOS Docs"
    );
    expect(ryosDocsIndex).toBeGreaterThanOrEqual(0);

    const lakeFavorite = DEFAULT_FAVORITES[ryosDocsIndex + 1];
    expect(lakeFavorite).toEqual({
      title: "日月潭",
      url: "https://lake.ryo.lu",
      favicon: "https://www.google.com/s2/favicons?domain=lake.ryo.lu&sz=32",
      year: "current",
      isDirectory: false, // pragma: allowlist secret
    });

    const nextFavorite = DEFAULT_FAVORITES[ryosDocsIndex + 2];
    expect(nextFavorite?.title).toBe("Friends");
    expect(nextFavorite?.isDirectory).toBe(true);
  });

  test("top-level default order begins with Apple, Ryo, ryOS Docs, 日月潭, Friends", () => {
    expect(DEFAULT_FAVORITES.slice(0, 5).map((fav) => fav.title)).toEqual([
      "Apple",
      "Ryo",
      "ryOS Docs",
      "日月潭",
      "Friends",
    ]);
  });

  test("bookmark URL matches first-party ryo.lu classification", () => {
    const lakeFavorite = DEFAULT_FAVORITES.find(
      (fav) => fav.url === "https://lake.ryo.lu"
    );
    expect(lakeFavorite?.url).toBe("https://lake.ryo.lu");

    const ctx = buildIeTrustContext({
      windowOrigin: "https://os.ryo.lu",
      appPublicOrigin: "https://os.ryo.lu",
      proxyOrigin: "https://ieproxy.ryo.lu",
    });
    expect(classifyIeTarget(lakeFavorite!.url!, ctx)).toBe("ryo");
  });
});

describe("ensureLakeDefaultFavorite", () => {
  test("inserts 日月潭 immediately after ryOS Docs without mutating input", () => {
    const input = LEGACY_V6_FAVORITES.map((fav) => ({ ...fav }));
    const result = ensureLakeDefaultFavorite(input);

    expect(input.some((fav) => fav.url === "https://lake.ryo.lu")).toBe(false); // pragma: allowlist secret

    const ryosDocsIndex = result.findIndex((fav) => fav.title === "ryOS Docs");
    expect(result[ryosDocsIndex + 1]).toEqual({
      title: "日月潭",
      url: "https://lake.ryo.lu",
      favicon: "https://www.google.com/s2/favicons?domain=lake.ryo.lu&sz=32",
      year: "current",
      isDirectory: false, // pragma: allowlist secret
    });
    expect(result.length).toBe(input.length + 1);
  });

  test("does not duplicate when lake.ryo.lu is already present in any format or folder", () => {
    for (const existingUrl of [
      "https://lake.ryo.lu",
      "https://lake.ryo.lu/",
      "http://lake.ryo.lu",
      "lake.ryo.lu",
      "https://LAKE.RYO.LU/",
    ]) {
      const topLevel: Favorite[] = [
        ...LEGACY_V6_FAVORITES,
        {
          title: "Custom Lake",
          url: existingUrl,
          year: "current",
          isDirectory: false, // pragma: allowlist secret
        },
      ];
      expect(ensureLakeDefaultFavorite(topLevel)).toBe(topLevel);
    }

    const nested: Favorite[] = [
      {
        title: "ryOS Docs",
        url: "https://os.ryo.lu/docs",
        year: "current",
        isDirectory: false, // pragma: allowlist secret
      },
      {
        title: "My Folder",
        isDirectory: true,
        children: [
          {
            title: "日月潭",
            url: "https://lake.ryo.lu/",
            year: "current",
            isDirectory: false, // pragma: allowlist secret
          },
        ],
      },
    ];
    expect(ensureLakeDefaultFavorite(nested)).toBe(nested);
  });

  test("preserves explicitly cleared empty favorites list", () => {
    const empty: Favorite[] = [];
    expect(ensureLakeDefaultFavorite(empty)).toBe(empty);
  });

  test("falls back to after Ryo when ryOS Docs was removed", () => {
    const withoutDocs = LEGACY_V6_FAVORITES.filter(
      (fav) => fav.title !== "ryOS Docs"
    );
    const result = ensureLakeDefaultFavorite(withoutDocs);
    const ryoIndex = result.findIndex((fav) => fav.title === "Ryo");
    expect(result[ryoIndex + 1]?.url).toBe("https://lake.ryo.lu");
    expect(result[ryoIndex + 1]?.title).toBe("日月潭");
  });

  test("falls back to before first folder when both ryOS Docs and Ryo were removed", () => {
    const foldersOnly: Favorite[] = [
      { title: "Friends", isDirectory: true, children: [] },
      { title: "Work", isDirectory: true, children: [] },
    ];
    const result = ensureLakeDefaultFavorite(foldersOnly);
    expect(result[0]?.url).toBe("https://lake.ryo.lu");
    expect(result[1]?.title).toBe("Friends");
  });

  test("appends at end when only custom non-folder favorites exist", () => {
    const customOnly: Favorite[] = [
      {
        title: "Example",
        url: "https://example.com",
        year: "current",
        isDirectory: false, // pragma: allowlist secret
      },
    ];
    const result = ensureLakeDefaultFavorite(customOnly);
    expect(result.map((fav) => fav.title)).toEqual(["Example", "日月潭"]);
  });
});

describe("migrateInternetExplorerPersistedState & persist rehydration", () => {
  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    useInternetExplorerStore.setState({
      url: DEFAULT_URL,
      year: DEFAULT_YEAR,
      favorites: DEFAULT_FAVORITES,
      history: [],
      historyIndex: -1,
      timelineSettings: {},
      language: "auto",
      location: "auto",
      debugProxySessions: false, // pragma: allowlist secret
      debugForceHeadless: false, // pragma: allowlist secret
      debugVerboseLogging: false, // pragma: allowlist secret
    });
  });

  test("migrates v6 persisted state to v7 preserving user state and inserting 日月潭", () => {
    const customFavorite: Favorite = {
      title: "My Blog",
      url: "https://blog.example.com",
      favicon: "https://www.google.com/s2/favicons?domain=blog.example.com&sz=32",
      year: "current",
      isDirectory: false, // pragma: allowlist secret
    };
    const v6State = {
      url: "ryo.lu",
      year: "current",
      favorites: [...LEGACY_V6_FAVORITES, customFavorite],
      history: [
        {
          url: "ryo.lu",
          title: "Ryo",
          timestamp: 123456,
          year: "current",
        },
      ],
      timelineSettings: { "2035": "Custom timeline" },
      language: "chinese",
      location: "china",
      debugProxySessions: true,
      debugForceHeadless: false, // pragma: allowlist secret
      debugVerboseLogging: true,
    };

    const migrated = migrateInternetExplorerPersistedState(v6State, 6);
    expect(migrated.url).toBe("ryo.lu");
    expect(migrated.year).toBe("current");
    expect(migrated.history).toEqual(v6State.history);
    expect(migrated.timelineSettings).toEqual(v6State.timelineSettings);
    expect(migrated.language).toBe("chinese");
    expect(migrated.location).toBe("china");
    expect(migrated.debugProxySessions).toBe(true);
    expect(migrated.debugVerboseLogging).toBe(true);

    const favs = migrated.favorites!;
    const docsIdx = favs.findIndex((fav) => fav.title === "ryOS Docs");
    expect(favs[docsIdx + 1]?.title).toBe("日月潭");
    expect(favs[docsIdx + 1]?.url).toBe("https://lake.ryo.lu");
    expect(favs[favs.length - 1]).toEqual(customFavorite);
  });

  test("does not re-add 日月潭 for v7 state if user already removed it", () => {
    const v7WithoutLake = {
      favorites: LEGACY_V6_FAVORITES,
    };
    const migrated = migrateInternetExplorerPersistedState(
      v7WithoutLake,
      CURRENT_IE_STORE_VERSION
    );
    expect(
      migrated.favorites?.some((fav) => fav.url === "https://lake.ryo.lu")
    ).toBe(false); // pragma: allowlist secret
  });

  test("falls back to DEFAULT_FAVORITES when v6 persisted favorites are missing", () => {
    const migrated = migrateInternetExplorerPersistedState(
      { url: "apple.com" },
      6
    );
    expect(migrated.favorites).toEqual(DEFAULT_FAVORITES);
  });

  test("Zustand persist rehydrates a v6 localStorage payload and upgrades it to v7", async () => {
    const isolatedStorage = new MemoryStorage();
    isolatedStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          url: "os.ryo.lu/docs",
          year: "current",
          favorites: LEGACY_V6_FAVORITES,
          history: [],
          timelineSettings: {},
          language: "auto",
          location: "auto",
          debugProxySessions: false, // pragma: allowlist secret
          debugForceHeadless: false, // pragma: allowlist secret
          debugVerboseLogging: false, // pragma: allowlist secret
        },
        version: 6,
      })
    );

    const previousStorage = useInternetExplorerStore.persist.getOptions().storage;
    useInternetExplorerStore.persist.setOptions({
      storage: createJSONStorage(() => isolatedStorage),
    });

    try {
      await useInternetExplorerStore.persist.rehydrate();

      const state = useInternetExplorerStore.getState();
      const docsIdx = state.favorites.findIndex(
        (fav) => fav.title === "ryOS Docs"
      );
      expect(state.url).toBe("os.ryo.lu/docs");
      expect(state.favorites[docsIdx + 1]).toEqual({
        title: "日月潭",
        url: "https://lake.ryo.lu",
        favicon: "https://www.google.com/s2/favicons?domain=lake.ryo.lu&sz=32",
        year: "current",
        isDirectory: false, // pragma: allowlist secret
      });

      const persistedRaw = isolatedStorage.getItem(STORAGE_KEY);
      expect(persistedRaw).not.toBeNull();
      const persisted = JSON.parse(persistedRaw!);
      expect(persisted.version).toBe(CURRENT_IE_STORE_VERSION);
      expect(persisted.state.favorites[docsIdx + 1]?.url).toBe(
        "https://lake.ryo.lu"
      );
    } finally {
      if (previousStorage) {
        useInternetExplorerStore.persist.setOptions({
          storage: previousStorage,
        });
      }
    }
  });
});
