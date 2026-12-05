import type { TrevizeApi } from "@t3tools/client-runtime/trevize";
import { describe, expect, it } from "vite-plus/test";

import { hostedSidebarThreads } from "./hostedThreads.logic";
import { syncSettings } from "./settingsStore";

function environment(
  id: string,
  status: TrevizeApi.TrevizeEnvironment["status"],
  spaceId: string | null = null,
): TrevizeApi.TrevizeEnvironment {
  return {
    id,
    workspaceId: "ws_1",
    title: id,
    status,
    spaceId,
    repositoryIds: [],
    httpBaseUrl: `https://env-${id}.gw.example.test`,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    lastActivityAt: null,
    error: null,
  };
}

function thread(
  id: string,
  environmentId: string,
  overrides: Partial<TrevizeApi.TrevizeThread> = {},
): TrevizeApi.TrevizeThread {
  return {
    id,
    environmentId,
    runtimeThreadId: `t3-${id}`,
    sourceKind: "manual",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("hostedSidebarThreads", () => {
  const environments = [
    environment("env_run", "running"),
    environment("env_stop", "stopped"),
    environment("env_space", "running", "spc_1"),
    environment("env_gone", "archived"),
  ];

  it("lists active threads outside spaces, waiting ones first, then newest", () => {
    const listed = hostedSidebarThreads(
      [
        thread("old", "env_run", {
          status: "running",
          updatedAt: "2026-12-01T11:00:00.000Z",
        }),
        thread("new", "env_stop", { updatedAt: "2026-12-01T12:00:00.000Z" }),
        thread("asks", "env_run", {
          waiting: true,
          updatedAt: "2026-12-01T09:00:00.000Z",
        }),
      ],
      environments,
    );
    expect(listed.map((entry) => entry.id)).toEqual(["asks", "new", "old"]);
  });

  it("leaves out finished, archived, space and unlisted threads", () => {
    const listed = hostedSidebarThreads(
      [
        thread("done", "env_run", { status: "completed" }),
        thread("archived", "env_run", { archived: true }),
        thread("space", "env_space"),
        thread("env-archived", "env_gone"),
        thread("unknown-env", "env_missing"),
        thread("keep", "env_run"),
      ],
      environments,
    );
    expect(listed.map((entry) => entry.id)).toEqual(["keep"]);
  });
});

describe("syncSettings", () => {
  const settings = {
    baseUrl: "https://app.trevize.example.test",
    workspaceId: null,
    autoConnect: true,
    cloudAdapter: false,
    managedOrigins: [],
  };

  it("never pairs in the background on the hosted web app", () => {
    expect(syncSettings(settings, true).autoConnect).toBe(false);
  });

  it("keeps the user's choice elsewhere", () => {
    expect(syncSettings(settings, false).autoConnect).toBe(true);
  });
});
