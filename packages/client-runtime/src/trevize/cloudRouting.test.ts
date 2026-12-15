import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessTokenType,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTokenExchangeGrantType,
  CommandId,
  DEFAULT_MODEL,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentAuthorizationError,
  EventId,
  GitRefName,
  IsoDateTime,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  SourceControlProviderKind,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as ConnectionDriver from "../connection/driver.ts";
import { BearerConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as ShellSnapshotLoader from "../state/shellSnapshotHttp.ts";
import { fetchEnvironmentThreadHistoryPage } from "../state/threadHistoryHttp.ts";
import * as ThreadSnapshotLoader from "../state/threadSnapshotHttp.ts";
import type { TrevizeApiConfig } from "./api.ts";
import {
  decorateBoundedThreadSnapshotLoaderForTrevizeCloud,
  decorateConnectionDriverForTrevizeCloud,
  decorateShellSnapshotLoaderForTrevizeCloud,
  loadTrevizeCloudRegistration,
} from "./cloudDriver.ts";
import {
  TREVIZE_CLOUD_CONNECTION_ID,
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
  cloudProjectWorkspaceRoot,
} from "./cloudProjection.ts";
import {
  CLOUD_RPC_METHOD_GROUPS,
  CLOUD_RPC_ROUTING_ENTRIES,
  CLOUD_RPC_ROUTING_TABLE,
  createRoutedCloudSession,
  isCloudMethodGroupForcedToAdapter,
  resolveCloudRpcRoute,
  shouldUseNativeCloudHttpReads,
  type CloudRpcRouteDecision,
  type CloudServerAdvertisement,
} from "./cloudRouting.ts";
import { makeTrevizeCloudSession, type TrevizeCloudProjectWorkspaceInfo } from "./cloudSession.ts";
import { TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID, saveTrevizeApiKey } from "./connect.ts";
import { TrevizeWorkspaceId, makeCloudProjectRef } from "./refs.ts";
import {
  isAccessRemovedErrorMessage,
  isWorkspaceAccessRevokedError,
} from "./workspaceIsolation.ts";

const CLOUD_SERVER_URL = "https://cloud-server.trevize.example.test";
const TREVIZE_API_URL = "https://trevize.example.test";
const TREVIZE_API_KEY = "tvz_user_session_key";

const STAGE_D_CAPABILITIES: ExecutionEnvironmentCapabilities = {
  repositoryIdentity: true,
  connectionProbe: true,
  accessTokenRenewal: true,
  pullRequests: true,
  pullRequestChecks: true,
  pullRequestStackActions: false,
  providerWorkspaceSnapshotsOnDemand: true,
  linkedThreadRefreshes: true,
  threadSettlement: true,
  threadPinning: true,
  threadSnooze: true,
  threadVisitedTracking: true,
  threadStop: true,
  threadForceStop: true,
};

function makeDescriptor(
  capabilities: ExecutionEnvironmentCapabilities = STAGE_D_CAPABILITIES,
  overrides?: Partial<ExecutionEnvironmentDescriptor>,
): ExecutionEnvironmentDescriptor {
  return {
    environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
    label: TrimmedNonEmptyString.make(TREVIZE_CLOUD_LABEL),
    platform: {
      os: "linux",
      arch: "x64",
      machine: "cloud",
    },
    serverVersion: TrimmedNonEmptyString.make("0.1.0"),
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities,
    ...overrides,
  };
}

function makeServerConfig(
  descriptor: ExecutionEnvironmentDescriptor = makeDescriptor(),
  options?: {
    readonly omitStreamMarkers?: boolean;
  },
): ServerConfig {
  return {
    environment: descriptor,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: TrimmedNonEmptyString.make("trevize_cloud"),
      serverUpdateScope: AuthEnvironmentMaintainScope,
    },
    cwd: TrimmedNonEmptyString.make("/trevize"),
    keybindingsConfigPath: TrimmedNonEmptyString.make("/trevize/keybindings.json"),
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: TrimmedNonEmptyString.make("/trevize/logs"),
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
    ...(options?.omitStreamMarkers === true
      ? {}
      : {
          shellResumeCompletionMarker: true,
          threadLinkMetadata: true,
          threadResumeCompletionMarker: true,
          threadSnapshotPagination: true,
        }),
  };
}

function makeStageDAdvertisement(
  overrides?: Partial<CloudServerAdvertisement>,
): CloudServerAdvertisement {
  const descriptor = overrides?.descriptor ?? makeDescriptor();
  const serverConfig = overrides?.serverConfig ?? makeServerConfig(descriptor);
  return {
    descriptor,
    serverConfig,
    ...(overrides?.supportedMethods !== undefined
      ? { supportedMethods: overrides.supportedMethods }
      : {}),
  };
}

function makeFakeRpcSession(
  handlers: Record<string, (...args: ReadonlyArray<never>) => unknown>,
  serverConfig: ServerConfig = makeServerConfig(),
): RpcSession {
  const client = new Proxy(handlers, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      if (Object.hasOwn(target, prop)) {
        return target[prop];
      }
      const rpc = WsRpcGroup.requests.get(prop);
      const isStream = rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
      return isStream
        ? () => Stream.die(new Error(`Unexpected stream RPC "${prop}"`))
        : () => Effect.die(new Error(`Unexpected unary RPC "${prop}"`));
    },
  }) as unknown as WsRpcProtocolClient;

  return {
    client,
    initialConfig: Effect.succeed(serverConfig),
    subscribeServerConfig: () =>
      Stream.concat(
        Stream.succeed({ version: 1 as const, type: "snapshot" as const, config: serverConfig }),
        Stream.never,
      ),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(1),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

function makeInMemoryCredentialStore() {
  const stored = new Map<string, ConnectionCredential>();
  const service = ConnectionCredentialStore.ConnectionCredentialStore.of({
    get: (id) => Effect.sync(() => Option.fromNullishOr(stored.get(id))),
    put: (id, credential) =>
      Effect.sync(() => {
        stored.set(id, credential);
      }),
    remove: (id) =>
      Effect.sync(() => {
        stored.delete(id);
      }),
  });
  return { stored, service };
}

function makeCloudEntry(): ConnectionCatalogEntry {
  return {
    target: new BearerConnectionTarget({
      environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: TREVIZE_CLOUD_LABEL,
      connectionId: TREVIZE_CLOUD_CONNECTION_ID,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: TREVIZE_CLOUD_CONNECTION_ID,
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        httpBaseUrl: TREVIZE_API_URL,
        wsBaseUrl: "wss://trevize.example.test",
      }),
    ),
    enabled: true,
  };
}

describe("cloudRouting table", () => {
  it("matches WsRpcGroup definitions and covers every declared method group", () => {
    const groupsSeen = new Set<string>();
    const methodsSeen = new Set<string>();
    for (const entry of CLOUD_RPC_ROUTING_ENTRIES) {
      expect(methodsSeen.has(entry.method)).toBe(false);
      methodsSeen.add(entry.method);
      groupsSeen.add(entry.group);

      const rpc = WsRpcGroup.requests.get(entry.method);
      expect(rpc, `RPC ${entry.method} should exist in WsRpcGroup`).toBeDefined();
      if (rpc !== undefined) {
        const expectedKind = RpcSchema.isStreamSchema(rpc.successSchema) ? "stream" : "unary";
        expect(entry.kind, `kind mismatch for ${entry.method}`).toBe(expectedKind);
      }
    }

    for (const group of CLOUD_RPC_METHOD_GROUPS) {
      expect(groupsSeen.has(group), `group ${group} should have routing entries`).toBe(true);
    }
    expect(CLOUD_RPC_ROUTING_TABLE.size).toBe(CLOUD_RPC_ROUTING_ENTRIES.length);
  });

  it("routes all Stage D native-parity methods to native and keeps attachments/settings/diffs on adapter", () => {
    const ad = makeStageDAdvertisement();
    for (const entry of CLOUD_RPC_ROUTING_ENTRIES) {
      const decision = resolveCloudRpcRoute(entry.method, { advertisement: ad });
      if (entry.nativeParity) {
        expect(decision.target, `${entry.method} should route to native`).toBe("native");
        expect(decision.reason).toBe("native-advertised");
      } else {
        expect(decision.target, `${entry.method} should remain on adapter`).toBe("adapter");
        expect(decision.reason).toBe("adapter-only");
      }
    }
  });

  it("falls back to adapter when capabilities or explicit methods are not advertised", () => {
    // Phase 1 server: only core + pull requests, no providers/orchestration/commands.
    const phase1Descriptor = makeDescriptor({
      repositoryIdentity: true,
      connectionProbe: true,
      pullRequests: true,
      pullRequestChecks: true,
    });
    const phase1Config = makeServerConfig(phase1Descriptor, { omitStreamMarkers: true });
    const phase1Ad: CloudServerAdvertisement = {
      descriptor: phase1Descriptor,
      serverConfig: phase1Config,
    };

    expect(
      resolveCloudRpcRoute(WS_METHODS.serverGetConfig, { advertisement: phase1Ad }).target,
    ).toBe("native");
    expect(
      resolveCloudRpcRoute(WS_METHODS.pullRequestsList, { advertisement: phase1Ad }).target,
    ).toBe("native");
    expect(
      resolveCloudRpcRoute(WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes, {
        advertisement: phase1Ad,
      }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });
    expect(
      resolveCloudRpcRoute(WS_METHODS.serverRefreshProviders, { advertisement: phase1Ad }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });
    expect(
      resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.subscribeShell, { advertisement: phase1Ad }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });
    expect(
      resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
        advertisement: phase1Ad,
      }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });
    expect(
      resolveCloudRpcRoute(WS_METHODS.terminalOpen, { advertisement: phase1Ad }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });

    // Explicit supportedMethods narrows routing per method.
    const narrowedAd = makeStageDAdvertisement({
      supportedMethods: new Set([WS_METHODS.serverGetConfig, WS_METHODS.pullRequestsList]),
    });
    expect(
      resolveCloudRpcRoute(WS_METHODS.pullRequestsList, { advertisement: narrowedAd }).target,
    ).toBe("native");
    expect(
      resolveCloudRpcRoute(WS_METHODS.pullRequestsRunAction, { advertisement: narrowedAd }),
    ).toMatchObject({ target: "adapter", reason: "not-advertised" });
  });

  it("forces adapter routing when runtime rollback overrides are set", () => {
    const ad = makeStageDAdvertisement();

    expect(isCloudMethodGroupForcedToAdapter("orchestrationWrites", ["orchestrationWrites"])).toBe(
      true,
    );
    expect(isCloudMethodGroupForcedToAdapter("orchestrationReads", ["orchestrationWrites"])).toBe(
      false,
    );
    expect(isCloudMethodGroupForcedToAdapter("pullRequests", ["all"])).toBe(true);

    const writeDecision = resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
      advertisement: ad,
      adapterOverrides: ["orchestrationWrites"],
    });
    expect(writeDecision).toMatchObject({
      target: "adapter",
      reason: "override-adapter",
      group: "orchestrationWrites",
      isWrite: true,
    });

    const readDecision = resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
      advertisement: ad,
      adapterOverrides: ["orchestrationWrites"],
    });
    expect(readDecision).toMatchObject({
      target: "native",
      reason: "native-advertised",
      group: "orchestrationReads",
    });

    expect(
      shouldUseNativeCloudHttpReads({
        descriptor: ad.descriptor,
        adapterOverrides: [],
      }),
    ).toBe(true);
    expect(
      shouldUseNativeCloudHttpReads({
        descriptor: ad.descriptor,
        adapterOverrides: ["orchestrationReads"],
      }),
    ).toBe(false);
    expect(
      shouldUseNativeCloudHttpReads({
        descriptor: ad.descriptor,
        adapterOverrides: ["all"],
      }),
    ).toBe(false);
  });
});

describe("createRoutedCloudSession", () => {
  it.effect("routes advertised methods exclusively to native without booting the adapter", () =>
    Effect.gen(function* () {
      let adapterBootCount = 0;
      let nativeDispatchCount = 0;
      const decisions: Array<CloudRpcRouteDecision> = [];

      const nativeSession = makeFakeRpcSession({
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: () =>
          Effect.sync(() => {
            nativeDispatchCount += 1;
            return { sequence: 11 };
          }),
      });

      const routed = yield* createRoutedCloudSession({
        nativeSession,
        advertisement: makeStageDAdvertisement(),
        getAdapterSession: () =>
          Effect.sync(() => {
            adapterBootCount += 1;
            return makeFakeRpcSession({});
          }),
        onRouteDecision: (decision) => decisions.push(decision),
      });

      const result = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.pin",
        commandId: CommandId.make("cmd_pin_1"),
        threadId: ThreadId.make("rt_thr_1"),
      });
      expect(result).toEqual({ sequence: 11 });
      expect(nativeDispatchCount).toBe(1);
      expect(adapterBootCount).toBe(0);

      // Lightweight adapter-only method also runs without booting the full adapter.
      const limits = yield* routed.client[WS_METHODS.serverGetProviderRuntimeModeLimits]({
        instanceId: ProviderInstanceId.make("codex"),
        cwd: TrimmedNonEmptyString.make("/trevize/proj_1"),
      });
      expect(limits).toEqual({ limits: [] });
      expect(adapterBootCount).toBe(0);

      // Attachment upload stays adapter-only with an explicit error.
      const uploadExit = yield* Effect.exit(
        routed.client[WS_METHODS.attachmentsCreateUploadUrl]({
          name: "image.png",
          mimeType: "image/png",
          sizeBytes: 128,
        }),
      );
      expect(Exit.isFailure(uploadExit)).toBe(true);
      expect(adapterBootCount).toBe(0);
      expect(decisions.map((entry) => `${entry.method}:${entry.target}:${entry.reason}`)).toEqual([
        `${ORCHESTRATION_V2_WS_METHODS.dispatchCommand}:native:native-advertised`,
        `${WS_METHODS.serverGetProviderRuntimeModeLimits}:adapter:adapter-only`,
        `${WS_METHODS.attachmentsCreateUploadUrl}:adapter:adapter-only`,
      ]);
    }),
  );

  it.effect(
    "forces adapter for overridden method group and guarantees a single writer with zero double dispatch",
    () =>
      Effect.gen(function* () {
        let nativeWrites = 0;
        let adapterWrites = 0;
        let nativeReads = 0;
        let adapterReads = 0;

        const nativeSession = makeFakeRpcSession({
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: () =>
            Effect.sync(() => {
              nativeWrites += 1;
              return { sequence: 100 };
            }),
          [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: () =>
            Effect.sync(() => {
              nativeReads += 1;
              return { titles: [] };
            }),
        });

        const adapterSession = makeFakeRpcSession({
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: () =>
            Effect.sync(() => {
              adapterWrites += 1;
              return { sequence: 42 };
            }),
          [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: () =>
            Effect.sync(() => {
              adapterReads += 1;
              return { titles: [] };
            }),
        });

        const routed = yield* createRoutedCloudSession({
          nativeSession,
          advertisement: makeStageDAdvertisement(),
          adapterOverrides: ["orchestrationWrites"],
          getAdapterSession: () => Effect.succeed(adapterSession),
        });

        const writeResult = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.pin",
          commandId: CommandId.make("cmd_pin_2"),
          threadId: ThreadId.make("rt_thr_1"),
        });
        expect(writeResult).toEqual({ sequence: 42 });
        expect(adapterWrites).toBe(1);
        expect(nativeWrites).toBe(0);

        yield* routed.client[ORCHESTRATION_V2_WS_METHODS.getThreadTitles]({
          threadIds: [ThreadId.make("rt_thr_1")],
        });
        expect(nativeReads).toBe(1);
        expect(adapterReads).toBe(0);
      }),
  );

  it.effect("falls back to adapter when a method is not advertised by the server", () =>
    Effect.gen(function* () {
      let nativeCalls = 0;
      let adapterCalls = 0;

      const noProvidersDescriptor = makeDescriptor({
        ...STAGE_D_CAPABILITIES,
        providerWorkspaceSnapshotsOnDemand: false,
      });

      const nativeSession = makeFakeRpcSession({
        [WS_METHODS.serverRefreshProviders]: () =>
          Effect.sync(() => {
            nativeCalls += 1;
            return { providers: [] };
          }),
      });
      const adapterSession = makeFakeRpcSession({
        [WS_METHODS.serverRefreshProviders]: () =>
          Effect.sync(() => {
            adapterCalls += 1;
            return { providers: [] };
          }),
      });

      const routed = yield* createRoutedCloudSession({
        nativeSession,
        advertisement: makeStageDAdvertisement({
          descriptor: noProvidersDescriptor,
          serverConfig: makeServerConfig(noProvidersDescriptor),
        }),
        getAdapterSession: () => Effect.succeed(adapterSession),
      });

      const res = yield* routed.client[WS_METHODS.serverRefreshProviders]({
        cwd: "/trevize/proj_acme",
      });
      expect(res).toEqual({ providers: [] });
      expect(adapterCalls).toBe(1);
      expect(nativeCalls).toBe(0);
    }),
  );

  it.effect("reconnect resume passes afterSequence cursors without duplicate items", () =>
    Effect.gen(function* () {
      const nowUtc = DateTime.makeUnsafe(Date.parse("2026-10-01T00:00:00.000Z"));
      const shellCursors: Array<number | undefined> = [];
      const threadCursors: Array<number | undefined> = [];

      const makeShellThread = (title: string): OrchestrationV2ThreadShell => ({
        createdBy: "user",
        creationSource: "web",
        id: ThreadId.make("rt_thr_1"),
        projectId: ProjectId.make("proj_acme"),
        title,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
        },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
        branch: GitRefName.make("main"),
        worktreePath: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ThreadId.make("rt_thr_1"),
        },
        forkedFrom: null,
        activeProviderThreadId: null,
        latestRunId: null,
        activeRunId: null,
        status: "idle",
        lastError: null,
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        latestUserMessageAt: null,
        hasActionableProposedPlan: false,
        pendingBackgroundTasks: [],
        providerInstanceHistory: [ProviderInstanceId.make("claudeAgent")],
        itemCount: 0,
        visibleItemCount: 0,
        createdAt: nowUtc,
        updatedAt: nowUtc,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      });

      const allShellEvents: ReadonlyArray<
        Extract<OrchestrationV2ShellStreamItem, { readonly kind: "thread.updated" }>
      > = [
        {
          kind: "thread.updated",
          sequence: 1,
          location: "active",
          thread: makeShellThread("Seq 1"),
        },
        {
          kind: "thread.updated",
          sequence: 2,
          location: "active",
          thread: makeShellThread("Seq 2"),
        },
        {
          kind: "thread.updated",
          sequence: 3,
          location: "active",
          thread: makeShellThread("Seq 3"),
        },
      ];

      const makeAppThread = (title: string): OrchestrationV2ThreadProjection["thread"] => ({
        createdBy: "user",
        creationSource: "web",
        id: ThreadId.make("rt_thr_1"),
        projectId: ProjectId.make("proj_acme"),
        title,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
        },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ThreadId.make("rt_thr_1"),
        },
        forkedFrom: null,
        activeProviderThreadId: null,
        createdAt: nowUtc,
        updatedAt: nowUtc,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
        lastVisitedAt: null,
      });

      const allThreadEvents: ReadonlyArray<
        Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>
      > = [
        {
          kind: "event",
          sequence: 1,
          event: {
            id: EventId.make("evt_1"),
            type: "thread.metadata-updated",
            threadId: ThreadId.make("rt_thr_1"),
            occurredAt: nowUtc,
            payload: makeAppThread("Step 1"),
          },
        },
        {
          kind: "event",
          sequence: 2,
          event: {
            id: EventId.make("evt_2"),
            type: "thread.metadata-updated",
            threadId: ThreadId.make("rt_thr_1"),
            occurredAt: nowUtc,
            payload: makeAppThread("Step 2"),
          },
        },
        {
          kind: "event",
          sequence: 3,
          event: {
            id: EventId.make("evt_3"),
            type: "thread.metadata-updated",
            threadId: ThreadId.make("rt_thr_1"),
            occurredAt: nowUtc,
            payload: makeAppThread("Step 3"),
          },
        },
      ];

      const nativeSession = makeFakeRpcSession({
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input?: {
          readonly afterSequence?: number;
        }) => {
          shellCursors.push(input?.afterSequence);
          const after = input?.afterSequence ?? 0;
          const items =
            after === 0
              ? allShellEvents.slice(0, 2)
              : allShellEvents.filter((item) => item.sequence > after);
          return Stream.fromIterable<OrchestrationV2ShellStreamItem>([
            ...items,
            { kind: "synchronized", throughSequence: items.at(-1)?.sequence ?? after },
          ]);
        },
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: {
          readonly threadId: ThreadId;
          readonly afterSequence?: number;
        }) => {
          threadCursors.push(input.afterSequence);
          const after = input.afterSequence ?? 0;
          const items =
            after === 0
              ? allThreadEvents.slice(0, 2)
              : allThreadEvents.filter((item) => item.sequence > after);
          return Stream.fromIterable<OrchestrationV2ThreadStreamItem>([
            ...items,
            { kind: "synchronized" },
          ]);
        },
      });

      const routed = yield* createRoutedCloudSession({
        nativeSession,
        advertisement: makeStageDAdvertisement(),
      });

      // Shell initial stream + reconnect resume using last committed cursor
      const firstShell = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(
        Stream.runCollect,
      );
      const firstShellSeqs = firstShell
        .filter((item) => item.kind === "thread.updated")
        .map((item) => item.sequence);
      expect(firstShellSeqs).toEqual([1, 2]);

      const lastShellCursor = firstShellSeqs.at(-1)!;
      const resumedShell = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
        afterSequence: lastShellCursor,
      }).pipe(Stream.runCollect);
      const resumedShellSeqs = resumedShell
        .filter((item) => item.kind === "thread.updated")
        .map((item) => item.sequence);
      expect(resumedShellSeqs).toEqual([3]);
      expect([...firstShellSeqs, ...resumedShellSeqs]).toEqual([1, 2, 3]);
      expect(shellCursors).toEqual([undefined, 2]);

      // Thread initial stream + reconnect resume using last committed cursor
      const firstThread = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: ThreadId.make("rt_thr_1"),
      }).pipe(Stream.runCollect);
      const firstThreadSeqs = firstThread
        .filter((item) => item.kind === "event")
        .map((item) => item.sequence);
      expect(firstThreadSeqs).toEqual([1, 2]);

      const lastThreadCursor = firstThreadSeqs.at(-1)!;
      const resumedThread = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: ThreadId.make("rt_thr_1"),
        afterSequence: lastThreadCursor,
      }).pipe(Stream.runCollect);
      const resumedThreadSeqs = resumedThread
        .filter((item) => item.kind === "event")
        .map((item) => item.sequence);
      expect(resumedThreadSeqs).toEqual([3]);
      expect([...firstThreadSeqs, ...resumedThreadSeqs]).toEqual([1, 2, 3]);
      expect(threadCursors).toEqual([undefined, 2]);
    }),
  );

  it.effect("evicts revoked workspace state on the native path just like the adapter", () =>
    Effect.gen(function* () {
      const acmeProjectId = ProjectId.make("proj_acme");
      const beaconProjectId = ProjectId.make("proj_beacon");
      const acmeWorkspaceId = TrevizeWorkspaceId.make("ws_acme");
      const beaconWorkspaceId = TrevizeWorkspaceId.make("ws_beacon");

      const projectWorkspacesRef = yield* SubscriptionRef.make<
        ReadonlyMap<ProjectId, TrevizeCloudProjectWorkspaceInfo>
      >(
        new Map([
          [
            acmeProjectId,
            {
              ref: makeCloudProjectRef({
                environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
                workspaceId: acmeWorkspaceId,
                projectId: acmeProjectId,
              }),
              workspaceId: acmeWorkspaceId,
              workspaceSlug: "acme",
              workspaceName: "Acme",
              projectId: acmeProjectId,
              projectName: "Acme Core",
            },
          ],
          [
            beaconProjectId,
            {
              ref: makeCloudProjectRef({
                environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
                workspaceId: beaconWorkspaceId,
                projectId: beaconProjectId,
              }),
              workspaceId: beaconWorkspaceId,
              workspaceSlug: "beacon",
              workspaceName: "Beacon",
              projectId: beaconProjectId,
              projectName: "Beacon Core",
            },
          ],
        ]),
      );

      const revocationError = new EnvironmentAuthorizationError({
        message: "workspace_access_revoked: Workspace membership removed.",
        requiredScope: AuthOrchestrationReadScope,
      });

      const nativeSession = makeFakeRpcSession({
        [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
          Stream.fromIterable<OrchestrationV2ShellStreamItem>([
            { kind: "project.removed", sequence: 4, projectId: beaconProjectId },
            {
              kind: "thread.removed",
              sequence: 5,
              location: "active",
              threadId: ThreadId.make("rt_beacon_1"),
            },
          ]),
        [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly threadId: ThreadId }) =>
          input.threadId === ThreadId.make("rt_beacon_1")
            ? Stream.fail(revocationError)
            : Stream.fromIterable<OrchestrationV2ThreadStreamItem>([{ kind: "synchronized" }]),
        [WS_METHODS.serverRefreshProviders]: (input?: { readonly cwd?: string }) =>
          input?.cwd === cloudProjectWorkspaceRoot(beaconProjectId)
            ? Effect.fail(revocationError)
            : Effect.succeed({ providers: [] }),
      });

      const routed = yield* createRoutedCloudSession({
        nativeSession,
        advertisement: makeStageDAdvertisement(),
        projectWorkspacesRef,
      });

      // 1. Shell stream `project.removed` evicts Beacon from projectWorkspacesRef while keeping Acme.
      const shellItems = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(
        Stream.runCollect,
      );
      expect(shellItems.map((item) => item.kind)).toEqual(["project.removed", "thread.removed"]);
      const afterShell = yield* SubscriptionRef.get(projectWorkspacesRef);
      expect(afterShell.has(beaconProjectId)).toBe(false);
      expect(afterShell.has(acmeProjectId)).toBe(true);

      // 2. Native thread stream revocation surfaces EnvironmentAuthorizationError recognized by isolation helpers.
      const threadExit = yield* Effect.exit(
        routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
          threadId: ThreadId.make("rt_beacon_1"),
        }).pipe(Stream.runCollect),
      );
      expect(Exit.isFailure(threadExit)).toBe(true);
      if (Exit.isFailure(threadExit)) {
        const failure = Cause.findErrorOption(threadExit.cause);
        expect(Option.isSome(failure)).toBe(true);
        if (Option.isSome(failure)) {
          expect(failure.value._tag).toBe("EnvironmentAuthorizationError");
          expect(isWorkspaceAccessRevokedError(failure.value)).toBe(true);
          expect(isAccessRemovedErrorMessage(failure.value.message)).toBe(true);
        }
      }

      // 3. Native provider refresh revocation also evicts projectWorkspacesRef if still present, while Acme keeps working.
      yield* SubscriptionRef.update(projectWorkspacesRef, (current) =>
        new Map(current).set(beaconProjectId, {
          ref: makeCloudProjectRef({
            environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
            workspaceId: beaconWorkspaceId,
            projectId: beaconProjectId,
          }),
          workspaceId: beaconWorkspaceId,
          workspaceSlug: "beacon",
          workspaceName: "Beacon",
          projectId: beaconProjectId,
          projectName: "Beacon Core",
        }),
      );
      const providerExit = yield* Effect.exit(
        routed.client[WS_METHODS.serverRefreshProviders]({
          cwd: cloudProjectWorkspaceRoot(beaconProjectId),
        }),
      );
      expect(Exit.isFailure(providerExit)).toBe(true);
      expect((yield* SubscriptionRef.get(projectWorkspacesRef)).has(beaconProjectId)).toBe(false);

      const acmeProviders = yield* routed.client[WS_METHODS.serverRefreshProviders]({
        cwd: cloudProjectWorkspaceRoot(acmeProjectId),
      });
      expect(acmeProviders.providers).toEqual([]);
    }),
  );
});

describe("adapter vs native parity on shared fixtures", () => {
  it.effect(
    "produces matching shell snapshot, thread projection, history paging, provider refresh, and dispatch round-trip outputs",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const nowIso = IsoDateTime.make("2026-10-01T00:00:00.000Z");
          const nowUtc = DateTime.makeUnsafe(Date.parse(nowIso));
          const acmeProjectId = ProjectId.make("proj_acme");
          const beaconProjectId = ProjectId.make("proj_beacon");
          const threadId = ThreadId.make("rt_thr_1");
          const commandId = CommandId.make("cmd_parity_1");
          const messageId = MessageId.make("msg_parity_1");

          const sharedProjectShells: ReadonlyArray<OrchestrationProjectShell> = [
            {
              id: acmeProjectId,
              title: TrimmedNonEmptyString.make("App (Acme)"),
              hasCustomTitle: true,
              workspaceRoot: TrimmedNonEmptyString.make(cloudProjectWorkspaceRoot(acmeProjectId)),
              repositoryIdentity: {
                canonicalKey: TrimmedNonEmptyString.make("github.com/acme/web"),
                locator: {
                  source: "git-remote",
                  remoteName: GitRefName.make("origin"),
                  remoteUrl: TrimmedNonEmptyString.make("https://github.com/acme/web.git"),
                },
                webUrl: TrimmedNonEmptyString.make("https://github.com/acme/web"),
                rootPath: TrimmedNonEmptyString.make(cloudProjectWorkspaceRoot(acmeProjectId)),
                displayName: TrimmedNonEmptyString.make("acme/web"),
                provider: SourceControlProviderKind.make("github"),
                owner: TrimmedNonEmptyString.make("acme"),
                name: TrimmedNonEmptyString.make("web"),
              },
              defaultModelSelection: null,
              scripts: [],
              archivedAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            {
              id: beaconProjectId,
              title: TrimmedNonEmptyString.make("App (Beacon)"),
              hasCustomTitle: true,
              workspaceRoot: TrimmedNonEmptyString.make(cloudProjectWorkspaceRoot(beaconProjectId)),
              repositoryIdentity: null,
              defaultModelSelection: null,
              scripts: [],
              archivedAt: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          ];

          const sharedThreadShell: OrchestrationV2ThreadShell = {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: acmeProjectId,
            title: "Shared parity thread",
            providerInstanceId: ProviderInstanceId.make("claudeAgent"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default",
            branch: GitRefName.make("feat/parity"),
            worktreePath: null,
            lineage: {
              parentThreadId: null,
              relationshipToParent: null,
              rootThreadId: threadId,
            },
            forkedFrom: null,
            activeProviderThreadId: null,
            latestRunId: null,
            activeRunId: null,
            status: "completed",
            lastError: null,
            pendingRuntimeRequest: null,
            latestVisibleMessage: null,
            latestUserMessageAt: null,
            hasActionableProposedPlan: false,
            pendingBackgroundTasks: [],
            providerInstanceHistory: [ProviderInstanceId.make("claudeAgent")],
            itemCount: 0,
            visibleItemCount: 0,
            createdAt: nowUtc,
            updatedAt: nowUtc,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            unsettledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
            pinnedAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          };

          const sharedProjection: OrchestrationV2ThreadProjection = {
            thread: {
              createdBy: "user",
              creationSource: "web",
              id: threadId,
              projectId: acmeProjectId,
              title: "Shared parity thread",
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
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
              createdAt: nowUtc,
              updatedAt: nowUtc,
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
            updatedAt: nowUtc,
          };

          const acmeProvider: ServerProvider = {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: TrimmedNonEmptyString.make("Claude"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated", workspaceId: TrimmedNonEmptyString.make("ws_acme") },
            checkedAt: nowIso,
            availability: "available",
            models: [
              {
                slug: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
                name: TrimmedNonEmptyString.make("Claude Sonnet 4.6"),
                isCustom: false,
                isDefault: true,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
            workspaceSnapshots: [
              {
                cwd: TrimmedNonEmptyString.make(cloudProjectWorkspaceRoot(acmeProjectId)),
                checkedAt: nowIso,
                slashCommands: [],
                skills: [],
                models: [
                  {
                    slug: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
                    name: TrimmedNonEmptyString.make("Claude Sonnet 4.6"),
                    isCustom: false,
                    isDefault: true,
                    capabilities: null,
                  },
                ],
              },
            ],
          };

          const beaconProvider: ServerProvider = {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            displayName: TrimmedNonEmptyString.make("Codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated", workspaceId: TrimmedNonEmptyString.make("ws_beacon") },
            checkedAt: nowIso,
            availability: "available",
            models: [
              {
                slug: TrimmedNonEmptyString.make(DEFAULT_MODEL),
                name: TrimmedNonEmptyString.make(DEFAULT_MODEL),
                isCustom: false,
                isDefault: true,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
            workspaceSnapshots: [
              {
                cwd: TrimmedNonEmptyString.make(cloudProjectWorkspaceRoot(beaconProjectId)),
                checkedAt: nowIso,
                slashCommands: [],
                skills: [],
                models: [
                  {
                    slug: TrimmedNonEmptyString.make(DEFAULT_MODEL),
                    name: TrimmedNonEmptyString.make(DEFAULT_MODEL),
                    isCustom: false,
                    isDefault: true,
                    capabilities: null,
                  },
                ],
              },
            ],
          };

          // 1. Adapter fake HTTP transport serving the shared fixture
          const adapterDispatchedPrompts: Array<string> = [];
          const adapterHttp = layerRemoteHttpClient((input, init = {}) => {
            const url = String(input);
            if (url.endsWith("/api/v1/workspaces")) {
              return Promise.resolve(
                Response.json({
                  items: [
                    { id: "ws_acme", name: "Acme", slug: "acme" },
                    { id: "ws_beacon", name: "Beacon", slug: "beacon" },
                  ],
                }),
              );
            }
            if (url.includes("/api/v1/projects?workspaceId=ws_acme")) {
              return Promise.resolve(
                Response.json({
                  projects: [
                    {
                      id: acmeProjectId,
                      workspaceId: "ws_acme",
                      name: "App",
                      repositories: [{ repositoryId: "10", folder: null }],
                      createdAt: nowIso,
                      updatedAt: nowIso,
                    },
                  ],
                }),
              );
            }
            if (url.includes("/api/v1/projects?workspaceId=ws_beacon")) {
              return Promise.resolve(
                Response.json({
                  projects: [
                    {
                      id: beaconProjectId,
                      workspaceId: "ws_beacon",
                      name: "App",
                      repositories: [],
                      createdAt: nowIso,
                      updatedAt: nowIso,
                    },
                  ],
                }),
              );
            }
            if (url.includes("/workspaces/ws_acme/repositories")) {
              return Promise.resolve(
                Response.json({
                  items: [{ id: 10, name: "web", fullName: "acme/web", private: true }],
                }),
              );
            }
            if (url.includes("/workspaces/ws_beacon/repositories")) {
              return Promise.resolve(Response.json({ items: [] }));
            }
            if (url.includes("/workspaces/ws_acme/cloud-providers")) {
              return Promise.resolve(
                Response.json({
                  providers: [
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
                }),
              );
            }
            if (url.includes("/workspaces/ws_beacon/cloud-providers")) {
              return Promise.resolve(
                Response.json({
                  providers: [
                    {
                      providerInstanceId: "codex",
                      driver: "codex",
                      displayName: "Codex",
                      available: true,
                      reason: null,
                      defaultModel: DEFAULT_MODEL,
                      models: [{ id: DEFAULT_MODEL, displayName: DEFAULT_MODEL }],
                    },
                  ],
                }),
              );
            }
            if (url.includes("/api/v1/threads") && url.includes("workspaceId=ws_acme")) {
              return Promise.resolve(
                Response.json({
                  threads: [
                    {
                      id: "tvz_thr_1",
                      runtimeThreadId: threadId,
                      environmentId: "env_acme",
                      workspaceId: "ws_acme",
                      projectId: acmeProjectId,
                      title: "Shared parity thread",
                      sourceKind: "manual",
                      branch: "feat/parity",
                      status: "completed",
                      createdAt: nowIso,
                      updatedAt: nowIso,
                    },
                  ],
                }),
              );
            }
            if (url.includes("/api/v1/threads") && url.includes("workspaceId=ws_beacon")) {
              return Promise.resolve(Response.json({ threads: [] }));
            }
            if (url.endsWith("/api/v1/threads/tvz_thr_1/messages") && init.method === "POST") {
              const raw =
                init.body instanceof Uint8Array
                  ? new TextDecoder().decode(init.body)
                  : typeof init.body === "string"
                    ? init.body
                    : "";
              const parsed = JSON.parse(raw) as { prompt?: string };
              adapterDispatchedPrompts.push(parsed.prompt ?? "");
              return Promise.resolve(
                Response.json({
                  threadId: "tvz_thr_1",
                  messageId,
                  commandId,
                }),
              );
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });

          const adapterConfig: TrevizeApiConfig = {
            baseUrl: TREVIZE_API_URL,
            apiKey: TREVIZE_API_KEY,
          };
          const adapterSession = yield* makeTrevizeCloudSession({ config: adapterConfig }).pipe(
            Effect.provide(adapterHttp),
          );

          // 2. Native fake RPC + HTTP transport serving the same shared fixture
          const nativeDispatchedPrompts: Array<string> = [];
          const nativeRawSession = makeFakeRpcSession({
            [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: () =>
              Stream.fromIterable<OrchestrationV2ShellStreamItem>([
                {
                  kind: "snapshot",
                  snapshot: {
                    schemaVersion: 1,
                    snapshotSequence: 1,
                    projects: sharedProjectShells,
                    threads: [sharedThreadShell],
                    archivedThreads: [],
                  },
                },
                { kind: "synchronized", throughSequence: 1 },
              ]),
            [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: () =>
              Effect.succeed(sharedProjection),
            [WS_METHODS.serverRefreshProviders]: (input?: { readonly cwd?: string }) => {
              if (input?.cwd === cloudProjectWorkspaceRoot(acmeProjectId)) {
                return Effect.succeed({ providers: [acmeProvider] });
              }
              if (input?.cwd === cloudProjectWorkspaceRoot(beaconProjectId)) {
                return Effect.succeed({ providers: [beaconProvider] });
              }
              return Effect.succeed({ providers: [] });
            },
            [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (cmd: {
              readonly type: string;
              readonly text?: string;
            }) =>
              Effect.sync(() => {
                if (cmd.type === "message.dispatch" && cmd.text !== undefined) {
                  nativeDispatchedPrompts.push(cmd.text);
                }
                return { sequence: 1 };
              }),
          });

          const nativeSession = yield* createRoutedCloudSession({
            nativeSession: nativeRawSession,
            advertisement: makeStageDAdvertisement(),
          });

          // Parity 1: Shell snapshot (projects, workspaceRoots, repo identities, threads)
          const [adapterShellItem] = yield* adapterSession.client[
            ORCHESTRATION_V2_WS_METHODS.subscribeShell
          ]({}).pipe(Stream.take(1), Stream.runCollect);
          const [nativeShellItem] = yield* nativeSession.client[
            ORCHESTRATION_V2_WS_METHODS.subscribeShell
          ]({}).pipe(Stream.take(1), Stream.runCollect);

          expect(adapterShellItem?.kind).toBe("snapshot");
          expect(nativeShellItem?.kind).toBe("snapshot");
          if (adapterShellItem?.kind === "snapshot" && nativeShellItem?.kind === "snapshot") {
            expect(nativeShellItem.snapshot.projects).toEqual(adapterShellItem.snapshot.projects);
            expect(
              nativeShellItem.snapshot.threads.map((t) => ({
                id: t.id,
                projectId: t.projectId,
                title: t.title,
                branch: t.branch,
                status: t.status,
                providerInstanceId: t.providerInstanceId,
                modelSelection: t.modelSelection,
              })),
            ).toEqual(
              adapterShellItem.snapshot.threads.map((t) => ({
                id: t.id,
                projectId: t.projectId,
                title: t.title,
                branch: t.branch,
                status: t.status,
                providerInstanceId: t.providerInstanceId,
                modelSelection: t.modelSelection,
              })),
            );
          }

          // Parity 2: Thread projection
          const adapterProj = yield* adapterSession.client[
            ORCHESTRATION_V2_WS_METHODS.getThreadProjection
          ]({ threadId });
          const nativeProj = yield* nativeSession.client[
            ORCHESTRATION_V2_WS_METHODS.getThreadProjection
          ]({ threadId });
          expect({
            id: nativeProj.thread.id,
            projectId: nativeProj.thread.projectId,
            title: nativeProj.thread.title,
            modelSelection: nativeProj.thread.modelSelection,
          }).toEqual({
            id: adapterProj.thread.id,
            projectId: adapterProj.thread.projectId,
            title: adapterProj.thread.title,
            modelSelection: adapterProj.thread.modelSelection,
          });

          // Parity 3: History paging over native HTTP endpoint
          const historyUrls: Array<string> = [];
          const nativeHistoryHttp = layerRemoteHttpClient((input) => {
            const url = String(input);
            historyUrls.push(url);
            if (url.includes(`/api/orchestration/threads/${threadId}/history`)) {
              return Promise.resolve(
                Response.json({
                  snapshotSequence: 5,
                  items: [],
                  messages: [
                    {
                      createdBy: "user",
                      creationSource: "web",
                      id: "msg_hist_1",
                      threadId,
                      runId: null,
                      nodeId: null,
                      role: "user",
                      text: "Earlier message from history",
                      attachments: [],
                      streaming: false,
                      createdAt: nowIso,
                      updatedAt: nowIso,
                    },
                  ],
                  nextCursor: null,
                  hasMoreHistory: false,
                }),
              );
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });
          const nativePrepared: PreparedConnection = {
            environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
            label: TREVIZE_CLOUD_LABEL,
            httpBaseUrl: CLOUD_SERVER_URL,
            socketUrl: "wss://cloud-server.trevize.example.test/ws",
            httpAuthorization: { _tag: "Bearer", token: "native_access_token" },
            target: makeCloudEntry().target,
            descriptor: makeDescriptor(),
          };
          const historyPage = yield* fetchEnvironmentThreadHistoryPage({
            prepared: nativePrepared,
            threadId,
            cursor: "cursor-page-1",
            signer: Option.none(),
          }).pipe(Effect.provide(nativeHistoryHttp));
          expect(historyPage.snapshotSequence).toBe(5);
          expect(historyPage.messages).toHaveLength(1);
          expect(historyPage.messages?.[0]?.text).toBe("Earlier message from history");
          expect(historyPage.hasMoreHistory).toBe(false);
          expect(historyUrls[0]).toContain(
            `${CLOUD_SERVER_URL}/api/orchestration/threads/${threadId}/history`,
          );

          // Parity 4: Per-project provider refresh (isolated per workspace) + empty connection-wide
          const adapterAcmeProviders = yield* adapterSession.client[
            WS_METHODS.serverRefreshProviders
          ]({ cwd: cloudProjectWorkspaceRoot(acmeProjectId) });
          const nativeAcmeProviders = yield* nativeSession.client[
            WS_METHODS.serverRefreshProviders
          ]({ cwd: cloudProjectWorkspaceRoot(acmeProjectId) });
          expect(nativeAcmeProviders.providers.map((p) => p.instanceId)).toEqual(
            adapterAcmeProviders.providers.map((p) => p.instanceId),
          );
          expect(nativeAcmeProviders.providers.map((p) => p.models.map((m) => m.slug))).toEqual(
            adapterAcmeProviders.providers.map((p) => p.models.map((m) => m.slug)),
          );

          const adapterBeaconProviders = yield* adapterSession.client[
            WS_METHODS.serverRefreshProviders
          ]({ cwd: cloudProjectWorkspaceRoot(beaconProjectId) });
          const nativeBeaconProviders = yield* nativeSession.client[
            WS_METHODS.serverRefreshProviders
          ]({ cwd: cloudProjectWorkspaceRoot(beaconProjectId) });
          expect(nativeBeaconProviders.providers.map((p) => p.instanceId)).toEqual(
            adapterBeaconProviders.providers.map((p) => p.instanceId),
          );
          expect(
            (yield* adapterSession.client[WS_METHODS.serverRefreshProviders]({})).providers,
          ).toEqual([]);
          expect(
            (yield* nativeSession.client[WS_METHODS.serverRefreshProviders]({})).providers,
          ).toEqual([]);

          // Parity 5: Dispatch round-trip
          const dispatchInput = {
            type: "message.dispatch" as const,
            createdBy: "user" as const,
            creationSource: "web" as const,
            commandId,
            threadId,
            messageId,
            text: "Ship native routing",
            attachments: [],
            dispatchMode: { type: "start_immediately" as const },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default" as const,
            createdAt: nowIso,
          };
          const adapterDispatch =
            yield* adapterSession.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
              dispatchInput,
            );
          const nativeDispatch =
            yield* nativeSession.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](dispatchInput);
          expect(adapterDispatch.sequence).toBeGreaterThan(0);
          expect(nativeDispatch.sequence).toBeGreaterThan(0);
          expect(adapterDispatchedPrompts).toEqual(["Ship native routing"]);
          expect(nativeDispatchedPrompts).toEqual(["Ship native routing"]);
        }),
      ),
  );
});

describe("decorateConnectionDriverForTrevizeCloud native routing & auth", () => {
  it.effect(
    "connects natively via stock ConnectionDriver using /oauth/token exchange without second sign-in",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { stored, service: credentialStore } = makeInMemoryCredentialStore();
          yield* saveTrevizeApiKey(TREVIZE_API_KEY).pipe(
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );

          const descriptor = makeDescriptor();
          const serverConfig = makeServerConfig(descriptor);
          const oauthPayloads: Array<string> = [];
          const baseConnectEntries: Array<ConnectionCatalogEntry> = [];
          let baseCheckHostCalls = 0;

          const http = layerRemoteHttpClient((input, init = {}) => {
            const url = String(input);
            if (url === `${CLOUD_SERVER_URL}/.well-known/t3/environment`) {
              return Promise.resolve(Response.json(descriptor));
            }
            if (url === `${CLOUD_SERVER_URL}/oauth/token` && init.method === "POST") {
              const raw =
                init.body instanceof Uint8Array
                  ? new TextDecoder().decode(init.body)
                  : typeof init.body === "string"
                    ? init.body
                    : "";
              oauthPayloads.push(raw);
              return Promise.resolve(
                Response.json({
                  access_token: "tvz_native_exchanged_token",
                  issued_token_type: AuthAccessTokenType,
                  token_type: "Bearer",
                  expires_in: 3600,
                  scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
                }),
              );
            }
            if (url.endsWith("/api/v1/workspaces")) {
              return Promise.resolve(
                Response.json({ items: [{ id: "ws_acme", name: "Acme", slug: "acme" }] }),
              );
            }
            if (url.includes("/api/v1/projects?workspaceId=ws_acme")) {
              return Promise.resolve(
                Response.json({
                  projects: [
                    {
                      id: "proj_acme",
                      workspaceId: "ws_acme",
                      name: "Acme Core",
                      repositories: [],
                      createdAt: "2026-10-01T00:00:00.000Z",
                      updatedAt: "2026-10-01T00:00:00.000Z",
                    },
                  ],
                }),
              );
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });

          const baseDriver = ConnectionDriver.ConnectionDriver.of({
            connect: (entry, reportProgress) =>
              Effect.gen(function* () {
                baseConnectEntries.push(entry);
                const cred = stored.get(TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID);
                const token = cred?._tag === "BearerConnectionCredential" ? cred.token : "missing";
                const prepared: PreparedConnection = {
                  environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
                  label: TREVIZE_CLOUD_LABEL,
                  httpBaseUrl: CLOUD_SERVER_URL,
                  socketUrl: "wss://cloud-server.trevize.example.test/ws",
                  httpAuthorization: { _tag: "Bearer", token },
                  target: entry.target,
                  descriptor,
                };
                const session = makeFakeRpcSession(
                  {
                    [WS_METHODS.serverProbe]: () =>
                      Effect.succeed({ serverTime: IsoDateTime.make("2026-10-01T00:00:00.000Z") }),
                  },
                  serverConfig,
                );
                yield* reportProgress({ stage: "opening", prepared });
                yield* reportProgress({ stage: "synchronizing", prepared, session });
                return { prepared, session, refusedRouteIds: [] };
              }),
            preflight: () => Effect.succeed("ready" as const),
            checkHost: () =>
              Effect.sync(() => {
                baseCheckHostCalls += 1;
                return "answered" as const;
              }),
          });

          const driver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => CLOUD_SERVER_URL,
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );

          const entry = makeCloudEntry();
          const lease = yield* driver.connect(entry, () => Effect.void);

          expect(baseConnectEntries).toHaveLength(1);
          expect(lease.prepared.httpBaseUrl).toBe(CLOUD_SERVER_URL);
          expect(lease.prepared.target).toEqual(entry.target);
          expect(lease.prepared.descriptor).toEqual(descriptor);
          expect(lease.prepared.httpAuthorization).toEqual({
            _tag: "Bearer",
            token: "tvz_native_exchanged_token",
          });

          // Verify standard RFC 8693 token exchange reused the existing Trevize key.
          expect(oauthPayloads).toHaveLength(1);
          const exchangedParams = new URLSearchParams(oauthPayloads[0]);
          expect(exchangedParams.get("grant_type")).toBe(AuthTokenExchangeGrantType);
          expect(exchangedParams.get("subject_token")).toBe(TREVIZE_API_KEY);
          expect(exchangedParams.get("subject_token_type")).toBe(AuthAccessTokenType);
          expect(exchangedParams.get("requested_token_type")).toBe(AuthAccessTokenType);

          // Native checkHost delegates to base.checkHost.
          expect(yield* driver.checkHost(lease.prepared)).toBe("answered");
          expect(baseCheckHostCalls).toBe(1);

          // Reconnect reuses the cached exchanged native token without a second /oauth/token call.
          const secondLease = yield* driver.connect(entry, () => Effect.void);
          expect(secondLease.prepared.httpAuthorization).toEqual({
            _tag: "Bearer",
            token: "tvz_native_exchanged_token",
          });
          expect(oauthPayloads).toHaveLength(1);
        }),
      ),
  );

  it.effect(
    "falls back to adapter when cloud server descriptor is unreachable or overridden with 'all'",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { service: credentialStore } = makeInMemoryCredentialStore();
          yield* saveTrevizeApiKey(TREVIZE_API_KEY).pipe(
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );

          let baseConnectCalls = 0;
          const baseDriver = ConnectionDriver.ConnectionDriver.of({
            connect: () =>
              Effect.sync(() => {
                baseConnectCalls += 1;
                throw new Error("should not connect natively");
              }),
            preflight: () => Effect.succeed("ready" as const),
            checkHost: () => Effect.succeed("answered" as const),
          });

          const http = layerRemoteHttpClient((input) => {
            const url = String(input);
            if (url === `${CLOUD_SERVER_URL}/.well-known/t3/environment`) {
              return Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
            }
            if (url.endsWith("/api/v1/workspaces")) {
              return Promise.resolve(Response.json({ items: [] }));
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });

          // 1. Unreachable descriptor -> adapter fallback
          const unreachableDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => CLOUD_SERVER_URL,
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const fallbackLease = yield* unreachableDriver.connect(
            makeCloudEntry(),
            () => Effect.void,
          );
          expect(fallbackLease.prepared.descriptor).toBeUndefined();
          expect(fallbackLease.prepared.httpBaseUrl).toBe(TREVIZE_API_URL);
          expect(baseConnectCalls).toBe(0);

          // 2. Override "all" -> adapter fallback even when descriptor is reachable
          const reachableHttp = layerRemoteHttpClient((input) => {
            const url = String(input);
            if (url === `${CLOUD_SERVER_URL}/.well-known/t3/environment`) {
              return Promise.resolve(Response.json(makeDescriptor()));
            }
            if (url.endsWith("/api/v1/workspaces")) {
              return Promise.resolve(Response.json({ items: [] }));
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });
          const overrideDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => CLOUD_SERVER_URL,
            getAdapterOverrides: () => ["all"],
          }).pipe(
            Effect.provide(reachableHttp),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const overrideLease = yield* overrideDriver.connect(makeCloudEntry(), () => Effect.void);
          expect(overrideLease.prepared.descriptor).toBeUndefined();
          expect(baseConnectCalls).toBe(0);
        }),
      ),
  );

  it.effect(
    "uses native HTTP snapshot loaders only when connected natively and not overridden",
    () =>
      Effect.gen(function* () {
        let shellBaseCalls = 0;
        let threadBaseCalls = 0;
        const baseShell = ShellSnapshotLoader.ShellSnapshotLoader.of({
          load: () =>
            Effect.sync(() => {
              shellBaseCalls += 1;
              return Option.none();
            }),
        });
        const baseThread = ThreadSnapshotLoader.ThreadSnapshotLoader.of({
          load: () =>
            Effect.sync(() => {
              threadBaseCalls += 1;
              return { _tag: "unavailable" as const };
            }),
        });

        const nativePrepared: PreparedConnection = {
          environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
          label: TREVIZE_CLOUD_LABEL,
          httpBaseUrl: CLOUD_SERVER_URL,
          socketUrl: "wss://cloud-server.trevize.example.test/ws",
          httpAuthorization: { _tag: "Bearer", token: "native" },
          target: makeCloudEntry().target,
          descriptor: makeDescriptor(),
        };
        const { descriptor: _unusedDescriptor, ...adapterPrepared } = nativePrepared;

        const defaultShell = decorateShellSnapshotLoaderForTrevizeCloud(baseShell);
        const defaultThread = decorateBoundedThreadSnapshotLoaderForTrevizeCloud(baseThread);
        yield* defaultShell.load(nativePrepared);
        yield* defaultShell.load(adapterPrepared);
        yield* defaultThread.load(nativePrepared, ThreadId.make("rt_thr_1"));
        yield* defaultThread.load(adapterPrepared, ThreadId.make("rt_thr_1"));
        expect(shellBaseCalls).toBe(1);
        expect(threadBaseCalls).toBe(1);

        const overriddenShell = decorateShellSnapshotLoaderForTrevizeCloud(baseShell, {
          getAdapterOverrides: () => ["orchestrationReads"],
        });
        const overriddenThread = decorateBoundedThreadSnapshotLoaderForTrevizeCloud(baseThread, {
          getAdapterOverrides: () => ["orchestrationReads"],
        });
        yield* overriddenShell.load(nativePrepared);
        yield* overriddenThread.load(nativePrepared, ThreadId.make("rt_thr_1"));
        expect(shellBaseCalls).toBe(1);
        expect(threadBaseCalls).toBe(1);
      }),
  );

  it.effect("registers trevize-cloud only when signed in (public builds need no account)", () =>
    Effect.gen(function* () {
      const { service: credentialStore } = makeInMemoryCredentialStore();

      const unsigned = yield* loadTrevizeCloudRegistration({
        baseUrl: TREVIZE_API_URL,
        cloudAdapter: false,
        cloudServerUrl: CLOUD_SERVER_URL,
      }).pipe(
        Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
      );
      expect(Option.isNone(unsigned)).toBe(true);

      yield* saveTrevizeApiKey(TREVIZE_API_KEY).pipe(
        Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
      );
      const signedWithServer = yield* loadTrevizeCloudRegistration({
        baseUrl: TREVIZE_API_URL,
        cloudAdapter: false,
        cloudServerUrl: CLOUD_SERVER_URL,
      }).pipe(
        Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
      );
      expect(Option.isSome(signedWithServer)).toBe(true);
    }),
  );
});
