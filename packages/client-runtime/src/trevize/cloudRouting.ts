import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  WS_METHODS,
  WsRpcGroup,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2ShellStreamItem,
  type ProviderRuntimeModeLimitsResult,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { ConnectionAttemptError } from "../connection/model.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { parseCloudProjectIdFromWorkspaceRoot } from "./cloudProjection.ts";
import type { TrevizeCloudProjectWorkspaceInfo } from "./cloudSession.ts";
import { isWorkspaceAccessRevokedError } from "./workspaceIsolation.ts";

/**
 * Explicit RPC method groups for routing `trevize-cloud` operations between
 * the native T3 cloud server and the client-side adapter.
 */
export const CLOUD_RPC_METHOD_GROUPS = [
  "core",
  "providers",
  "orchestrationReads",
  "orchestrationWrites",
  "worktreeSetup",
  "terminal",
  "projectFiles",
  "gitVcs",
  "pullRequests",
  "attachments",
  "settings",
  "diffs",
] as const;

export const CloudRpcMethodGroup = Schema.Literals(CLOUD_RPC_METHOD_GROUPS);
export type CloudRpcMethodGroup = typeof CloudRpcMethodGroup.Type;

/**
 * Runtime rollback override values stored in `TrevizeClientSettings.cloudAdapterOverrides`.
 * Naming a method group forces that group to the adapter; `"all"` forces the entire
 * `trevize-cloud` session to the adapter without opening the native transport.
 */
const CLOUD_RPC_ADAPTER_OVERRIDE_VALUES = ["all", ...CLOUD_RPC_METHOD_GROUPS] as const;
export const CloudRpcAdapterOverride = Schema.Literals(CLOUD_RPC_ADAPTER_OVERRIDE_VALUES);
export type CloudRpcAdapterOverride = typeof CloudRpcAdapterOverride.Type;

export type CloudRpcRouteTarget = "native" | "adapter";

export type CloudRpcRouteReason =
  | "native-advertised"
  | "override-adapter"
  | "not-advertised"
  | "no-native-session"
  | "adapter-only"
  | "unlisted-method";

/**
 * Server capability & config advertisement read from the native cloud server's
 * `/.well-known/t3/environment` descriptor and initial `ServerConfig`.
 */
export interface CloudServerAdvertisement {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly serverConfig: ServerConfig;
  /** Optional explicit set of RPC method names advertised by the server. */
  readonly supportedMethods?: ReadonlySet<string>;
}

export interface CloudRpcRouteEntry {
  readonly method: string;
  readonly group: CloudRpcMethodGroup;
  readonly kind: "unary" | "stream";
  readonly isWrite: boolean;
  /** True when the native cloud server implements this method at parity. */
  readonly nativeParity: boolean;
  /** Checks server-advertised descriptor/config capabilities (never guesses). */
  readonly isAdvertised: (ad: CloudServerAdvertisement) => boolean;
}

const isProtocolCompatible = (ad: CloudServerAdvertisement): boolean =>
  ad.descriptor.orchestrationProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION;

const hasNativeCommands = (ad: CloudServerAdvertisement): boolean =>
  isProtocolCompatible(ad) && ad.descriptor.capabilities.threadStop === true;

const hasNativePullRequests = (ad: CloudServerAdvertisement): boolean =>
  isProtocolCompatible(ad) && ad.descriptor.capabilities.pullRequests === true;

const PULL_REQUEST_WRITE_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.pullRequestsSetFilesViewed,
  WS_METHODS.pullRequestsRunAction,
  WS_METHODS.pullRequestsUpdate,
  WS_METHODS.pullRequestsComment,
  WS_METHODS.pullRequestsUpdateComment,
  WS_METHODS.pullRequestsSubmitReview,
  WS_METHODS.pullRequestsReplyToThread,
  WS_METHODS.pullRequestsSetThreadResolution,
  WS_METHODS.pullRequestsSetReaction,
  WS_METHODS.pullRequestsRequestReviewers,
  WS_METHODS.pullRequestsSetLabels,
  WS_METHODS.pullRequestsGenerateReviewGuide,
]);

const PULL_REQUEST_STREAM_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.pullRequestsSubscribeRefreshes,
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
]);

const PULL_REQUEST_ROUTING_ENTRIES: ReadonlyArray<CloudRpcRouteEntry> = Object.entries(WS_METHODS)
  .filter(([key]) => key.startsWith("pullRequests"))
  .map(([, method]): CloudRpcRouteEntry => ({
    method,
    group: "pullRequests",
    kind: PULL_REQUEST_STREAM_METHODS.has(method) ? "stream" : "unary",
    isWrite: PULL_REQUEST_WRITE_METHODS.has(method),
    nativeParity: true,
    isAdvertised:
      method === WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes
        ? (ad) =>
            hasNativePullRequests(ad) && ad.descriptor.capabilities.linkedThreadRefreshes === true
        : hasNativePullRequests,
  }));

/**
 * Explicit, typed routing table for every `trevize-cloud` RPC method.
 * Each method has one authoritative owner at any instant: native when
 * advertised and not overridden, otherwise adapter.
 */
export const CLOUD_RPC_ROUTING_ENTRIES: ReadonlyArray<CloudRpcRouteEntry> = [
  // Core environment config & health
  {
    method: WS_METHODS.serverProbe,
    group: "core",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.connectionProbe === true,
  },
  {
    method: WS_METHODS.serverGetConfig,
    group: "core",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: isProtocolCompatible,
  },
  {
    method: WS_METHODS.subscribeServerConfig,
    group: "core",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: isProtocolCompatible,
  },

  // Per-project provider resolution
  {
    method: WS_METHODS.serverRefreshProviders,
    group: "providers",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) &&
      ad.descriptor.capabilities.providerWorkspaceSnapshotsOnDemand === true,
  },

  // Orchestration V2 reads & live subscriptions
  {
    method: ORCHESTRATION_V2_WS_METHODS.subscribeShell,
    group: "orchestrationReads",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.shellResumeCompletionMarker === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
    group: "orchestrationReads",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.threadSnapshotPagination === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
    group: "orchestrationReads",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.threadSnapshotPagination === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
    group: "orchestrationReads",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) => isProtocolCompatible(ad) && ad.serverConfig.threadLinkMetadata === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
    group: "orchestrationReads",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.threadSnapshotPagination === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getTurnItem,
    group: "orchestrationReads",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.threadSnapshotPagination === true,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.subscribeThread,
    group: "orchestrationReads",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.serverConfig.threadResumeCompletionMarker === true,
  },

  // Orchestration & project write commands
  {
    method: ORCHESTRATION_V2_WS_METHODS.launchThread,
    group: "orchestrationWrites",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    group: "orchestrationWrites",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.forceStopThread,
    group: "orchestrationWrites",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.threadForceStop === true,
  },
  {
    method: WS_METHODS.projectsMutate,
    group: "orchestrationWrites",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: (ad) =>
      hasNativeCommands(ad) && ad.descriptor.capabilities.repositoryIdentity === true,
  },

  // Sandbox wake progress stream
  {
    method: WS_METHODS.subscribeWorktreeSetup,
    group: "worktreeSetup",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },

  // Sandbox-proxied terminal operations
  {
    method: WS_METHODS.terminalOpen,
    group: "terminal",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalAttach,
    group: "terminal",
    kind: "stream",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalObserve,
    group: "terminal",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalWrite,
    group: "terminal",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalResize,
    group: "terminal",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalClear,
    group: "terminal",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.terminalClose,
    group: "terminal",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },

  // Sandbox-proxied project file reads & search
  {
    method: WS_METHODS.projectsReadFile,
    group: "projectFiles",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.projectsListEntries,
    group: "projectFiles",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.projectsSearchContents,
    group: "projectFiles",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.projectsSearchEntries,
    group: "projectFiles",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },

  // Sandbox-proxied git & VCS operations
  {
    method: WS_METHODS.gitRunStackedAction,
    group: "gitVcs",
    kind: "stream",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.gitResolvePullRequest,
    group: "gitVcs",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.gitPreparePullRequestThread,
    group: "gitVcs",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsRefreshStatus,
    group: "gitVcs",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsListRefs,
    group: "gitVcs",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsPull,
    group: "gitVcs",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsCreateRef,
    group: "gitVcs",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsSwitchRef,
    group: "gitVcs",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsInit,
    group: "gitVcs",
    kind: "unary",
    isWrite: true,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.vcsRefreshBranch,
    group: "gitVcs",
    kind: "unary",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.subscribeVcsStatus,
    group: "gitVcs",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },
  {
    method: WS_METHODS.subscribeVcsBranch,
    group: "gitVcs",
    kind: "stream",
    isWrite: false,
    nativeParity: true,
    isAdvertised: hasNativeCommands,
  },

  // Pull requests (all 35 RPCs; merge is policy-gated server-side)
  ...PULL_REQUEST_ROUTING_ENTRIES,

  // Adapter-only: attachment uploads (native only if server explicitly advertises attachmentUploads)
  {
    method: WS_METHODS.attachmentsCreateUploadUrl,
    group: "attachments",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.attachmentUploads === true,
  },
  {
    method: WS_METHODS.attachmentsDelete,
    group: "attachments",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.attachmentUploads === true,
  },
  {
    method: WS_METHODS.assetsCreateUrl,
    group: "attachments",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.attachmentUploads === true,
  },
  {
    method: WS_METHODS.assetsPersistChatAttachments,
    group: "attachments",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: (ad) =>
      isProtocolCompatible(ad) && ad.descriptor.capabilities.attachmentUploads === true,
  },

  // Adapter-only: server settings, keybindings & runtime mode limits
  {
    method: WS_METHODS.serverGetSettings,
    group: "settings",
    kind: "unary",
    isWrite: false,
    nativeParity: false,
    isAdvertised: () => false,
  },
  {
    method: WS_METHODS.serverUpdateSettings,
    group: "settings",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: () => false,
  },
  {
    method: WS_METHODS.serverUpsertKeybinding,
    group: "settings",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: () => false,
  },
  {
    method: WS_METHODS.serverRemoveKeybinding,
    group: "settings",
    kind: "unary",
    isWrite: true,
    nativeParity: false,
    isAdvertised: () => false,
  },
  {
    method: WS_METHODS.serverGetProviderRuntimeModeLimits,
    group: "settings",
    kind: "unary",
    isWrite: false,
    nativeParity: false,
    isAdvertised: () => false,
  },

  // Adapter-only: turn & full-thread checkpoint diffs
  {
    method: ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
    group: "diffs",
    kind: "unary",
    isWrite: false,
    nativeParity: false,
    isAdvertised: () => false,
  },
  {
    method: ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
    group: "diffs",
    kind: "unary",
    isWrite: false,
    nativeParity: false,
    isAdvertised: () => false,
  },
];

export const CLOUD_RPC_ROUTING_TABLE: ReadonlyMap<string, CloudRpcRouteEntry> = new Map(
  CLOUD_RPC_ROUTING_ENTRIES.map((entry) => [entry.method, entry]),
);

export interface CloudRpcRouteContext {
  readonly advertisement: CloudServerAdvertisement | null;
  readonly adapterOverrides?: ReadonlyArray<CloudRpcAdapterOverride>;
}

export interface CloudRpcRouteDecision {
  readonly method: string;
  readonly group: CloudRpcMethodGroup | null;
  readonly target: CloudRpcRouteTarget;
  readonly reason: CloudRpcRouteReason;
  readonly isWrite: boolean;
}

/** True when the runtime rollback override forces `group` onto the adapter. */
export function isCloudMethodGroupForcedToAdapter(
  group: CloudRpcMethodGroup,
  overrides: ReadonlyArray<CloudRpcAdapterOverride> | undefined,
): boolean {
  if (overrides === undefined || overrides.length === 0) return false;
  return overrides.includes("all") || overrides.includes(group);
}

/**
 * Resolves the single authoritative route (`"native"` or `"adapter"`) for an
 * RPC method based strictly on server capability/method advertisement and
 * runtime rollback overrides.
 */
export function resolveCloudRpcRoute(
  method: string,
  context: CloudRpcRouteContext,
): CloudRpcRouteDecision {
  const entry = CLOUD_RPC_ROUTING_TABLE.get(method);
  if (entry === undefined) {
    return {
      method,
      group: null,
      target: "adapter",
      reason: "unlisted-method",
      isWrite: false,
    };
  }
  if (context.advertisement === null) {
    return {
      method,
      group: entry.group,
      target: "adapter",
      reason: "no-native-session",
      isWrite: entry.isWrite,
    };
  }
  if (isCloudMethodGroupForcedToAdapter(entry.group, context.adapterOverrides)) {
    return {
      method,
      group: entry.group,
      target: "adapter",
      reason: "override-adapter",
      isWrite: entry.isWrite,
    };
  }
  if (!isProtocolCompatible(context.advertisement)) {
    return {
      method,
      group: entry.group,
      target: "adapter",
      reason: "not-advertised",
      isWrite: entry.isWrite,
    };
  }
  if (
    context.advertisement.supportedMethods !== undefined &&
    !context.advertisement.supportedMethods.has(method)
  ) {
    return {
      method,
      group: entry.group,
      target: "adapter",
      reason: "not-advertised",
      isWrite: entry.isWrite,
    };
  }
  if (entry.isAdvertised(context.advertisement)) {
    return {
      method,
      group: entry.group,
      target: "native",
      reason: "native-advertised",
      isWrite: entry.isWrite,
    };
  }
  return {
    method,
    group: entry.group,
    target: "adapter",
    reason: entry.nativeParity ? "not-advertised" : "adapter-only",
    isWrite: entry.isWrite,
  };
}

/**
 * True when HTTP orchestration snapshot reads (`/api/orchestration/shell`,
 * `/api/orchestration/threads/:id/bounded`) should hit the native cloud server.
 */
export function shouldUseNativeCloudHttpReads(input: {
  readonly descriptor: ExecutionEnvironmentDescriptor | undefined;
  readonly adapterOverrides?: ReadonlyArray<CloudRpcAdapterOverride>;
}): boolean {
  if (input.descriptor === undefined) return false;
  if (input.descriptor.orchestrationProtocolVersion !== ORCHESTRATION_PROTOCOL_VERSION) {
    return false;
  }
  return !isCloudMethodGroupForcedToAdapter("orchestrationReads", input.adapterOverrides);
}

/**
 * Builds an explicit error for RPC methods handled by the lightweight
 * adapter-only fallback (attachments, settings/keybindings, diffs, and
 * unrecognized methods).
 */
function makeCloudAdapterUnsupportedError(method: string): RpcClientError.RpcClientError {
  return new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message:
        method === WS_METHODS.attachmentsCreateUploadUrl ||
        method === WS_METHODS.attachmentsDelete ||
        method === WS_METHODS.assetsCreateUrl ||
        method === WS_METHODS.assetsPersistChatAttachments
          ? "Attachments are not supported in Trevize Cloud threads yet. Remove them to send."
          : `Trevize Cloud does not support RPC method "${method}".`,
      cause: undefined,
    }),
  });
}

const NO_RUNTIME_MODE_LIMITS: ProviderRuntimeModeLimitsResult = { limits: [] };

const LIGHTWEIGHT_ADAPTER_ONLY_GROUPS: ReadonlySet<CloudRpcMethodGroup> = new Set([
  "attachments",
  "settings",
  "diffs",
]);

function isLightweightAdapterMethod(method: string): boolean {
  const entry = CLOUD_RPC_ROUTING_TABLE.get(method);
  if (entry === undefined) return true;
  return LIGHTWEIGHT_ADAPTER_ONLY_GROUPS.has(entry.group);
}

/**
 * Lightweight fallback client for methods that remain adapter-only (attachments,
 * settings/keybindings, turn/thread diffs, and runtime mode limits). Requires
 * no background polling or Trevize REST session state.
 */
function makeCloudAdapterOnlyClient(): WsRpcProtocolClient {
  const handlers: Record<string, (...args: ReadonlyArray<never>) => unknown> = {
    [WS_METHODS.serverGetProviderRuntimeModeLimits]: () => Effect.succeed(NO_RUNTIME_MODE_LIMITS),
  };
  return new Proxy(handlers, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      if (Object.hasOwn(target, prop)) {
        return target[prop];
      }
      const rpc = WsRpcGroup.requests.get(prop);
      const isStream = rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
      return isStream
        ? () => Stream.fail(makeCloudAdapterUnsupportedError(prop))
        : () => Effect.fail(makeCloudAdapterUnsupportedError(prop));
    },
  }) as unknown as WsRpcProtocolClient;
}

function mapConnectionAttemptToRpcError(
  error: ConnectionAttemptError,
): EnvironmentAuthorizationError | RpcClientError.RpcClientError {
  if (
    error._tag === "ConnectionBlockedError" &&
    (error.reason === "authentication" || error.reason === "permission")
  ) {
    return new EnvironmentAuthorizationError({
      message: error.detail,
      requiredScope: AuthOrchestrationReadScope,
    });
  }
  return new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message: error.detail,
      cause: error,
    }),
  });
}

type CloudRoutedRpcError =
  | Rpc.ErrorExit<RpcGroup.Rpcs<typeof WsRpcGroup>>
  | RpcClientError.RpcClientError;

function isRpcEffect(value: unknown): value is Effect.Effect<unknown, CloudRoutedRpcError> {
  return Effect.isEffect(value);
}

function isRpcStream(value: unknown): value is Stream.Stream<unknown, CloudRoutedRpcError> {
  return Stream.isStream(value);
}

function invokeClientUnary(
  rpcClient: WsRpcProtocolClient,
  method: string,
  args: ReadonlyArray<unknown>,
): Effect.Effect<unknown, CloudRoutedRpcError> {
  const fn = Reflect.get(rpcClient, method);
  if (typeof fn !== "function") {
    return Effect.fail(makeCloudAdapterUnsupportedError(method));
  }
  const result: unknown = Reflect.apply(fn, rpcClient, [...args]);
  return isRpcEffect(result) ? result : Effect.fail(makeCloudAdapterUnsupportedError(method));
}

function invokeClientStream(
  rpcClient: WsRpcProtocolClient,
  method: string,
  args: ReadonlyArray<unknown>,
): Stream.Stream<unknown, CloudRoutedRpcError> {
  const fn = Reflect.get(rpcClient, method);
  if (typeof fn !== "function") {
    return Stream.fail(makeCloudAdapterUnsupportedError(method));
  }
  const result: unknown = Reflect.apply(fn, rpcClient, [...args]);
  return isRpcStream(result) ? result : Stream.fail(makeCloudAdapterUnsupportedError(method));
}

function extractRefreshProvidersCwd(args: ReadonlyArray<unknown>): string | null {
  const first = args[0];
  if (typeof first !== "object" || first === null || Array.isArray(first)) {
    return null;
  }
  const cwd = Reflect.get(first, "cwd");
  return typeof cwd === "string" ? cwd : null;
}

function isShellStreamItem(value: unknown): value is OrchestrationV2ShellStreamItem {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "kind") === "string"
  );
}

export interface RoutedCloudSessionOptions {
  readonly nativeSession: RpcSession;
  readonly advertisement: CloudServerAdvertisement;
  readonly adapterOverrides?: ReadonlyArray<CloudRpcAdapterOverride>;
  /**
   * Lazy factory for the fallback adapter session. Invoked at most once, and
   * only when a method outside the lightweight adapter-only set routes to
   * `"adapter"` (e.g., via runtime override or unadvertised capability).
   */
  readonly getAdapterSession?: () => Effect.Effect<RpcSession, ConnectionAttemptError>;
  /**
   * Optional workspace ownership ref kept synchronized and evicted on native
   * `project.removed` / snapshot pruning / `EnvironmentAuthorizationError`.
   */
  readonly projectWorkspacesRef?: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ProjectId, TrevizeCloudProjectWorkspaceInfo>
  >;
  /** Optional non-blocking sync callback invoked when a new project appears in the native shell. */
  readonly syncProjectWorkspaces?: () => Effect.Effect<void>;
  /** Optional observer called on every RPC route decision (for diagnostics & tests). */
  readonly onRouteDecision?: (decision: CloudRpcRouteDecision) => void;
}

/**
 * Composes a native T3 `RpcSession` with a lazy adapter fallback behind
 * `CLOUD_RPC_ROUTING_TABLE`. Each RPC method dispatches to exactly ONE
 * authoritative target (`native` or `adapter`) — never both.
 */
export const createRoutedCloudSession = Effect.fn("clientRuntime.trevize.createRoutedCloudSession")(
  function* (options: RoutedCloudSessionOptions) {
    const routeContext: CloudRpcRouteContext = {
      advertisement: options.advertisement,
      ...(options.adapterOverrides !== undefined
        ? { adapterOverrides: options.adapterOverrides }
        : {}),
    };

    const adapterOnlyClient = makeCloudAdapterOnlyClient();
    const cachedAdapterRef = yield* Ref.make<Option.Option<RpcSession>>(Option.none());
    const adapterGate = yield* Semaphore.make(1);

    const loadAdapterSession: Effect.Effect<RpcSession, ConnectionAttemptError> =
      adapterGate.withPermits(1)(
        Effect.gen(function* () {
          const cached = yield* Ref.get(cachedAdapterRef);
          if (Option.isSome(cached)) {
            return cached.value;
          }
          if (options.getAdapterSession === undefined) {
            return {
              client: adapterOnlyClient,
              initialConfig: options.nativeSession.initialConfig,
              subscribeServerConfig: options.nativeSession.subscribeServerConfig,
              ready: Effect.void,
              probe: options.nativeSession.probe,
              inboundFrames: options.nativeSession.inboundFrames,
              awaitingReply: options.nativeSession.awaitingReply,
              closed: options.nativeSession.closed,
            } satisfies RpcSession;
          }
          const session = yield* options.getAdapterSession();
          yield* Ref.set(cachedAdapterRef, Option.some(session));
          return session;
        }),
      );

    const evictProjectFromWorkspaces = (projectId: ProjectId) =>
      options.projectWorkspacesRef === undefined
        ? Effect.void
        : SubscriptionRef.update(options.projectWorkspacesRef, (existing) => {
            if (!existing.has(projectId)) return existing;
            const next = new Map(existing);
            next.delete(projectId);
            return next;
          });

    const handleNativeShellItem = (item: unknown): Effect.Effect<void> => {
      const projectWorkspacesRef = options.projectWorkspacesRef;
      if (projectWorkspacesRef === undefined || !isShellStreamItem(item)) {
        return Effect.void;
      }
      if (item.kind === "project.removed") {
        return evictProjectFromWorkspaces(item.projectId);
      }
      if (item.kind === "snapshot") {
        const liveIds = new Set(item.snapshot.projects.map((project) => project.id));
        return Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(projectWorkspacesRef);
          let hasStale = false;
          for (const id of current.keys()) {
            if (!liveIds.has(id)) {
              hasStale = true;
              break;
            }
          }
          if (hasStale) {
            yield* SubscriptionRef.update(projectWorkspacesRef, (existing) => {
              const next = new Map<ProjectId, TrevizeCloudProjectWorkspaceInfo>();
              for (const [id, info] of existing) {
                if (liveIds.has(id)) next.set(id, info);
              }
              return next;
            });
          }
          if (options.syncProjectWorkspaces !== undefined) {
            const updated = yield* SubscriptionRef.get(projectWorkspacesRef);
            const hasUnknown = item.snapshot.projects.some((project) => !updated.has(project.id));
            if (hasUnknown) {
              yield* options.syncProjectWorkspaces().pipe(Effect.ignore);
            }
          }
        });
      }
      if (item.kind === "project.updated" && options.syncProjectWorkspaces !== undefined) {
        return SubscriptionRef.get(projectWorkspacesRef).pipe(
          Effect.flatMap((current) =>
            current.has(item.project.id)
              ? Effect.void
              : options.syncProjectWorkspaces!().pipe(Effect.ignore),
          ),
        );
      }
      return Effect.void;
    };

    const handleNativeProviderError = (
      args: ReadonlyArray<unknown>,
      error: unknown,
    ): Effect.Effect<void> => {
      if (!isWorkspaceAccessRevokedError(error)) return Effect.void;
      const cwd = extractRefreshProvidersCwd(args);
      if (cwd === null) return Effect.void;
      const rawProjectId = parseCloudProjectIdFromWorkspaceRoot(cwd);
      if (rawProjectId === null) return Effect.void;
      return evictProjectFromWorkspaces(ProjectId.make(rawProjectId));
    };

    const dispatchUnary = (
      method: string,
      args: ReadonlyArray<unknown>,
    ): Effect.Effect<unknown, CloudRoutedRpcError> => {
      const decision = resolveCloudRpcRoute(method, routeContext);
      options.onRouteDecision?.(decision);
      if (decision.target === "native") {
        const effect = invokeClientUnary(options.nativeSession.client, method, args);
        if (method === WS_METHODS.serverRefreshProviders) {
          return effect.pipe(Effect.tapError((error) => handleNativeProviderError(args, error)));
        }
        return effect;
      }
      if (isLightweightAdapterMethod(method)) {
        return invokeClientUnary(adapterOnlyClient, method, args);
      }
      return loadAdapterSession.pipe(
        Effect.mapError(mapConnectionAttemptToRpcError),
        Effect.flatMap((adapter) => invokeClientUnary(adapter.client, method, args)),
      );
    };

    const dispatchStream = (
      method: string,
      args: ReadonlyArray<unknown>,
    ): Stream.Stream<unknown, CloudRoutedRpcError> => {
      const decision = resolveCloudRpcRoute(method, routeContext);
      options.onRouteDecision?.(decision);
      if (decision.target === "native") {
        const stream = invokeClientStream(options.nativeSession.client, method, args);
        if (method === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          return stream.pipe(Stream.tap(handleNativeShellItem));
        }
        return stream;
      }
      if (isLightweightAdapterMethod(method)) {
        return invokeClientStream(adapterOnlyClient, method, args);
      }
      return Stream.unwrap(
        loadAdapterSession.pipe(
          Effect.mapError(mapConnectionAttemptToRpcError),
          Effect.map((adapter) => invokeClientStream(adapter.client, method, args)),
        ),
      );
    };

    const client = new Proxy<Record<string, unknown>>(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          const entry = CLOUD_RPC_ROUTING_TABLE.get(prop);
          const rpc = WsRpcGroup.requests.get(prop);
          const isStream =
            entry !== undefined
              ? entry.kind === "stream"
              : rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
          return isStream
            ? (...args: ReadonlyArray<unknown>) => dispatchStream(prop, args)
            : (...args: ReadonlyArray<unknown>) => dispatchUnary(prop, args);
        },
      },
    ) as unknown as WsRpcProtocolClient;

    const subscribeServerConfig: RpcSession["subscribeServerConfig"] = (input) => {
      const decision = resolveCloudRpcRoute(WS_METHODS.subscribeServerConfig, routeContext);
      options.onRouteDecision?.(decision);
      if (decision.target === "native") {
        return options.nativeSession.subscribeServerConfig(input);
      }
      return Stream.unwrap(
        loadAdapterSession.pipe(
          Effect.mapError(
            (error) =>
              new RpcClientError.RpcClientError({
                reason: new RpcClientError.RpcClientDefect({
                  message: error.detail,
                  cause: error,
                }),
              }),
          ),
          Effect.map((adapter) => adapter.subscribeServerConfig(input)),
        ),
      );
    };

    const probe: RpcSession["probe"] = Effect.suspend(() => {
      const decision = resolveCloudRpcRoute(WS_METHODS.serverProbe, routeContext);
      options.onRouteDecision?.(decision);
      if (decision.target === "native") {
        return options.nativeSession.probe;
      }
      return loadAdapterSession.pipe(Effect.flatMap((adapter) => adapter.probe));
    });

    const initialConfig: RpcSession["initialConfig"] = Effect.suspend(() => {
      const decision = resolveCloudRpcRoute(WS_METHODS.serverGetConfig, routeContext);
      options.onRouteDecision?.(decision);
      if (decision.target === "native") {
        return Effect.succeed(options.advertisement.serverConfig);
      }
      return loadAdapterSession.pipe(Effect.flatMap((adapter) => adapter.initialConfig));
    });

    return {
      client,
      initialConfig,
      subscribeServerConfig,
      ready: options.nativeSession.ready,
      probe,
      inboundFrames: options.nativeSession.inboundFrames,
      awaitingReply: options.nativeSession.awaitingReply,
      closed: options.nativeSession.closed,
    } satisfies RpcSession;
  },
);
