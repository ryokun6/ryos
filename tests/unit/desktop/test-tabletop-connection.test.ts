import { expect, test } from "bun:test";
import { connectTabletop, type TabletopClient } from "../../../src/hooks/useTabletop";
import type { RyosDesktopApi } from "../../../src/types/ryos-desktop";

test("build 28 and browsers do not install the tabletop controller", () => {
  const fail = () => { throw new Error("unexpected controller"); };
  expect(connectTabletop({platform:"ios"} as RyosDesktopApi, fail)).toBeUndefined();
  expect(connectTabletop({platform:"darwin", connectTabletop:fail} as RyosDesktopApi, fail)).toBeUndefined();
});

test("replay, resize, fold and disconnect respect the native input lifetime", () => {
  const log: string[] = [];
  let client!: TabletopClient;
  const pose = { scale:0.72, clearance:114 };
  const shell = {
    platform:"ios",
    connectTabletop(next: TabletopClient) {
      client = next;
      next.layout(pose);
      return () => log.push("unsubscribed");
    },
  } as RyosDesktopApi;
  const disconnect = connectTabletop(shell, (scale) => {
    log.push(`init:${scale}`);
    return {
      pointer: () => { log.push("pointer"); },
      system: () => { log.push("system"); },
      type: () => { log.push("key"); },
      dispose: () => { log.push("dispose"); },
    };
  });
  try {
    client.layout({...pose, clearance:204});
    client.type("a", false, false, false, false);
    client.layout(null);
    client.type("b", false, false, false, false);
    client.layout({...pose,scale:0});
    client.layout(pose);
    client.system(true);
  } finally {
    disconnect?.();
  }
  expect(log).toEqual(["init:0.72", "key", "dispose", "init:0.72", "system", "unsubscribed", "dispose"]);
});
