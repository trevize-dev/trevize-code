import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessTokenType,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTokenExchangeGrantType,
  CommandId,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentAuthorizationError,
  EnvironmentId,
  EventId,
  GitRefName,
  IsoDateTime,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadStreamItem,
  type ServerConfig,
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
import { fetchEnvironmentThreadHistoryPage } from "../state/threadHistoryHttp.ts";
import {
  decorateConnectionDriverForTrevizeCloud,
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
  resolveEffectiveCloudCapabilities,
  resolveEffectiveCloudServerConfig,
  type CloudRpcRouteDecision,
  type CloudServerAdvertisement,
} from "./cloudRouting.ts";
import {
  DEFAULT_TREVIZE_CLOUD_SERVER_URL,
  type TrevizeCloudProjectWorkspaceInfo,
} from "./cloudSession.ts";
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

function makeFakeRpcClient(
  handlers: Record<string, (...args: ReadonlyArray<never>) => unknown>,
): WsRpcProtocolClient {
  return new Proxy(handlers, {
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
}

function makeFakeRpcSession(
  handlers: Record<string, (...args: ReadonlyArray<never>) => unknown>,
  serverConfig: ServerConfig = makeServerConfig(),
): RpcSession {
  const client = makeFakeRpcClient({
    [WS_METHODS.serverGetConfig]: () => Effect.succeed(serverConfig),
    [WS_METHODS.subscribeServerConfig]: () =>
      Stream.succeed({ version: 1 as const, type: "snapshot" as const, config: serverConfig }),
    ...handlers,
  });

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

  it("routes to adapter when capabilities or explicit methods are not advertised", () => {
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

  it("forces adapter routing and suppresses corresponding capability flags when overrides are set", () => {
    const ad = makeStageDAdvertisement();

    expect(isCloudMethodGroupForcedToAdapter("orchestrationWrites", ["orchestrationWrites"])).toBe(
      true,
    );
    expect(isCloudMethodGroupForcedToAdapter("orchestrationReads", ["orchestrationWrites"])).toBe(
      false,
    );
    expect(isCloudMethodGroupForcedToAdapter("pullRequests", ["all"])).toBe(true);

    expect(
      resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
        advertisement: ad,
        adapterOverrides: ["orchestrationWrites"],
      }),
    ).toMatchObject({
      target: "adapter",
      reason: "override-adapter",
      group: "orchestrationWrites",
      isWrite: true,
    });

    expect(
      resolveCloudRpcRoute(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
        advertisement: ad,
        adapterOverrides: ["orchestrationWrites"],
      }),
    ).toMatchObject({
      target: "native",
      reason: "native-advertised",
      group: "orchestrationReads",
    });

    // Capability reporting keeps server-advertised values by default and suppresses overridden groups.
    const untouched = resolveEffectiveCloudServerConfig(ad.serverConfig, []);
    expect(untouched).toBe(ad.serverConfig);

    const suppressedPr = resolveEffectiveCloudCapabilities(STAGE_D_CAPABILITIES, ["pullRequests"]);
    expect(suppressedPr.pullRequests).toBe(false);
    expect(suppressedPr.pullRequestChecks).toBe(false);
    expect(suppressedPr.linkedThreadRefreshes).toBe(false);
    expect(suppressedPr.threadStop).toBe(true);
    expect(suppressedPr.providerWorkspaceSnapshotsOnDemand).toBe(true);

    const suppressedWrites = resolveEffectiveCloudCapabilities(STAGE_D_CAPABILITIES, [
      "orchestrationWrites",
    ]);
    expect(suppressedWrites.threadStop).toBe(false);
    expect(suppressedWrites.threadForceStop).toBe(false);
    expect(suppressedWrites.threadPinning).toBe(false);
    expect(suppressedWrites.pullRequests).toBe(true);
  });
});

describe("createRoutedCloudSession", () => {
  it.effect(
    "routes advertised methods to native and keeps attachments, settings, and diffs on the adapter",
    () =>
      Effect.gen(function* () {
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
          onRouteDecision: (decision) => decisions.push(decision),
        });

        const result = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.pin",
          commandId: CommandId.make("cmd_pin_1"),
          threadId: ThreadId.make("rt_thr_1"),
        });
        expect(result).toEqual({ sequence: 11 });
        expect(nativeDispatchCount).toBe(1);

        // Adapter-only runtime mode limits return empty list cleanly.
        const limits = yield* routed.client[WS_METHODS.serverGetProviderRuntimeModeLimits]({
          instanceId: ProviderInstanceId.make("codex"),
          cwd: TrimmedNonEmptyString.make("/trevize/proj_1"),
        });
        expect(limits).toEqual({ limits: [] });

        // Adapter-only attachments, settings, and diffs fail cleanly without hitting native.
        const uploadExit = yield* Effect.exit(
          routed.client[WS_METHODS.attachmentsCreateUploadUrl]({
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 128,
          }),
        );
        expect(Exit.isFailure(uploadExit)).toBe(true);

        const settingsExit = yield* Effect.exit(routed.client[WS_METHODS.serverGetSettings]({}));
        expect(Exit.isFailure(settingsExit)).toBe(true);

        const diffExit = yield* Effect.exit(
          routed.client[ORCHESTRATION_V2_WS_METHODS.getTurnDiff]({
            threadId: ThreadId.make("rt_thr_1"),
            fromTurnCount: 0,
            toTurnCount: 1,
          }),
        );
        expect(Exit.isFailure(diffExit)).toBe(true);

        expect(decisions.map((entry) => `${entry.method}:${entry.target}:${entry.reason}`)).toEqual(
          [
            `${ORCHESTRATION_V2_WS_METHODS.dispatchCommand}:native:native-advertised`,
            `${WS_METHODS.serverGetProviderRuntimeModeLimits}:adapter:adapter-only`,
            `${WS_METHODS.attachmentsCreateUploadUrl}:adapter:adapter-only`,
            `${WS_METHODS.serverGetSettings}:adapter:adapter-only`,
            `${ORCHESTRATION_V2_WS_METHODS.getTurnDiff}:adapter:adapter-only`,
          ],
        );
      }),
  );

  it.effect(
    "enforces single-writer dispatch and suppresses capabilities when an override forces adapter",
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

        const adapterClient = makeFakeRpcClient({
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
          adapterClient,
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

        // Capability flags for the overridden group are suppressed on every config surface.
        const initial = yield* routed.initialConfig;
        expect(initial.environment.capabilities.threadStop).toBe(false);
        expect(initial.environment.capabilities.pullRequests).toBe(true);

        const rpcConfig = yield* routed.client[WS_METHODS.serverGetConfig]({});
        expect(rpcConfig.environment.capabilities.threadStop).toBe(false);

        const [configEvent] = yield* routed
          .subscribeServerConfig({})
          .pipe(Stream.take(1), Stream.runCollect);
        expect(configEvent?.type).toBe("snapshot");
        if (configEvent?.type === "snapshot") {
          expect(configEvent.config.environment.capabilities.threadStop).toBe(false);
        }
      }),
  );

  it.effect("routes unadvertised methods to the adapter client", () =>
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
      const adapterClient = makeFakeRpcClient({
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
        adapterClient,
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

      const firstShell = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(
        Stream.runCollect,
      );
      const firstShellSeqs = firstShell
        .filter((item) => item.kind === "thread.updated")
        .map((item) => item.sequence);
      expect(firstShellSeqs).toEqual([1, 2]);

      const resumedShell = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
        afterSequence: firstShellSeqs.at(-1)!,
      }).pipe(Stream.runCollect);
      const resumedShellSeqs = resumedShell
        .filter((item) => item.kind === "thread.updated")
        .map((item) => item.sequence);
      expect([...firstShellSeqs, ...resumedShellSeqs]).toEqual([1, 2, 3]);
      expect(shellCursors).toEqual([undefined, 2]);

      const firstThread = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: ThreadId.make("rt_thr_1"),
      }).pipe(Stream.runCollect);
      const firstThreadSeqs = firstThread
        .filter((item) => item.kind === "event")
        .map((item) => item.sequence);
      expect(firstThreadSeqs).toEqual([1, 2]);

      const resumedThread = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: ThreadId.make("rt_thr_1"),
        afterSequence: firstThreadSeqs.at(-1)!,
      }).pipe(Stream.runCollect);
      const resumedThreadSeqs = resumedThread
        .filter((item) => item.kind === "event")
        .map((item) => item.sequence);
      expect([...firstThreadSeqs, ...resumedThreadSeqs]).toEqual([1, 2, 3]);
      expect(threadCursors).toEqual([undefined, 2]);
    }),
  );

  it.effect(
    "evicts revoked workspace state on the native path while preserving healthy workspaces",
    () =>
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

        const shellItems = yield* routed.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell](
          {},
        ).pipe(Stream.runCollect);
        expect(shellItems.map((item) => item.kind)).toEqual(["project.removed", "thread.removed"]);
        const afterShell = yield* SubscriptionRef.get(projectWorkspacesRef);
        expect(afterShell.has(beaconProjectId)).toBe(false);
        expect(afterShell.has(acmeProjectId)).toBe(true);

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

  it.effect("reads thread history pages directly from the native HTTP endpoint", () =>
    Effect.gen(function* () {
      const nowIso = IsoDateTime.make("2026-10-01T00:00:00.000Z");
      const threadId = ThreadId.make("rt_thr_1");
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
    }),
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
            getAdapterOverrides: () => ["pullRequests"],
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
          expect(lease.prepared.descriptor?.capabilities.pullRequests).toBe(false);
          expect(lease.prepared.descriptor?.capabilities.threadStop).toBe(true);
          expect(lease.prepared.httpAuthorization).toEqual({
            _tag: "Bearer",
            token: "tvz_native_exchanged_token",
          });

          expect(oauthPayloads).toHaveLength(1);
          const exchangedParams = new URLSearchParams(oauthPayloads[0]);
          expect(exchangedParams.get("grant_type")).toBe(AuthTokenExchangeGrantType);
          expect(exchangedParams.get("subject_token")).toBe(TREVIZE_API_KEY);
          expect(exchangedParams.get("subject_token_type")).toBe(AuthAccessTokenType);
          expect(exchangedParams.get("requested_token_type")).toBe(AuthAccessTokenType);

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
    "connects natively using DEFAULT_TREVIZE_CLOUD_SERVER_URL when getCloudServerUrl is omitted or unset",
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
          const requestedUrls: Array<string> = [];

          const http = layerRemoteHttpClient((input, init = {}) => {
            const url = String(input);
            requestedUrls.push(url);
            if (url === `${DEFAULT_TREVIZE_CLOUD_SERVER_URL}/.well-known/t3/environment`) {
              return Promise.resolve(Response.json(descriptor));
            }
            if (
              url === `${DEFAULT_TREVIZE_CLOUD_SERVER_URL}/oauth/token` &&
              init.method === "POST"
            ) {
              return Promise.resolve(
                Response.json({
                  access_token: "tvz_default_url_token",
                  issued_token_type: AuthAccessTokenType,
                  token_type: "Bearer",
                  expires_in: 3600,
                  scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
                }),
              );
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });

          const baseDriver = ConnectionDriver.ConnectionDriver.of({
            connect: (entry) =>
              Effect.sync(() => {
                const profile = Option.getOrUndefined(entry.profile);
                const httpBaseUrl =
                  profile?._tag === "BearerConnectionProfile"
                    ? profile.httpBaseUrl
                    : DEFAULT_TREVIZE_CLOUD_SERVER_URL;
                const cred = stored.get(TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID);
                const token = cred?._tag === "BearerConnectionCredential" ? cred.token : "missing";
                const prepared: PreparedConnection = {
                  environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
                  label: TREVIZE_CLOUD_LABEL,
                  httpBaseUrl,
                  socketUrl: `${httpBaseUrl.replace(/^https/u, "wss")}/ws`,
                  httpAuthorization: { _tag: "Bearer", token },
                  target: entry.target,
                  descriptor,
                };
                return {
                  prepared,
                  session: makeFakeRpcSession({}, serverConfig),
                  refusedRouteIds: [],
                };
              }),
            preflight: () => Effect.succeed("ready" as const),
            checkHost: () => Effect.succeed("answered" as const),
          });

          // 1. No options at all -> falls back to DEFAULT_TREVIZE_CLOUD_SERVER_URL.
          const defaultDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const defaultLease = yield* defaultDriver.connect(makeCloudEntry(), () => Effect.void);
          expect(defaultLease.prepared.httpBaseUrl).toBe(DEFAULT_TREVIZE_CLOUD_SERVER_URL);

          // 2. getCloudServerUrl returning null (unset) -> also uses DEFAULT_TREVIZE_CLOUD_SERVER_URL.
          const unsetDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => null,
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const unsetLease = yield* unsetDriver.connect(makeCloudEntry(), () => Effect.void);
          expect(unsetLease.prepared.httpBaseUrl).toBe(DEFAULT_TREVIZE_CLOUD_SERVER_URL);
          expect(requestedUrls).toContain(
            `${DEFAULT_TREVIZE_CLOUD_SERVER_URL}/.well-known/t3/environment`,
          );
        }),
      ),
  );

  it.effect(
    "returns user-actionable configuration errors for cleared/invalid URLs and transient errors when unreachable",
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

          let nonCloudConnectCalls = 0;
          const baseDriver = ConnectionDriver.ConnectionDriver.of({
            connect: (entry) =>
              Effect.sync(() => {
                nonCloudConnectCalls += 1;
                const prepared: PreparedConnection = {
                  environmentId: entry.target.environmentId,
                  label: entry.target.label,
                  httpBaseUrl: "https://other.example.test",
                  socketUrl: "wss://other.example.test/ws",
                  httpAuthorization: { _tag: "Bearer", token: "other" },
                  target: entry.target,
                };
                return { prepared, session: makeFakeRpcSession({}), refusedRouteIds: [] };
              }),
            preflight: () => Effect.succeed("ready" as const),
            checkHost: () => Effect.succeed("answered" as const),
          });

          const http = layerRemoteHttpClient(() =>
            Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 })),
          );

          // 1. Explicitly cleared URL ("") -> actionable ConnectionBlockedError(configuration)
          const clearedUrlDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => "   ",
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const clearedExit = yield* Effect.exit(
            clearedUrlDriver.connect(makeCloudEntry(), () => Effect.void),
          );
          expect(Exit.isFailure(clearedExit)).toBe(true);
          if (Exit.isFailure(clearedExit)) {
            const err = Cause.findErrorOption(clearedExit.cause);
            expect(Option.isSome(err)).toBe(true);
            if (Option.isSome(err)) {
              expect(err.value._tag).toBe("ConnectionBlockedError");
              expect(err.value.reason).toBe("configuration");
              expect(err.value.detail).toContain("empty");
              expect(err.value.detail).toContain("http:// or https://");
            }
          }

          // 2. Invalid URL -> actionable ConnectionBlockedError(configuration) quoting the bad URL
          const invalidUrlDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => "ftp://bad.example.test",
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const invalidExit = yield* Effect.exit(
            invalidUrlDriver.connect(makeCloudEntry(), () => Effect.void),
          );
          expect(Exit.isFailure(invalidExit)).toBe(true);
          if (Exit.isFailure(invalidExit)) {
            const err = Cause.findErrorOption(invalidExit.cause);
            expect(Option.isSome(err)).toBe(true);
            if (Option.isSome(err)) {
              expect(err.value._tag).toBe("ConnectionBlockedError");
              expect(err.value.reason).toBe("configuration");
              expect(err.value.detail).toContain("ftp://bad.example.test");
              expect(err.value.detail).toContain("http:// or https://");
            }
          }

          // 3. Unreachable descriptor -> ConnectionTransientError
          const unreachableDriver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver, {
            getCloudServerUrl: () => CLOUD_SERVER_URL,
          }).pipe(
            Effect.provide(http),
            Effect.provideService(
              ConnectionCredentialStore.ConnectionCredentialStore,
              credentialStore,
            ),
          );
          const unreachableExit = yield* Effect.exit(
            unreachableDriver.connect(makeCloudEntry(), () => Effect.void),
          );
          expect(Exit.isFailure(unreachableExit)).toBe(true);
          if (Exit.isFailure(unreachableExit)) {
            const err = Cause.findErrorOption(unreachableExit.cause);
            expect(Option.isSome(err)).toBe(true);
            if (Option.isSome(err)) {
              expect(err.value._tag).toBe("ConnectionTransientError");
            }
          }

          // 4. Non-cloud environments pass straight through to baseDriver.
          const otherEntry: ConnectionCatalogEntry = {
            target: new BearerConnectionTarget({
              environmentId: EnvironmentId.make("env_other"),
              label: "Other Remote",
              connectionId: "other:conn",
            }),
            profile: Option.none(),
            enabled: true,
          };
          yield* unreachableDriver.connect(otherEntry, () => Effect.void);
          expect(nonCloudConnectCalls).toBe(1);
        }),
      ),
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
