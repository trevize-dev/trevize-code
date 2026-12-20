import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type RepositoryIdentity } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "../connection/catalog.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import type {
  TrevizeSpace,
  TrevizeSpaceMember,
  TrevizeThread,
  TrevizeWorkspaceMember,
} from "./api.ts";
import {
  bootingSpaces,
  canLeaveSpace,
  canManageSpace,
  canOperateSpace,
  closeSpaceTab,
  isLastSpaceOwner,
  isSelfSpaceMember,
  selfSpaceMember,
  defaultSpaceWorkspaceId,
  placeRepositories,
  primarySpaceEnvironment,
  resolveSpaceBootProgress,
  githubRepositorySlug,
  normalizeSpaceColor,
  openSpaceTab,
  parseSpaceIcon,
  spaceActivityAt,
  spaceAgents,
  spaceColorIndex,
  spaceEnvironmentIds,
  spaceEnvironmentFailed,
  spaceEnvironmentWarnings,
  spaceHasMembers,
  spaceInitials,
  spaceMemberCandidates,
  spaceMemberInitials,
  spaceMemberLabel,
  spaceNeedsYou,
  spaceSettingsDraft,
  spaceSettingsPatch,
  spaceVisibility,
  sortSpaceMembers,
} from "./spaces.ts";

function thread(id: string, overrides: Partial<TrevizeThread> = {}): TrevizeThread {
  return {
    id,
    environmentId: "env_space",
    runtimeThreadId: `t3-${id}`,
    sourceKind: "orchestrator",
    createdAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

const space: TrevizeSpace = {
  id: "spc_1",
  workspaceId: "ws_1",
  name: "Billing revamp",
  repositoryIds: ["acme/billing"],
  orchestratorThreadId: "thr_orch",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const environments = [
  { id: "env_space", spaceId: "spc_1" },
  { id: "env_space_2", spaceId: "spc_1" },
  { id: "env_other", spaceId: null },
];

describe("spaceAgents", () => {
  it("lists the space's live threads except the orchestrator, latest activity first", () => {
    const threads = [
      thread("thr_orch", { updatedAt: "2026-10-05T00:00:00.000Z" }),
      thread("thr_old", { updatedAt: "2026-10-02T00:00:00.000Z" }),
      thread("thr_new", { environmentId: "env_space_2", updatedAt: "2026-10-04T00:00:00.000Z" }),
      thread("thr_archived", { archived: true }),
      thread("thr_elsewhere", { environmentId: "env_other" }),
    ];
    expect(spaceAgents(space, threads, environments).map(({ id }) => id)).toEqual([
      "thr_new",
      "thr_old",
    ]);
  });
});

describe("spaceNeedsYou", () => {
  it("flags a space when one of its live threads waits on the user", () => {
    expect(spaceNeedsYou("spc_1", [thread("a", { status: "running" })], environments)).toBe(false);
    expect(spaceNeedsYou("spc_1", [thread("a", { waiting: true })], environments)).toBe(true);
    expect(
      spaceNeedsYou("spc_1", [thread("a", { waiting: true, archived: true })], environments),
    ).toBe(false);
    expect(
      spaceNeedsYou(
        "spc_1",
        [thread("a", { waiting: true, environmentId: "env_other" })],
        environments,
      ),
    ).toBe(false);
  });
});

describe("spaceActivityAt", () => {
  it("is the latest of the space's own update and its threads' activity", () => {
    expect(spaceActivityAt(space, [], environments)).toBe(space.updatedAt);
    expect(
      spaceActivityAt(
        space,
        [thread("a", { updatedAt: "2026-10-03T00:00:00.000Z" })],
        environments,
      ),
    ).toBe("2026-10-03T00:00:00.000Z");
  });
});

describe("spaceInitials and spaceColorIndex", () => {
  it("derives badge letters and a stable color", () => {
    expect(spaceInitials("Billing revamp")).toBe("BR");
    expect(spaceInitials("  operations ")).toBe("OP");
    expect(spaceInitials("")).toBe("?");
    expect(spaceColorIndex("spc_1", 6)).toBe(spaceColorIndex("spc_1", 6));
    expect(spaceColorIndex("spc_1", 6)).toBeGreaterThanOrEqual(0);
    expect(spaceColorIndex("spc_1", 6)).toBeLessThan(6);
  });
});

describe("githubRepositorySlug", () => {
  const identity = (canonicalKey: string, origin?: string): RepositoryIdentity => ({
    canonicalKey,
    locator: { source: "git-remote", remoteName: "origin", remoteUrl: canonicalKey },
    ...(origin ? { origin: { canonicalKey: origin } } : {}),
  });

  it("returns owner/repo for GitHub remotes, preferring a fork's own remote", () => {
    expect(githubRepositorySlug(identity("github.com/acme/web"))).toBe("acme/web");
    expect(githubRepositorySlug(identity("github.com/upstream/web", "github.com/acme/web"))).toBe(
      "acme/web",
    );
  });

  it("ignores projects without a GitHub remote", () => {
    expect(githubRepositorySlug(null)).toBeNull();
    expect(githubRepositorySlug(identity("gitlab.com/acme/web"))).toBeNull();
    expect(githubRepositorySlug(identity("github.com/acme"))).toBeNull();
  });
});

describe("defaultSpaceWorkspaceId", () => {
  it("prefers the settings workspace when it has spaces", () => {
    expect(defaultSpaceWorkspaceId("ws_2", ["ws_1", "ws_2"])).toBe("ws_2");
    expect(defaultSpaceWorkspaceId("ws_3", ["ws_1", "ws_2"])).toBe("ws_1");
    expect(defaultSpaceWorkspaceId(null, [])).toBeNull();
  });
});

describe("placeRepositories", () => {
  const place = (
    repositoryIds: ReadonlyArray<string>,
    connected: Record<string, ReadonlyArray<string>>,
    preferredWorkspaceId: string | null = null,
  ) =>
    placeRepositories({
      preferredWorkspaceId,
      spaceWorkspaceIds: ["ws_1", "ws_2"],
      connectedRepositories: new Map(
        Object.entries(connected).map(([id, repositories]) => [id, new Set(repositories)]),
      ),
      repositoryIds,
    });

  it("picks the first workspace with every repository, the default one first", () => {
    const connected = { ws_1: ["acme/web"], ws_2: ["acme/web", "acme/api"] };
    expect(place(["Acme/Web"], connected)).toEqual({ _tag: "Connected", workspaceId: "ws_1" });
    expect(place(["acme/web"], connected, "ws_2")).toEqual({
      _tag: "Connected",
      workspaceId: "ws_2",
    });
    expect(place(["acme/web", "acme/api"], connected)).toEqual({
      _tag: "Connected",
      workspaceId: "ws_2",
    });
  });

  it("tells not connected from unknown, pointing at the default workspace", () => {
    expect(place(["acme/docs"], { ws_1: [], ws_2: [] }, "ws_2")).toEqual({
      _tag: "NotConnected",
      workspaceId: "ws_2",
    });
    expect(place(["acme/docs"], { ws_1: [] })).toEqual({ _tag: "Unknown", workspaceId: "ws_1" });
  });

  it("is null without a workspace that has environments", () => {
    expect(
      placeRepositories({
        preferredWorkspaceId: null,
        spaceWorkspaceIds: [],
        connectedRepositories: new Map(),
        repositoryIds: ["acme/web"],
      }),
    ).toBeNull();
  });
});

describe("space tabs", () => {
  it("opens a tab once, at the end", () => {
    expect(openSpaceTab(["a"], "b")).toEqual(["a", "b"]);
    const tabs = ["a", "b"];
    expect(openSpaceTab(tabs, "a")).toBe(tabs);
  });

  it("moves the active tab to a neighbour, then to the space chat", () => {
    expect(closeSpaceTab(["a", "b", "c"], "b", "b")).toEqual({ tabs: ["a", "c"], active: "c" });
    expect(closeSpaceTab(["a", "b"], "b", "b")).toEqual({ tabs: ["a"], active: "a" });
    expect(closeSpaceTab(["a"], "a", "a")).toEqual({ tabs: [], active: null });
    expect(closeSpaceTab(["a", "b"], "a", null)).toEqual({ tabs: ["b"], active: null });
  });
});

function savedEntry(environmentId: EnvironmentId, httpBaseUrl: string): ConnectionCatalogEntry {
  const connectionId = `bearer:${environmentId}`;
  return {
    target: new BearerConnectionTarget({ environmentId, label: environmentId, connectionId }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId,
        environmentId,
        label: environmentId,
        httpBaseUrl: `${httpBaseUrl}/`,
        wsBaseUrl: httpBaseUrl.replace("https:", "wss:"),
      }),
    ),
    enabled: true,
  };
}

describe("spaceEnvironmentIds", () => {
  it("maps saved environments of space environments, and only those", () => {
    const spaceSaved = EnvironmentId.make("t3-space");
    const taskSaved = EnvironmentId.make("t3-task");
    const ids = spaceEnvironmentIds(
      [
        { httpBaseUrl: "https://env-a.gw.example.test", spaceId: "spc_1" },
        { httpBaseUrl: "https://env-b.gw.example.test", spaceId: null },
        { httpBaseUrl: "https://env-c.gw.example.test" },
        // A space environment this device has not saved has no T3 threads here.
        { httpBaseUrl: "https://env-d.gw.example.test", spaceId: "spc_1" },
      ],
      [
        savedEntry(spaceSaved, "https://env-a.gw.example.test"),
        savedEntry(taskSaved, "https://env-b.gw.example.test"),
      ],
    );
    expect([...ids]).toEqual([spaceSaved]);
  });
});

describe("spaceEnvironmentFailed", () => {
  it("flags a failed environment of the space only", () => {
    const environments = [
      { spaceId: "spc_1", status: "running" },
      { spaceId: "spc_2", status: "failed" },
      { spaceId: null, status: "failed" },
    ] as const;
    expect(spaceEnvironmentFailed("spc_1", environments)).toBe(false);
    expect(spaceEnvironmentFailed("spc_2", environments)).toBe(true);
  });
});

describe("parseSpaceIcon", () => {
  it("reads kebab-case names as Lucide icons and anything else as an emoji", () => {
    expect(parseSpaceIcon("rocket")).toEqual({ kind: "icon", name: "rocket" });
    expect(parseSpaceIcon("git-branch")).toEqual({ kind: "icon", name: "git-branch" });
    expect(parseSpaceIcon("👩‍💻")).toEqual({ kind: "emoji", emoji: "👩‍💻" });
    expect(parseSpaceIcon(null)).toBeNull();
    expect(parseSpaceIcon("  ")).toBeNull();
  });
});

describe("normalizeSpaceColor", () => {
  it("keeps six-digit hex colors, lowercased", () => {
    expect(normalizeSpaceColor("#6E56CF")).toBe("#6e56cf");
    expect(normalizeSpaceColor("red")).toBeNull();
    expect(normalizeSpaceColor(undefined)).toBeNull();
  });
});

describe("spaceSettingsPatch", () => {
  const settings = {
    name: "Billing",
    icon: null,
    color: null,
    instructions: "Ship small PRs.",
    maxEnvironments: 4,
  };

  it("is null when nothing changed", () => {
    expect(spaceSettingsPatch(settings, spaceSettingsDraft(settings))).toBeNull();
    expect(
      spaceSettingsPatch(settings, { ...spaceSettingsDraft(settings), name: "  Billing " }),
    ).toBeNull();
  });

  it("sends only the changed fields", () => {
    expect(
      spaceSettingsPatch(settings, {
        ...spaceSettingsDraft(settings),
        name: " Payments ",
        icon: "rocket",
        color: "#6e56cf",
      }),
    ).toEqual({ name: "Payments", icon: "rocket", color: "#6e56cf" });
    expect(
      spaceSettingsPatch(settings, { ...spaceSettingsDraft(settings), maxEnvironments: 8 }),
    ).toEqual({ maxEnvironments: 8 });
    expect(
      spaceSettingsPatch(settings, { ...spaceSettingsDraft(settings), visibility: "private" }),
    ).toEqual({ visibility: "private" });
  });

  it("clears blank instructions and resets the icon with null", () => {
    const styled = { ...settings, icon: "🚀", color: "#6e56cf" };
    expect(
      spaceSettingsPatch(styled, {
        ...spaceSettingsDraft(styled),
        icon: null,
        color: null,
        instructions: "  ",
      }),
    ).toEqual({ icon: null, color: null, instructions: null });
  });

  it("never sends a blank name", () => {
    expect(spaceSettingsPatch(settings, { ...spaceSettingsDraft(settings), name: " " })).toBeNull();
  });
});

describe("space roles", () => {
  it("treats a server from before space members as owner of a workspace-wide space", () => {
    expect([spaceVisibility(space), canManageSpace(space), canOperateSpace(space)]).toEqual([
      "workspace",
      true,
      true,
    ]);
    expect(spaceHasMembers(space)).toBe(false);
  });

  it("lets owners manage, members operate and viewers only read", () => {
    const access = (role: "owner" | "member" | "viewer") => {
      const shared = { ...space, role, visibility: "private" as const };
      return [spaceHasMembers(shared), canManageSpace(shared), canOperateSpace(shared)];
    };
    expect(access("owner")).toEqual([true, true, true]);
    expect(access("member")).toEqual([true, false, true]);
    expect(access("viewer")).toEqual([true, false, false]);
  });
});

function member(
  userId: string,
  role: TrevizeSpaceMember["role"],
  name: string | null = null,
  email: string | null = null,
): TrevizeSpaceMember {
  return {
    userId,
    name,
    email,
    image: null,
    role,
    addedByUserId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
  };
}

describe("space members", () => {
  const members = [
    member("usr_v", "viewer", "Zed"),
    member("usr_m", "member", "Bo"),
    member("usr_o2", "owner", "Cy"),
    member("usr_o1", "owner", "Ada"),
  ];

  it("sorts owners first, then members and viewers, by name", () => {
    expect(sortSpaceMembers(members).map((entry) => entry.userId)).toEqual([
      "usr_o1",
      "usr_o2",
      "usr_m",
      "usr_v",
    ]);
  });

  it("names a member by name, then email, then id", () => {
    expect(
      [
        member("usr_1", "member", " Ada Lovelace "),
        member("usr_2", "member", null, "bo@example.test"),
        member("usr_3", "member"),
      ].map((entry) => [spaceMemberLabel(entry), spaceMemberInitials(entry)]),
    ).toEqual([
      ["Ada Lovelace", "AL"],
      ["bo@example.test", "B"],
      ["usr_3", "?"],
    ]);
  });

  it("finds the last owner only when exactly one is left", () => {
    expect(isLastSpaceOwner(members, "usr_o1")).toBe(false);
    const single = members.filter((entry) => entry.userId !== "usr_o2");
    expect(isLastSpaceOwner(single, "usr_o1")).toBe(true);
    expect(isLastSpaceOwner(single, "usr_m")).toBe(false);
  });

  it("lets listed people leave a members-only space unless they are its last owner", () => {
    const private_ = { visibility: "private" as const };
    const single = members.filter((entry) => entry.userId !== "usr_o2");
    expect(canLeaveSpace(private_, members, "usr_v")).toBe(true);
    expect(canLeaveSpace(private_, members, "usr_o1")).toBe(true);
    expect(canLeaveSpace(private_, single, "usr_o1")).toBe(false);
    expect(canLeaveSpace(private_, members, "usr_unlisted")).toBe(false);
    expect(canLeaveSpace(private_, members, null)).toBe(false);
    // Everyone in the workspace is a member of a workspace-wide space anyway.
    expect(canLeaveSpace({ visibility: "workspace" }, members, "usr_v")).toBe(false);
    expect(canLeaveSpace({}, members, "usr_v")).toBe(false);
  });

  it("tells the caller apart by the server's self flag, else by the account id", () => {
    const flagged = members.map((entry) => ({ ...entry, self: entry.userId === "usr_m" }));
    // The flag wins over a stale or unrelated account id.
    expect(selfSpaceMember(flagged, "usr_v")?.userId).toBe("usr_m");
    expect(selfSpaceMember(flagged, null)?.userId).toBe("usr_m");
    expect(canLeaveSpace({ visibility: "private" }, flagged, null)).toBe(true);
    // Older servers send no flag: fall back to the account id.
    expect(selfSpaceMember(members, "usr_v")?.userId).toBe("usr_v");
    expect(selfSpaceMember(members, null)).toBeNull();
    expect(isSelfSpaceMember({ userId: "usr_v", self: false }, "usr_v")).toBe(false);
  });

  it("offers workspace members not yet listed, matching name or email", () => {
    const workspace: ReadonlyArray<TrevizeWorkspaceMember> = [
      { userId: "usr_m", name: "Bo", email: "bo@example.test", image: null, role: "member" },
      { userId: "usr_x", name: "Xia", email: "xia@example.test", image: null, role: "member" },
      { userId: "usr_d", name: null, email: "dee@acme.test", image: null, role: "admin" },
    ];
    const ids = (query: string) =>
      spaceMemberCandidates(workspace, members, query).map((entry) => entry.userId);
    expect(ids("")).toEqual(["usr_d", "usr_x"]);
    expect(ids(" ACME ")).toEqual(["usr_d"]);
    expect(ids("xi")).toEqual(["usr_x"]);
    expect(ids("bo")).toEqual([]);
  });
});

describe("spaceEnvironmentWarnings", () => {
  it("collects distinct warnings of the space's live environments", () => {
    const warning = "Codex and OpenCode are unavailable in shared spaces.";
    expect(
      spaceEnvironmentWarnings("spc_1", [
        { spaceId: "spc_1", status: "running", warnings: [warning] },
        { spaceId: "spc_1", status: "stopped", warnings: [` ${warning} `, ""] },
        { spaceId: "spc_1", status: "archived", warnings: ["Old"] },
        { spaceId: "spc_2", status: "running", warnings: ["Other space"] },
        { spaceId: "spc_1", status: "running" },
      ]),
    ).toEqual([warning]);
  });
});

describe("space boot progress", () => {
  const env = (
    overrides: Partial<{
      id: string;
      spaceId: string | null;
      status: "provisioning" | "starting" | "running" | "stopped" | "failed" | "archived";
      createdAt: string;
      start: {
        phase: "sandbox" | "network" | "repositories" | "runtime" | null;
        phaseStartedAt: string | null;
        recovering: boolean;
      };
      error: string | null;
    }> = {},
  ) => ({
    id: overrides.id ?? "env_1",
    workspaceId: "ws_1",
    spaceId: overrides.spaceId ?? "spc_1",
    title: "Space env",
    status: overrides.status ?? "provisioning",
    repositoryIds: ["acme/billing"],
    httpBaseUrl: "https://env-1.gw.example.test",
    createdAt: overrides.createdAt ?? "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    lastActivityAt: null,
    error: overrides.error ?? null,
    ...(overrides.start ? { start: overrides.start } : {}),
  });

  it("picks the earliest live environment for a space and skips archived ones", () => {
    const environments = [
      env({ id: "env_arch", status: "archived", createdAt: "2026-10-01T00:00:00.000Z" }),
      env({ id: "env_late", status: "running", createdAt: "2026-10-01T00:02:00.000Z" }),
      env({ id: "env_first", status: "provisioning", createdAt: "2026-10-01T00:01:00.000Z" }),
    ];
    expect(primarySpaceEnvironment("spc_1", environments)?.id).toBe("env_first");
    expect(primarySpaceEnvironment("spc_none", environments)).toBeNull();
  });

  it("maps environment start phases, orchestrator launch, connection, and failure", () => {
    expect(resolveSpaceBootProgress({ environment: null, orchestratorThread: null })).toMatchObject(
      {
        stage: "sandbox",
        stageIndex: 0,
        failed: false,
      },
    );

    expect(
      resolveSpaceBootProgress({
        environment: env({
          status: "provisioning",
          start: {
            phase: "repositories",
            phaseStartedAt: "2026-10-01T00:00:05.000Z",
            recovering: true,
          },
        }),
        orchestratorThread: null,
      }),
    ).toEqual({
      stage: "repositories",
      stageIndex: 2,
      phaseStartedAt: "2026-10-01T00:00:05.000Z",
      recovering: true,
      failed: false,
      error: null,
      environmentId: "env_1",
    });

    expect(
      resolveSpaceBootProgress({
        environment: env({ status: "running" }),
        orchestratorThread: null,
      }),
    ).toMatchObject({
      stage: "orchestrator",
      stageIndex: 4,
      failed: false,
    });

    expect(
      resolveSpaceBootProgress({
        environment: env({ status: "running" }),
        orchestratorThread: thread("thr_orch"),
      }),
    ).toMatchObject({
      stage: "connecting",
      stageIndex: 5,
      failed: false,
    });

    expect(
      resolveSpaceBootProgress({
        environment: env({
          status: "failed",
          error: "Daytona quota reached",
          start: { phase: "network", phaseStartedAt: null, recovering: false },
        }),
        orchestratorThread: null,
      }),
    ).toMatchObject({
      stage: "network",
      stageIndex: 1,
      failed: true,
      error: "Daytona quota reached",
    });
  });

  it("lists only spaces actively starting or waiting on an orchestrator with repositories", () => {
    const spaces: ReadonlyArray<TrevizeSpace> = [
      { ...space, id: "spc_new", orchestratorThreadId: null, repositoryIds: ["acme/billing"] },
      { ...space, id: "spc_empty", orchestratorThreadId: null, repositoryIds: [] },
      { ...space, id: "spc_starting", orchestratorThreadId: "thr_1" },
      { ...space, id: "spc_running_no_orch", orchestratorThreadId: null },
      { ...space, id: "spc_stopped", orchestratorThreadId: null },
      { ...space, id: "spc_ready", orchestratorThreadId: "thr_2" },
      { ...space, id: "spc_failed", orchestratorThreadId: null },
    ];
    const envs = [
      env({ id: "env_start", spaceId: "spc_starting", status: "starting" }),
      env({ id: "env_run", spaceId: "spc_running_no_orch", status: "running" }),
      env({ id: "env_stop", spaceId: "spc_stopped", status: "stopped" }),
      env({ id: "env_ready", spaceId: "spc_ready", status: "running" }),
      env({ id: "env_failed", spaceId: "spc_failed", status: "failed" }),
    ];
    expect(bootingSpaces(spaces, envs)).toEqual([
      { spaceId: "spc_new", workspaceId: "ws_1", environmentId: null, reason: "orchestrator" },
      {
        spaceId: "spc_starting",
        workspaceId: "ws_1",
        environmentId: "env_start",
        reason: "starting",
      },
      {
        spaceId: "spc_running_no_orch",
        workspaceId: "ws_1",
        environmentId: "env_run",
        reason: "orchestrator",
      },
    ]);
  });
});
