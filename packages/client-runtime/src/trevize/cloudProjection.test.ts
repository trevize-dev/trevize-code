import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_RUNTIME_MODE,
  IsoDateTime,
  ORCHESTRATION_PROTOCOL_VERSION,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { TrevizeWorkspaceId } from "./refs.ts";
import type {
  TrevizeCloudProvider,
  TrevizeProject,
  TrevizeRepository,
  TrevizeThread,
  TrevizeWorkspace,
} from "./api.ts";
import {
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
  buildCloudRepositoryIdentity,
  cloudProjectWorkspaceRoot,
  cloudThreadSettledAt,
  decodeCloudThreadStreamItem,
  mapCloudProvidersToServerProviders,
  mapTrevizeProjectsToProjectShells,
  mapTrevizeThreadToThreadShell,
  parseCloudProjectIdFromWorkspaceRoot,
  rewriteThreadStreamItemProjectId,
  synthesizeCloudServerConfig,
} from "./cloudProjection.ts";

const NOW_ISO = IsoDateTime.make("2026-10-01T12:00:00.000Z");

describe("cloudProjection", () => {
  describe("synthesizeCloudServerConfig", () => {
    it("synthesizes a cloud ServerConfig without terminal/filesystem/VCS/editor capabilities", () => {
      const config = synthesizeCloudServerConfig({ nowIso: NOW_ISO });

      expect(config.environment.environmentId).toBe(TREVIZE_CLOUD_ENVIRONMENT_ID);
      expect(config.environment.label).toBe(TREVIZE_CLOUD_LABEL);
      expect(config.environment.platform.machine).toBe("cloud");
      expect(config.environment.orchestrationProtocolVersion).toBe(ORCHESTRATION_PROTOCOL_VERSION);
      expect(config.threadSnapshotPagination).toBe(true);
      expect(config.availableEditors).toEqual([]);
      expect(config.providers).toEqual([]);
      expect(config.environment.capabilities.providerWorkspaceSnapshotsOnDemand).toBe(true);
      expect(config.environment.capabilities.repositoryIdentity).toBe(true);
      expect(config.environment.capabilities.threadStop).toBe(true);
      expect(config.environment.capabilities.attachmentUploads).toBeUndefined();
      expect(config.environment.capabilities.fileAttachments).toBeUndefined();
      // Rows read the session's "not a repository" branch stream.
      expect(config.environment.capabilities.vcsBranchStatus).toBe(true);
      expect(config.environment.capabilities.pullRequests).toBeUndefined();
      expect(config.environment.capabilities.pullRequestChecks).toBeUndefined();
      expect(config.environment.capabilities.serverBrowser).toBeUndefined();
    });

    it("advertises pullRequests and pullRequestChecks capabilities when enabled", () => {
      const config = synthesizeCloudServerConfig({ nowIso: NOW_ISO, pullRequests: true });

      expect(config.environment.capabilities.pullRequests).toBe(true);
      expect(config.environment.capabilities.pullRequestChecks).toBe(true);
    });
  });

  describe("mapCloudProvidersToServerProviders", () => {
    it("maps explicit models, built-in fallback for models: null, and unavailable providers", () => {
      const providers: ReadonlyArray<TrevizeCloudProvider> = [
        {
          providerInstanceId: "claudeAgent",
          driver: "claudeAgent",
          displayName: "Claude",
          available: true,
          reason: null,
          defaultModel: "claude-sonnet-4-6",
          models: [
            { id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" },
            { id: "claude-opus-4-6", displayName: "Claude Opus 4.6" },
          ],
        },
        {
          providerInstanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          available: true,
          reason: null,
          defaultModel: null,
          models: null,
        },
        {
          providerInstanceId: "cursor",
          driver: "cursor",
          displayName: "Cursor",
          available: false,
          reason: "No API key configured in workspace",
          defaultModel: null,
          models: null,
        },
      ];

      const result = mapCloudProvidersToServerProviders(providers, NOW_ISO);
      expect(result).toHaveLength(3);

      const claude = result[0]!;
      expect(claude.instanceId).toBe("claudeAgent");
      expect(claude.status).toBe("ready");
      expect(claude.availability).toBe("available");
      expect(claude.auth.status).toBe("authenticated");
      expect(claude.models).toEqual([
        {
          slug: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          isCustom: false,
          isDefault: true,
          capabilities: null,
        },
        {
          slug: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          isCustom: false,
          capabilities: null,
        },
      ]);

      const codex = result[1]!;
      expect(codex.status).toBe("ready");
      expect(codex.models.some((m) => m.slug === DEFAULT_MODEL && m.isDefault === true)).toBe(true);

      const cursor = result[2]!;
      expect(cursor.status).toBe("warning");
      expect(cursor.installed).toBe(false);
      expect(cursor.availability).toBe("unavailable");
      expect(cursor.unavailableReason).toBe("No API key configured in workspace");
      expect(cursor.auth.status).toBe("unauthenticated");
      expect(
        cursor.models.some(
          (m) => m.slug === DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make("cursor")],
        ),
      ).toBe(true);
    });

    it("fails closed on duplicate provider ids and attaches workspaceId attribution and cwd snapshot", () => {
      const result = mapCloudProvidersToServerProviders(
        [
          {
            providerInstanceId: "codex",
            driver: "codex",
            displayName: "Codex",
            available: false,
            reason: "Disabled by workspace policy",
            defaultModel: null,
            models: null,
          },
          {
            providerInstanceId: "codex",
            driver: "codex",
            displayName: "Codex",
            available: true,
            reason: null,
            defaultModel: "gpt-5.4",
            models: [{ id: "gpt-5.4", displayName: "GPT-5.4" }],
          },
          {
            providerInstanceId: "claudeAgent",
            driver: "claudeAgent",
            displayName: "Claude",
            available: true,
            reason: null,
            defaultModel: "claude-sonnet-4-6",
            models: [{ id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" }],
          },
        ],
        NOW_ISO,
        {
          workspaceId: TrevizeWorkspaceId.make("ws_acme"),
          workspaceSnapshotCwd: "/trevize/proj_acme",
        },
      );

      expect(result).toHaveLength(2);
      // Duplicate codex fails closed (never upgrades unavailable to available).
      expect(result[0]?.instanceId).toBe("codex");
      expect(result[0]?.enabled).toBe(false);
      expect(result[0]?.availability).toBe("unavailable");
      expect(result[0]?.auth.workspaceId).toBe("ws_acme");
      expect(result[0]?.workspaceSnapshots?.[0]?.cwd).toBe("/trevize/proj_acme");

      expect(result[1]?.instanceId).toBe("claudeAgent");
      expect(result[1]?.enabled).toBe(true);
      expect(result[1]?.availability).toBe("available");
      expect(result[1]?.auth.workspaceId).toBe("ws_acme");
      expect(result[1]?.workspaceSnapshots?.[0]?.cwd).toBe("/trevize/proj_acme");
    });

    it("parses and validates /trevize/<projectId> workspace roots", () => {
      expect(cloudProjectWorkspaceRoot("proj_acme")).toBe("/trevize/proj_acme");
      expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/proj_acme")).toBe("proj_acme");
      expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/proj_acme/")).toBe("proj_acme");
      expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/proj_acme/nested")).toBe("proj_acme");
      expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/..")).toBeNull();
      expect(parseCloudProjectIdFromWorkspaceRoot("/Users/dev/repo")).toBeNull();
    });
  });

  describe("buildCloudRepositoryIdentity & mapTrevizeProjectsToProjectShells", () => {
    it("synthesizes repositoryIdentity matching local checkout canonical keys", () => {
      const identity = buildCloudRepositoryIdentity("Trevize-Dev/Trevize-Code", "/trevize/proj_1");
      expect(identity).toEqual({
        canonicalKey: "github.com/trevize-dev/trevize-code",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/Trevize-Dev/Trevize-Code.git",
        },
        webUrl: "https://github.com/Trevize-Dev/Trevize-Code",
        rootPath: "/trevize/proj_1",
        displayName: "Trevize-Dev/Trevize-Code",
        provider: "github",
        owner: "Trevize-Dev",
        name: "Trevize-Code",
      });
    });

    it("maps projects with /trevize/<id> roots and appends workspace name only on name clash", () => {
      const workspaces: ReadonlyArray<TrevizeWorkspace> = [
        { id: "ws_1", name: "Acme", slug: "acme" },
        { id: "ws_2", name: "Personal", slug: "personal" },
      ];
      const repositoriesById = new Map<string, TrevizeRepository>([
        ["101", { id: 101, name: "web", fullName: "acme/web", private: true }],
        ["202", { id: 202, name: "web", fullName: "eelco/web", private: false }],
        ["303", { id: 303, name: "api", fullName: "acme/api", private: true }],
      ]);
      const projects: ReadonlyArray<TrevizeProject> = [
        {
          id: "proj_1",
          workspaceId: "ws_1",
          name: "Web App",
          repositories: [{ repositoryId: "101", folder: null }],
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T01:00:00.000Z",
          archivedAt: null,
        },
        {
          id: "proj_2",
          workspaceId: "ws_2",
          name: "web app",
          repositories: [{ repositoryId: "202", folder: null }],
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T02:00:00.000Z",
          archivedAt: null,
        },
        {
          id: "proj_3",
          workspaceId: "ws_1",
          name: "API",
          repositories: [{ repositoryId: "303", folder: null }],
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T03:00:00.000Z",
          archivedAt: null,
        },
      ];

      const shells = mapTrevizeProjectsToProjectShells({
        projects,
        workspaces,
        repositoriesById,
        nowIso: NOW_ISO,
      });

      expect(shells).toHaveLength(3);
      expect(shells[0]?.id).toBe("proj_1");
      expect(shells[0]?.title).toBe("Web App (Acme)");
      expect(shells[0]?.workspaceRoot).toBe("/trevize/proj_1");
      expect(shells[0]?.repositoryIdentity?.canonicalKey).toBe("github.com/acme/web");

      expect(shells[1]?.id).toBe("proj_2");
      expect(shells[1]?.title).toBe("web app (Personal)");
      expect(shells[1]?.repositoryIdentity?.canonicalKey).toBe("github.com/eelco/web");

      expect(shells[2]?.id).toBe("proj_3");
      expect(shells[2]?.title).toBe("API");
      expect(shells[2]?.repositoryIdentity?.canonicalKey).toBe("github.com/acme/api");
    });

    it("falls back to parsing owner/repo when repositoryId is already a slug", () => {
      const shells = mapTrevizeProjectsToProjectShells({
        projects: [
          {
            id: "proj_slug",
            workspaceId: "ws_1",
            name: "Trevize",
            repositories: [{ repositoryId: "trevize-dev/trevize", folder: null }],
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
          },
        ],
        workspaces: [{ id: "ws_1", name: "Trevize", slug: "trevize" }],
        repositoriesById: new Map(),
        nowIso: NOW_ISO,
      });

      expect(shells[0]?.repositoryIdentity?.canonicalKey).toBe("github.com/trevize-dev/trevize");
    });
  });

  describe("mapTrevizeThreadToThreadShell", () => {
    const baseThread: TrevizeThread = {
      id: "tvz_thr_1",
      environmentId: "env_1",
      workspaceId: "ws_1",
      projectId: "proj_1",
      runtimeThreadId: "rt_thr_1",
      title: "Fix login redirect",
      sourceKind: "manual",
      branch: "fix/login",
      status: "running",
      waiting: false,
      activeRunId: "run_1",
      lastError: null,
      archived: false,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T01:00:00.000Z",
    };

    it("skips legacy threads with null or missing projectId", () => {
      expect(mapTrevizeThreadToThreadShell({ ...baseThread, projectId: null })).toBeNull();
      expect(mapTrevizeThreadToThreadShell({ ...baseThread, projectId: undefined })).toBeNull();
    });

    it("maps thread fields, runtimeThreadId, status, and waiting flag", () => {
      const shell = mapTrevizeThreadToThreadShell(baseThread);
      expect(shell).not.toBeNull();
      expect(shell?.id).toBe("rt_thr_1");
      expect(shell?.projectId).toBe("proj_1");
      expect(shell?.title).toBe("Fix login redirect");
      expect(shell?.branch).toBe("fix/login");
      expect(shell?.status).toBe("running");
      expect(shell?.activeRunId).toBe("run_1");
      expect(shell?.archivedAt).toBeNull();

      const waitingShell = mapTrevizeThreadToThreadShell({ ...baseThread, waiting: true });
      expect(waitingShell?.status).toBe("waiting");

      const dispatchingShell = mapTrevizeThreadToThreadShell({
        ...baseThread,
        status: "dispatching",
      });
      expect(dispatchingShell?.status).toBe("starting");

      const archivedShell = mapTrevizeThreadToThreadShell({ ...baseThread, archived: true });
      expect(archivedShell?.archivedAt).not.toBeNull();
    });

    it("drives settledAt deterministically from options.now with settledOverride null", () => {
      const now = DateTime.makeUnsafe("2026-10-15T12:00:00.000Z");
      const recentUpdatedAt = "2026-10-15T10:00:00.000Z";
      const staleUpdatedAt = "2026-10-01T01:00:00.000Z";
      const idleThread: TrevizeThread = {
        ...baseThread,
        status: "completed",
        activeRunId: null,
        updatedAt: recentUpdatedAt,
      };

      const recentShell = mapTrevizeThreadToThreadShell(idleThread, { now });
      expect(recentShell?.settledAt).toBeNull();
      expect(recentShell?.settledOverride).toBeNull();

      const mergedShell = mapTrevizeThreadToThreadShell(
        {
          ...idleThread,
          pullRequests: [{ url: "https://github.com/acme/web/pull/1", state: "merged" }],
        },
        { now },
      );
      expect(mergedShell?.settledAt).toEqual(DateTime.makeUnsafe(recentUpdatedAt));
      expect(mergedShell?.settledOverride).toBeNull();

      const staleShell = mapTrevizeThreadToThreadShell(
        { ...idleThread, updatedAt: staleUpdatedAt },
        { now },
      );
      expect(staleShell?.settledAt).toEqual(DateTime.makeUnsafe(staleUpdatedAt));
      expect(staleShell?.settledOverride).toBeNull();
    });
  });

  describe("cloudThreadSettledAt", () => {
    const nowMs = Date.parse("2026-10-15T12:00:00.000Z");
    const recentUpdatedAt = "2026-10-15T10:00:00.000Z";
    const oldUpdatedAt = "2026-10-01T01:00:00.000Z";
    const idleThread: TrevizeThread = {
      id: "tvz_thr_idle",
      environmentId: "env_1",
      workspaceId: "ws_1",
      projectId: "proj_1",
      runtimeThreadId: "rt_thr_idle",
      title: "Done task",
      sourceKind: "manual",
      status: "completed",
      waiting: false,
      activeRunId: null,
      lastError: null,
      archived: false,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: recentUpdatedAt,
    };

    it("settles a recent thread when all pull requests are merged or closed", () => {
      const merged = cloudThreadSettledAt(
        {
          ...idleThread,
          pullRequests: [
            { url: "https://github.com/acme/web/pull/1", state: "merged" },
            { url: "https://github.com/acme/web/pull/2", state: "closed" },
          ],
        },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(merged).toEqual(DateTime.makeUnsafe(recentUpdatedAt));

      const disabledOnMerge = cloudThreadSettledAt(
        {
          ...idleThread,
          pullRequests: [{ url: "https://github.com/acme/web/pull/1", state: "merged" }],
        },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: false },
      );
      expect(disabledOnMerge).toBeNull();
    });

    it("only settles open or unknown-state pull requests by inactivity", () => {
      const openPrRecent = cloudThreadSettledAt(
        {
          ...idleThread,
          pullRequests: [
            { url: "https://github.com/acme/web/pull/1", state: "merged" },
            { url: "https://github.com/acme/web/pull/2", state: "open" },
          ],
        },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(openPrRecent).toBeNull();

      const unknownPrRecent = cloudThreadSettledAt(
        {
          ...idleThread,
          pullRequests: [{ url: "https://github.com/acme/web/pull/3", state: "unknown" }],
        },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(unknownPrRecent).toBeNull();

      const openPrOld = cloudThreadSettledAt(
        {
          ...idleThread,
          updatedAt: oldUpdatedAt,
          pullRequests: [{ url: "https://github.com/acme/web/pull/2", state: "open" }],
        },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(openPrOld).toEqual(DateTime.makeUnsafe(oldUpdatedAt));
    });

    it("settles inactive threads older than autoSettleAfterDays and respects null days", () => {
      const stale = cloudThreadSettledAt(
        { ...idleThread, updatedAt: oldUpdatedAt },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(stale).toEqual(DateTime.makeUnsafe(oldUpdatedAt));

      const staleDisabled = cloudThreadSettledAt(
        { ...idleThread, updatedAt: oldUpdatedAt },
        { nowMs, autoSettleAfterDays: null, autoSettleOnMerge: true },
      );
      expect(staleDisabled).toBeNull();

      const recent = cloudThreadSettledAt(idleThread, {
        nowMs,
        autoSettleAfterDays: 7,
        autoSettleOnMerge: true,
      });
      expect(recent).toBeNull();

      const noUpdatedAt = cloudThreadSettledAt(
        { ...idleThread, updatedAt: null },
        { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true },
      );
      expect(noUpdatedAt).toEqual(DateTime.makeUnsafe(idleThread.createdAt));
    });

    it("never settles archived, active, waiting, or failed threads", () => {
      const staleMerged: TrevizeThread = {
        ...idleThread,
        updatedAt: oldUpdatedAt,
        pullRequests: [{ url: "https://github.com/acme/web/pull/1", state: "merged" }],
      };
      const opts = { nowMs, autoSettleAfterDays: 7, autoSettleOnMerge: true };

      expect(cloudThreadSettledAt({ ...staleMerged, archived: true }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, activeRunId: "run_1" }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, status: "running" }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, status: "starting" }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, status: "dispatching" }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, waiting: true }, opts)).toBeNull();
      expect(
        cloudThreadSettledAt({ ...staleMerged, pendingRuntimeRequest: { kind: "approval" } }, opts),
      ).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, status: "failed" }, opts)).toBeNull();
      expect(cloudThreadSettledAt({ ...staleMerged, lastError: "Timed out" }, opts)).toBeNull();
    });
  });

  describe("rewriteThreadStreamItemProjectId & decodeCloudThreadStreamItem", () => {
    const trevizeProjectId = ProjectId.make("proj_trevize_1");

    const sampleSnapshotItem = (): OrchestrationV2ThreadStreamItem => {
      const now = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
      const threadId = ThreadId.make("rt_thr_1");
      const instanceId = ProviderInstanceId.make("codex");
      return {
        kind: "snapshot",
        snapshotSequence: 5,
        projection: {
          thread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("sandbox_internal_project_id"),
            title: "Cloud thread",
            providerInstanceId: instanceId,
            modelSelection: {
              instanceId,
              model: TrimmedNonEmptyString.make(DEFAULT_MODEL),
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            lineage: {
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: threadId,
            },
            forkedFrom: null,
            activeProviderThreadId: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            deletedAt: null,
            lastVisitedAt: null,
          },
          runs: [],
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          providerThreads: [],
          providerTurns: [],
          runtimeRequests: [],
          messages: [],
          plans: [],
          turnItems: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          contextTransfers: [],
          visibleTurnItems: [],
          updatedAt: now,
        },
      };
    };

    it("rewrites projection.thread.projectId on snapshot items", () => {
      const rewritten = rewriteThreadStreamItemProjectId(sampleSnapshotItem(), trevizeProjectId);
      expect(rewritten.kind).toBe("snapshot");
      if (rewritten.kind === "snapshot") {
        expect(rewritten.projection.thread.projectId).toBe(trevizeProjectId);
      }
    });

    it.effect("rejects frames with mismatched protocolVersion", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          decodeCloudThreadStreamItem(
            {
              protocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
              sequence: 1,
              kind: "event",
              item: { kind: "synchronized" },
            },
            trevizeProjectId,
          ),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }),
    );

    it.effect("decodes unknown future events tolerantly as unknown-event", () =>
      Effect.gen(function* () {
        const decoded = yield* decodeCloudThreadStreamItem(
          {
            protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            sequence: 42,
            kind: "event",
            item: {
              kind: "event",
              sequence: 42,
              event: {
                type: "future.event.v99",
                payload: { foo: "bar" },
              },
            },
          },
          trevizeProjectId,
        );
        expect(decoded).toEqual({
          kind: "unknown-event",
          sequence: 42,
          eventType: "future.event.v99",
        });
      }),
    );
  });
});
