import {
  AuthOrchestrationReadScope,
  DEFAULT_RUNTIME_MODE,
  EnvironmentAuthorizationError,
  IsoDateTime,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2ThreadLaunchError,
  ProjectId,
  ProjectMutationError,
  type PullRequestOperationError,
  type PullRequestUnavailableError,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  type CommandId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type OrchestrationV2Command,
  type OrchestrationV2ForceStopThreadInput,
  type OrchestrationV2ForceStopThreadResult,
  type OrchestrationV2GetThreadProjectionInput,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2SubscribeThreadInput,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadLaunchResult,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type Project,
  type ProjectMutation,
  type ProviderRuntimeModeLimitsResult,
  type ServerConfigStreamEvent,
  type VcsBranchStatus,
  type VcsStatusStreamEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import { issueRemoteWebSocketTicket } from "../authorization/remote.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import { translatableDetail } from "../errors/translatable.ts";
import { WsRpcClientGroup } from "../rpc/clientGroup.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { messageIdForCommand, rewriteMessageIds } from "./messageIds.ts";
import {
  TrevizeApiError,
  clampStartPollDelayMs,
  listCloudProviders,
  listProjects,
  listRepositories,
  listWorkspaceThreads,
  listWorkspaces,
  respondToThreadOnce,
  deleteThreadOnce,
  renameThreadOnce,
  sendThreadMessageOnce,
  setThreadArchivedOnce,
  updateThreadUserState,
  startCloudThread,
  stopThread,
  streamThreadEvents,
  updateProject,
  type TrevizeApiConfig,
  type TrevizeCloudProvider,
  type TrevizeProject,
  type TrevizeRepository,
  type TrevizeThread,
  type TrevizeThreadEventFrame,
  type TrevizeThreadMessageMode,
  type TrevizeThreadTurnSettings,
  type TrevizeThreadUserState,
  type TrevizeThreadUserStatePatch,
} from "./api.ts";
import {
  decodeCloudThreadStreamItem,
  mapTrevizeProjectsToProjectShells,
  mapTrevizeThreadToThreadShell,
  synthesizeCloudServerConfig,
} from "./cloudProjection.ts";

const DEFAULT_SHELL_POLL_INTERVAL = Duration.seconds(20);
const DEFAULT_WAKE_MAX_WAIT_MS = 5 * 60_000;
const DEFAULT_WAKE_RETRY_SECONDS = 1;
/** Pause before reopening a thread's event stream that the server ended. */
const THREAD_EVENTS_REOPEN_MS = 1_000;
/** Longest pause between reconnect attempts after network failures. */
const THREAD_EVENTS_MAX_BACKOFF_MS = 30_000;
const DEFAULT_PULL_REQUEST_CONNECT_TIMEOUT = Duration.seconds(10);
const DEFAULT_PULL_REQUEST_UNARY_RETRY_DELAY = Duration.millis(150);
const DEFAULT_PULL_REQUEST_STREAM_BACKOFF_BASE_MS = 500;
const PULL_REQUEST_STREAM_MAX_BACKOFF_MS = 15_000;

function threadEventsBackoffMs(failures: number): number {
  return Math.min(THREAD_EVENTS_MAX_BACKOFF_MS, THREAD_EVENTS_REOPEN_MS * 2 ** failures);
}

export interface TrevizeCloudThreadMapping {
  readonly trevizeThreadId: string;
  readonly environmentId: string;
  readonly projectId: ProjectId;
  readonly workspaceId: string;
}

/** Per-thread sandbox wake progress exposed while a command retries HTTP 409. */
export interface TrevizeCloudWakeProgress {
  readonly threadId: ThreadId;
  readonly environmentId: string | null;
  readonly status: "starting" | "failed";
  readonly phase: string | null;
  readonly recovering: boolean;
  readonly error: string | null;
  readonly retryAfterSeconds: number | null;
}

interface PendingThreadCreate {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
}

export const PULL_REQUEST_WS_METHODS: ReadonlySet<string> = new Set(
  Object.entries(WS_METHODS)
    .filter(([key]) => key.startsWith("pullRequests"))
    .map(([, value]) => value),
);

export function normalizeCloudServerUrl(
  raw: string | null | undefined,
): { readonly httpBaseUrl: string; readonly wsBaseUrl: string } | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const pathname = url.pathname.replace(/\/+$/u, "");
    const httpBaseUrl = `${url.origin}${pathname}`;
    const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
    const wsBaseUrl = `${wsProtocol}//${url.host}${pathname}`;
    return { httpBaseUrl, wsBaseUrl };
  } catch {
    return null;
  }
}

export interface PullRequestRpcClientConnectInput {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly token: string;
}

export interface TrevizeCloudSessionOptions {
  readonly config: TrevizeApiConfig;
  readonly wakeups?: Stream.Stream<unknown>;
  readonly pollInterval?: Duration.Input;
  readonly wakeMaxWaitMs?: number;
  readonly wakeProgressRef?: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>
  >;
  readonly cloudServerUrl?: string | null;
  readonly pullRequestConnectTimeout?: Duration.Input;
  readonly pullRequestUnaryRetryDelay?: Duration.Input;
  readonly pullRequestStreamBackoffBaseMs?: number;
  readonly makePullRequestRpcClient?: (
    input: PullRequestRpcClientConnectInput,
  ) => Effect.Effect<WsRpcProtocolClient, ConnectionAttemptError, Scope.Scope>;
}

export interface TrevizeCloudSession extends RpcSession {
  readonly wakeProgress: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>
  >;
  readonly threadMapping: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<TrevizeCloudThreadMapping>>;
}

/**
 * Cloud projects have no checkout on this client's side, so git status always
 * reads "not a repository" and the branch and diff controls stay hidden.
 */
const NOT_A_REPOSITORY_STATUS: VcsStatusStreamEvent = {
  _tag: "snapshot",
  local: {
    isRepo: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: null,
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  },
  remote: null,
};
const NOT_A_REPOSITORY_BRANCH: VcsBranchStatus = { refName: null, isRepo: false };
const NO_RUNTIME_MODE_LIMITS: ProviderRuntimeModeLimitsResult = { limits: [] };

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((ms) => DateTime.formatIso(DateTime.makeUnsafe(ms))),
);

interface SavedUserState {
  readonly state: TrevizeThreadUserState;
  /** Clock time the save completed. */
  readonly savedAt: number;
}

interface ChosenTurnSettings {
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  /** Chosen since the thread's last delivered message. */
  readonly unsent?: boolean;
}

function turnSettingsOf(chosen: ChosenTurnSettings): TrevizeThreadTurnSettings {
  return {
    ...(chosen.modelSelection
      ? {
          modelSelection: {
            instanceId: chosen.modelSelection.instanceId,
            model: chosen.modelSelection.model,
            ...(chosen.modelSelection.options !== undefined
              ? { options: chosen.modelSelection.options }
              : {}),
          },
        }
      : {}),
    ...(chosen.runtimeMode ? { runtimeMode: chosen.runtimeMode } : {}),
    ...(chosen.interactionMode ? { interactionMode: chosen.interactionMode } : {}),
  };
}

function applyChosenSettings(
  shell: OrchestrationV2ThreadShell,
  chosen: ChosenTurnSettings,
): OrchestrationV2ThreadShell {
  return {
    ...shell,
    ...(chosen.modelSelection
      ? {
          modelSelection: chosen.modelSelection,
          providerInstanceId: chosen.modelSelection.instanceId,
        }
      : {}),
    ...(chosen.runtimeMode ? { runtimeMode: chosen.runtimeMode } : {}),
    ...(chosen.interactionMode ? { interactionMode: chosen.interactionMode } : {}),
  };
}

function utcOrNull(value: string | null): DateTime.Utc | null {
  if (value === null) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? DateTime.makeUnsafe(ms) : null;
}

/** Applies the triage state Trevize saved for this user to a thread's shell. */
function applyUserState(
  shell: OrchestrationV2ThreadShell,
  state: TrevizeThreadUserState,
): OrchestrationV2ThreadShell {
  return {
    ...shell,
    pinnedAt: utcOrNull(state.pinnedAt),
    settledOverride: state.settledOverride,
    settledAt:
      state.settledOverride === "settled"
        ? (utcOrNull(state.settledAt) ?? shell.updatedAt)
        : state.settledOverride === "active"
          ? null
          : shell.settledAt,
    unsettledAt: utcOrNull(state.unsettledAt),
    snoozedUntil: utcOrNull(state.snoozedUntil),
    snoozedAt: utcOrNull(state.snoozedAt),
    lastVisitedAt: utcOrNull(state.lastVisitedAt),
  };
}

interface ProjectTitle {
  /** The name stored in Trevize. */
  readonly name: string;
  /** The title shown here, `name (workspace)` when names clash across workspaces. */
  readonly title: string;
}

/**
 * The Trevize name for a title edited here: keeps a title that was not changed,
 * and drops the workspace suffix this client added when names clash.
 */
export function trevizeProjectName(title: string, known: ProjectTitle): string {
  const trimmed = title.trim();
  if (trimmed === known.title) return known.name;
  const suffix = known.title.startsWith(known.name) ? known.title.slice(known.name.length) : "";
  return suffix.length > 0 && trimmed.endsWith(suffix)
    ? trimmed.slice(0, -suffix.length).trim() || trimmed
    : trimmed;
}

function unsupportedRpcError(method: string): RpcClientError.RpcClientError {
  return new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message:
        method === WS_METHODS.attachmentsCreateUploadUrl
          ? "Attachments are not supported in Trevize Cloud threads yet. Remove them to send."
          : `Trevize Cloud does not support RPC method "${method}".`,
      cause: undefined,
    }),
  });
}

function mapApiErrorToConnectionAttempt(error: TrevizeApiError): ConnectionAttemptError {
  if (error.reason === "unauthorized") {
    return new ConnectionBlockedError({
      reason: "authentication",
      detail: error.message,
      hop: "server",
      via: "direct",
    });
  }
  return new ConnectionTransientError({
    reason: error.reason === "timeout" ? "timeout" : "network",
    detail: error.message,
    hop: "server",
    via: "direct",
  });
}

function mapApiErrorToRpcClientError(error: TrevizeApiError): RpcClientError.RpcClientError {
  return new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message: error.message,
      cause: error,
    }),
  });
}

function clampWakeRetryMs(retryAfterSeconds: number | undefined): number {
  return clampStartPollDelayMs(retryAfterSeconds, DEFAULT_WAKE_RETRY_SECONDS * 1_000);
}

function extractStringAnswers(
  answers: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string | ReadonlyArray<string>>> {
  const out: Record<string, string | ReadonlyArray<string>> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (
      Array.isArray(value) &&
      value.every((entry): entry is string => typeof entry === "string")
    ) {
      out[key] = value;
    }
  }
  return out;
}

function resolveDispatchSendMode(
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
): TrevizeThreadMessageMode | undefined {
  if (command.explicitQueue) return "queue";
  switch (command.dispatchMode.type) {
    case "steer_active":
      return "steer";
    case "queue_after_active":
      return "queue";
    default:
      return undefined;
  }
}

function emptyThreadProjection(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly now: DateTime.Utc;
}): OrchestrationV2ThreadProjection {
  return {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: input.projectId,
      title: input.title,
      providerInstanceId: input.modelSelection.instanceId,
      modelSelection: input.modelSelection,
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      activeProviderThreadId: null,
      createdAt: input.now,
      updatedAt: input.now,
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
    updatedAt: input.now,
  };
}

/**
 * Builds a client-side virtual `RpcSession` backed by the Trevize HTTP/SSE API.
 * All workspaces the user belongs to are combined into one `trevize-cloud`
 * environment whose projects are Trevize projects and whose threads stream over
 * SSE without waking sleeping sandboxes on read.
 */
type PullRequestConnectError = EnvironmentAuthorizationError | RpcClientError.RpcClientError;

function mapConnectionAttemptToPullRequestError(
  error: ConnectionAttemptError,
): PullRequestConnectError {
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

function isRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === "object" && value !== null;
}

function hasTag(value: unknown, tag: string): boolean {
  return isRecord(value) && value._tag === tag;
}

function isRpcClientError(error: unknown): error is RpcClientError.RpcClientError {
  return hasTag(error, "RpcClientError");
}

export function isRetryablePullRequestTransportError(error: unknown): boolean {
  if (!isRpcClientError(error)) return false;
  if (error.reason._tag === "RpcClientDefect") {
    if (hasTag(error.reason.cause, "ConnectionBlockedError")) return false;
    if (error.reason.message.startsWith("Trevize Cloud does not support RPC method")) {
      return false;
    }
  }
  return true;
}

type PullRequestRpcError =
  | EnvironmentAuthorizationError
  | PullRequestOperationError
  | PullRequestUnavailableError
  | RpcClientError.RpcClientError;

function isPullRequestRpcEffect(
  value: unknown,
): value is Effect.Effect<unknown, PullRequestRpcError> {
  return Effect.isEffect(value);
}

function isPullRequestRpcStream(
  value: unknown,
): value is Stream.Stream<unknown, PullRequestRpcError> {
  return Stream.isStream(value);
}

function invokePullRequestRpcUnary(
  rpcClient: WsRpcProtocolClient,
  method: string,
  args: ReadonlyArray<unknown>,
): Effect.Effect<unknown, PullRequestRpcError> {
  const fn = Reflect.get(rpcClient, method);
  if (typeof fn !== "function") {
    return Effect.fail(unsupportedRpcError(method));
  }
  const result: unknown = Reflect.apply(fn, rpcClient, [...args]);
  return isPullRequestRpcEffect(result) ? result : Effect.fail(unsupportedRpcError(method));
}

function invokePullRequestRpcStream(
  rpcClient: WsRpcProtocolClient,
  method: string,
  args: ReadonlyArray<unknown>,
): Stream.Stream<unknown, PullRequestRpcError> {
  const fn = Reflect.get(rpcClient, method);
  if (typeof fn !== "function") {
    return Stream.fail(unsupportedRpcError(method));
  }
  const result: unknown = Reflect.apply(fn, rpcClient, [...args]);
  return isPullRequestRpcStream(result) ? result : Stream.fail(unsupportedRpcError(method));
}

export const makeTrevizeCloudSession: (
  options: TrevizeCloudSessionOptions,
) => Effect.Effect<
  TrevizeCloudSession,
  ConnectionAttemptError,
  HttpClient.HttpClient | Scope.Scope
> = Effect.fn("clientRuntime.trevize.makeCloudSession")(function* (
  options: TrevizeCloudSessionOptions,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const sessionScope = yield* Effect.scope;
  const { config } = options;
  const pollInterval = options.pollInterval ?? DEFAULT_SHELL_POLL_INTERVAL;
  const wakeMaxWaitMs = options.wakeMaxWaitMs ?? DEFAULT_WAKE_MAX_WAIT_MS;
  const cloudPrServer = normalizeCloudServerUrl(options.cloudServerUrl);
  const pullRequestConnectTimeout =
    options.pullRequestConnectTimeout ?? DEFAULT_PULL_REQUEST_CONNECT_TIMEOUT;
  const pullRequestUnaryRetryDelay =
    options.pullRequestUnaryRetryDelay ?? DEFAULT_PULL_REQUEST_UNARY_RETRY_DELAY;
  const pullRequestStreamBackoffBaseMs =
    options.pullRequestStreamBackoffBaseMs ?? DEFAULT_PULL_REQUEST_STREAM_BACKOFF_BASE_MS;
  const pullRequestStreamBackoffMs = (failures: number): number =>
    Math.min(PULL_REQUEST_STREAM_MAX_BACKOFF_MS, pullRequestStreamBackoffBaseMs * 2 ** failures);

  const wakeProgress =
    options.wakeProgressRef ??
    (yield* SubscriptionRef.make<ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>>(new Map()));
  const threadIndexRef = yield* Ref.make<ReadonlyMap<ThreadId, TrevizeCloudThreadMapping>>(
    new Map(),
  );
  const projectWorkspaceRef = yield* Ref.make<ReadonlyMap<ProjectId, string>>(new Map());
  /** The latest shell of every listed thread, active and archived. */
  const threadShellsRef = yield* Ref.make<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>>(
    new Map(),
  );
  /**
   * Model, permission and interaction choices made here for each thread. Trevize
   * does not list them, so they overlay its shells, and the next message carries
   * the ones the sandbox has not received yet.
   */
  // Sandbox message id -> the composer's id, for messages sent from here.
  const sentMessageIdsRef = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const chosenSettingsRef = yield* Ref.make<ReadonlyMap<ThreadId, ChosenTurnSettings>>(new Map());
  /**
   * Triage state saved here, with when the save completed. A shell poll that
   * started before a save finished may carry the thread's previous state, so the
   * save is applied over it; a poll started after it reads the saved state.
   */
  const savedUserStatesRef = yield* Ref.make<ReadonlyMap<ThreadId, SavedUserState>>(new Map());
  /** Each project's shown title, which carries a workspace suffix when names clash. */
  const projectTitlesRef = yield* Ref.make<ReadonlyMap<ProjectId, ProjectTitle>>(new Map());
  const pendingCreatesRef = yield* Ref.make<ReadonlyMap<ThreadId, PendingThreadCreate>>(new Map());
  const shellSequenceRef = yield* Ref.make(0);
  const commandSequenceRef = yield* Ref.make(0);
  const inboundFramesRef = yield* Ref.make(0);
  const closedDeferred = yield* Deferred.make<never, ConnectionAttemptError>();
  const shellRefreshPubSub = yield* PubSub.sliding<void>(16);
  const shellDirectItemsPubSub = yield* PubSub.unbounded<OrchestrationV2ShellStreamItem>();

  const bumpInboundFrames = Ref.update(inboundFramesRef, (n) => n + 1);
  const nextCommandSequence = Ref.updateAndGet(commandSequenceRef, (n) => n + 1);
  const nextShellSequence = Ref.updateAndGet(shellSequenceRef, (n) => n + 1);

  const provideHttp = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
    effect.pipe(Effect.provideService(HttpClient.HttpClient, httpClient));

  const setWakeProgress = (threadId: ThreadId, entry: TrevizeCloudWakeProgress | null) =>
    SubscriptionRef.update(wakeProgress, (current) => {
      const next = new Map(current);
      if (entry === null) {
        next.delete(threadId);
      } else {
        next.set(threadId, entry);
      }
      return next;
    });

  const loadServerConfig = Effect.fn("clientRuntime.trevize.cloudSession.loadServerConfig")(
    function* () {
      const workspaces = yield* provideHttp(listWorkspaces(config));
      const providerLists = yield* Effect.forEach(
        workspaces,
        (workspace) =>
          provideHttp(listCloudProviders(config, workspace.id)).pipe(
            Effect.orElseSucceed((): ReadonlyArray<TrevizeCloudProvider> => []),
          ),
        { concurrency: 4 },
      );
      const nowMs = yield* Clock.currentTimeMillis;
      const nowIso = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));
      return synthesizeCloudServerConfig({
        providers: providerLists.flat(),
        nowIso,
        ...(cloudPrServer !== null ? { pullRequests: true } : {}),
      });
    },
  );

  const serverConfig = yield* loadServerConfig().pipe(
    Effect.mapError(mapApiErrorToConnectionAttempt),
  );
  yield* bumpInboundFrames;

  const listProjectsOrEmpty = (workspaceId: string) =>
    listProjects(config, workspaceId).pipe(
      Effect.catchIf(
        (error) => error.status === 404,
        () => Effect.succeed<ReadonlyArray<TrevizeProject>>([]),
      ),
      provideHttp,
    );

  const pollShellSnapshot: () => Effect.Effect<OrchestrationV2ShellStreamItem, TrevizeApiError> =
    Effect.fn("clientRuntime.trevize.cloudSession.pollShellSnapshot")(function* () {
      const pollStartedAt = yield* Clock.currentTimeMillis;
      const workspaces = yield* provideHttp(listWorkspaces(config));
      const workspaceData = yield* Effect.forEach(
        workspaces,
        (workspace) =>
          Effect.all(
            {
              projects: listProjectsOrEmpty(workspace.id),
              repositories: provideHttp(listRepositories(config, workspace.id)).pipe(
                Effect.orElseSucceed((): ReadonlyArray<TrevizeRepository> => []),
              ),
              // Space orchestrators and workers belong to their space, not a project.
              threads: provideHttp(listWorkspaceThreads(config, workspace.id, { spaceId: "none" })),
            },
            { concurrency: 3 },
          ).pipe(Effect.map((data) => ({ workspace, ...data }))),
        { concurrency: 4 },
      );

      const allProjects: Array<TrevizeProject> = [];
      const repositoriesById = new Map<string, TrevizeRepository>();
      const nextProjectWorkspace = new Map<ProjectId, string>();
      const nextThreadIndex = new Map<ThreadId, TrevizeCloudThreadMapping>();
      const allThreads: Array<TrevizeThread> = [];

      for (const entry of workspaceData) {
        for (const repo of entry.repositories) {
          repositoriesById.set(String(repo.id), repo);
          repositoriesById.set(repo.fullName, repo);
        }
        for (const project of entry.projects) {
          allProjects.push(project);
          nextProjectWorkspace.set(ProjectId.make(project.id), entry.workspace.id);
        }
        for (const thread of entry.threads) {
          allThreads.push(thread);
          const projectId = thread.projectId?.trim();
          if (projectId) {
            const runtimeId = ThreadId.make(thread.runtimeThreadId);
            nextThreadIndex.set(runtimeId, {
              trevizeThreadId: thread.id,
              environmentId: thread.environmentId,
              projectId: ProjectId.make(projectId),
              workspaceId: thread.workspaceId ?? entry.workspace.id,
            });
          }
        }
      }

      yield* Ref.set(projectWorkspaceRef, nextProjectWorkspace);
      yield* Ref.update(threadIndexRef, (existing) => {
        const merged = new Map(existing);
        for (const [id, mapping] of nextThreadIndex) {
          merged.set(id, mapping);
        }
        return merged;
      });

      const nowMs = yield* Clock.currentTimeMillis;
      const nowUtc = DateTime.makeUnsafe(nowMs);
      const nowIso = IsoDateTime.make(DateTime.formatIso(nowUtc));
      const defaultProvider = serverConfig.providers.find((p) => p.status === "ready");
      const defaultModel =
        defaultProvider?.models.find((m) => m.isDefault)?.slug ?? defaultProvider?.models[0]?.slug;

      const projectShells = mapTrevizeProjectsToProjectShells({
        projects: allProjects,
        workspaces,
        repositoriesById,
        nowIso,
      });
      const shellTitles = new Map(projectShells.map((shell) => [shell.id, shell.title]));
      yield* Ref.set(
        projectTitlesRef,
        new Map(
          allProjects.map((project): [ProjectId, ProjectTitle] => {
            const id = ProjectId.make(project.id);
            return [id, { name: project.name, title: shellTitles.get(id) ?? project.name }];
          }),
        ),
      );

      const activeThreads = [];
      const archivedThreads = [];
      for (const thread of allThreads) {
        const mapped = mapTrevizeThreadToThreadShell(thread, {
          ...(defaultProvider ? { defaultProviderInstanceId: defaultProvider.instanceId } : {}),
          ...(defaultModel ? { defaultModel } : {}),
          now: nowUtc,
        });
        if (mapped === null) continue;
        if (mapped.archivedAt !== null) {
          archivedThreads.push(mapped);
        } else {
          activeThreads.push(mapped);
        }
      }

      const chosenSettings = yield* Ref.get(chosenSettingsRef);
      const savedUserStates = yield* Ref.modify(savedUserStatesRef, (existing) => {
        const pending = new Map(
          [...existing].filter(([, saved]) => saved.savedAt >= pollStartedAt),
        );
        return [pending, pending] as const;
      });
      const withChosen = (shell: OrchestrationV2ThreadShell) => {
        const saved = savedUserStates.get(shell.id);
        const triaged = saved ? applyUserState(shell, saved.state) : shell;
        const chosen = chosenSettings.get(shell.id);
        return chosen ? applyChosenSettings(triaged, chosen) : triaged;
      };
      activeThreads.splice(0, activeThreads.length, ...activeThreads.map(withChosen));
      archivedThreads.splice(0, archivedThreads.length, ...archivedThreads.map(withChosen));
      yield* Ref.set(
        threadShellsRef,
        new Map([...activeThreads, ...archivedThreads].map((shell) => [shell.id, shell])),
      );
      const snapshotSequence = yield* nextShellSequence;
      yield* bumpInboundFrames;
      return {
        kind: "snapshot",
        snapshot: {
          schemaVersion: 1,
          snapshotSequence,
          projects: projectShells,
          threads: activeThreads,
          archivedThreads,
        },
      } satisfies OrchestrationV2ShellStreamItem;
    });

  const registerStartedThread = Effect.fn(
    "clientRuntime.trevize.cloudSession.registerStartedThread",
  )(function* (started: TrevizeThread, fallbackWorkspaceId: string, fallbackProjectId: ProjectId) {
    const runtimeThreadId = ThreadId.make(started.runtimeThreadId);
    const projectId = started.projectId?.trim()
      ? ProjectId.make(started.projectId.trim())
      : fallbackProjectId;
    yield* Ref.update(threadIndexRef, (existing) => {
      const next = new Map(existing);
      next.set(runtimeThreadId, {
        trevizeThreadId: started.id,
        environmentId: started.environmentId,
        projectId,
        workspaceId: started.workspaceId ?? fallbackWorkspaceId,
      });
      return next;
    });
    const nowMs = yield* Clock.currentTimeMillis;
    const shell = mapTrevizeThreadToThreadShell(
      { ...started, projectId },
      { now: DateTime.makeUnsafe(nowMs) },
    );
    if (shell !== null) {
      const sequence = yield* nextShellSequence;
      yield* PubSub.publish(shellDirectItemsPubSub, {
        kind: "thread.updated",
        sequence,
        location: shell.archivedAt !== null ? "archive" : "active",
        thread: shell,
      });
    }
    yield* PubSub.publish(shellRefreshPubSub, undefined);
    return { runtimeThreadId, projectId };
  });

  const retryOnWakeConflict = Effect.fn("clientRuntime.trevize.cloudSession.retryOnWakeConflict")(
    function* <A>(
      threadId: ThreadId,
      environmentId: string | null,
      call: () => Effect.Effect<A, TrevizeApiError, HttpClient.HttpClient>,
    ) {
      const startedAt = yield* Clock.currentTimeMillis;
      while (true) {
        const result = yield* provideHttp(call()).pipe(Effect.result);
        if (result._tag === "Success") {
          yield* setWakeProgress(threadId, null);
          return result.success;
        }
        const error = result.failure;
        if (error.status !== 409) {
          yield* setWakeProgress(threadId, null);
          return yield* error;
        }
        const delayMs = clampWakeRetryMs(error.retryAfterSeconds);
        yield* setWakeProgress(threadId, {
          threadId,
          environmentId,
          status: "starting",
          phase: error.phase ?? null,
          recovering: error.recovering ?? false,
          error: null,
          retryAfterSeconds: error.retryAfterSeconds ?? DEFAULT_WAKE_RETRY_SECONDS,
        });
        const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
        if (elapsedMs + delayMs > wakeMaxWaitMs) {
          const timeoutError = new TrevizeApiError({
            reason: "timeout",
            status: 409,
            message: "The Trevize sandbox is still waking up. Try sending again in a minute.",
          });
          yield* setWakeProgress(threadId, {
            threadId,
            environmentId,
            status: "failed",
            phase: error.phase ?? null,
            recovering: error.recovering ?? false,
            error: timeoutError.message,
            retryAfterSeconds: null,
          });
          return yield* timeoutError;
        }
        yield* Effect.sleep(Duration.millis(delayMs));
      }
    },
  );

  const resolveWorkspaceForProject = Effect.fn(
    "clientRuntime.trevize.cloudSession.resolveWorkspaceForProject",
  )(function* (projectId: ProjectId) {
    const known = (yield* Ref.get(projectWorkspaceRef)).get(projectId);
    if (known !== undefined) return known;
    const workspaces = yield* provideHttp(listWorkspaces(config));
    for (const workspace of workspaces) {
      const projects = yield* provideHttp(listProjects(config, workspace.id)).pipe(
        Effect.orElseSucceed((): ReadonlyArray<TrevizeProject> => []),
      );
      for (const project of projects) {
        if (project.id === projectId) {
          yield* Ref.update(projectWorkspaceRef, (existing) => {
            const next = new Map(existing);
            next.set(projectId, workspace.id);
            return next;
          });
          return workspace.id;
        }
      }
    }
    return yield* new TrevizeApiError({
      reason: "request",
      status: 404,
      message: `Project ${projectId} was not found in any Trevize workspace.`,
    });
  });

  const subscribeShell = (): Stream.Stream<
    OrchestrationV2ShellStreamItem,
    RpcClientError.RpcClientError
  > =>
    Stream.unwrap(
      Effect.gen(function* () {
        const initial = yield* pollShellSnapshot().pipe(
          Effect.mapError(mapApiErrorToRpcClientError),
        );
        const refreshSub = yield* PubSub.subscribe(shellRefreshPubSub);
        const directSub = yield* PubSub.subscribe(shellDirectItemsPubSub);

        const refreshTriggers = Stream.mergeAll(
          [
            Stream.tick(pollInterval),
            Stream.fromSubscription(refreshSub),
            ...(options.wakeups ? [options.wakeups] : []),
          ],
          { concurrency: "unbounded" },
        );

        const polledUpdates = refreshTriggers.pipe(
          Stream.mapEffect(() =>
            pollShellSnapshot().pipe(
              Effect.asSome,
              Effect.catch((error) =>
                Effect.logWarning("Trevize Cloud shell poll failed.", { error }).pipe(
                  Effect.as(Option.none<OrchestrationV2ShellStreamItem>()),
                ),
              ),
            ),
          ),
          Stream.filter(Option.isSome),
          Stream.map((item) => item.value),
        );

        const directUpdates = Stream.fromSubscription(directSub);

        return Stream.concat(
          Stream.fromIterable<OrchestrationV2ShellStreamItem>([initial, { kind: "synchronized" }]),
          Stream.merge(polledUpdates, directUpdates),
        );
      }),
    );

  const subscribeThread = (
    input: OrchestrationV2SubscribeThreadInput,
  ): Stream.Stream<OrchestrationV2ThreadStreamItem, RpcClientError.RpcClientError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const mapping = (yield* Ref.get(threadIndexRef)).get(input.threadId);
        const apiThreadId = mapping?.trevizeThreadId ?? input.threadId;
        const fallbackProjectId = mapping?.projectId;

        // Trevize ends SSE responses (connection lifetime cap, deploys) and
        // networks drop them. Reopen and resume after the last frame seen, so
        // an open thread keeps receiving live updates. Only network failures
        // are retried; a 4xx (thread gone, access revoked) ends the stream.
        const lastSequenceRef = yield* Ref.make<number | undefined>(input.afterSequence);
        const connect = (
          failures: number,
        ): Stream.Stream<TrevizeThreadEventFrame, TrevizeApiError, HttpClient.HttpClient> =>
          Stream.unwrap(
            Effect.map(Ref.get(lastSequenceRef), (after) =>
              streamThreadEvents(
                config,
                apiThreadId,
                after !== undefined ? { lastEventId: after } : undefined,
              ),
            ),
          ).pipe(
            Stream.tap((frame) => Ref.set(lastSequenceRef, frame.sequence)),
            Stream.catch((error) =>
              error.reason === "network"
                ? Stream.unwrap(
                    Effect.sleep(threadEventsBackoffMs(failures)).pipe(
                      Effect.map(() => connect(failures + 1)),
                    ),
                  )
                : Stream.fail(error),
            ),
            Stream.concat(
              Stream.unwrap(
                Effect.sleep(THREAD_EVENTS_REOPEN_MS).pipe(Effect.map(() => connect(0))),
              ),
            ),
          );

        return connect(0).pipe(
          Stream.provideService(HttpClient.HttpClient, httpClient),
          Stream.mapEffect((frame) =>
            Effect.gen(function* () {
              yield* bumpInboundFrames;
              const currentMapping = (yield* Ref.get(threadIndexRef)).get(input.threadId);
              const projectId =
                currentMapping?.projectId ?? fallbackProjectId ?? ProjectId.make("unknown");
              const sentMessageIds = yield* Ref.get(sentMessageIdsRef);
              const item =
                sentMessageIds.size > 0
                  ? rewriteMessageIds(frame.item, sentMessageIds)
                  : frame.item;
              return yield* decodeCloudThreadStreamItem({ ...frame, item }, projectId);
            }),
          ),
          Stream.mapError((error) =>
            error._tag === "TrevizeApiError"
              ? mapApiErrorToRpcClientError(error)
              : new RpcClientError.RpcClientError({
                  reason: new RpcClientError.RpcClientDefect({
                    message: error.message,
                    cause: error,
                  }),
                }),
          ),
        );
      }),
    );

  /** Applies `change` to a listed thread's shell and pushes it to subscribers right away. */
  const publishShellChange = Effect.fn("clientRuntime.trevize.cloudSession.publishShellChange")(
    function* (
      threadId: ThreadId,
      change: (shell: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell,
    ) {
      const shell = (yield* Ref.get(threadShellsRef)).get(threadId);
      if (shell === undefined) return;
      const next = change(shell);
      yield* Ref.update(threadShellsRef, (existing) => new Map(existing).set(threadId, next));
      const sequence = yield* nextShellSequence;
      yield* PubSub.publish(shellDirectItemsPubSub, {
        kind: "thread.updated",
        sequence,
        location: next.archivedAt !== null ? "archive" : "active",
        thread: next,
      });
    },
  );

  const apiThreadIdOf = (threadId: ThreadId) =>
    Ref.get(threadIndexRef).pipe(
      Effect.map((index) => {
        const mapping = index.get(threadId);
        return { apiThreadId: mapping?.trevizeThreadId ?? threadId, mapping };
      }),
    );

  /** Saves this user's triage state on Trevize; no sandbox has to run for it. */
  const setUserState = Effect.fn("clientRuntime.trevize.cloudSession.setUserState")(function* (
    command: { readonly commandId: CommandId; readonly type: string; readonly threadId: ThreadId },
    patch: TrevizeThreadUserStatePatch,
  ) {
    const { apiThreadId } = yield* apiThreadIdOf(command.threadId);
    const saved = yield* provideHttp(updateThreadUserState(config, apiThreadId, patch)).pipe(
      Effect.mapError(
        (error) =>
          new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message: error.message,
            cause: error,
          }),
      ),
    );
    const savedAt = yield* Clock.currentTimeMillis;
    yield* Ref.update(savedUserStatesRef, (existing) =>
      new Map(existing).set(command.threadId, { state: saved, savedAt }),
    );
    yield* publishShellChange(command.threadId, (shell) => applyUserState(shell, saved));
    return { sequence: yield* nextCommandSequence };
  });

  /** Remembers a picker choice; the thread's next message carries it to the sandbox. */
  const chooseSettings = Effect.fn("clientRuntime.trevize.cloudSession.chooseSettings")(function* (
    threadId: ThreadId,
    choice: ChosenTurnSettings,
  ) {
    const merged = yield* Ref.modify(chosenSettingsRef, (existing) => {
      const next = { ...existing.get(threadId), ...choice, unsent: true };
      return [next, new Map(existing).set(threadId, next)] as const;
    });
    yield* publishShellChange(threadId, (shell) => applyChosenSettings(shell, merged));
    return { sequence: yield* nextCommandSequence };
  });

  /** The choices the sandbox has not received yet, marked as sent. */
  const takeUnsentSettings = (threadId: ThreadId) =>
    Ref.modify(
      chosenSettingsRef,
      (
        existing,
      ): readonly [TrevizeThreadTurnSettings, ReadonlyMap<ThreadId, ChosenTurnSettings>] => {
        const chosen = existing.get(threadId);
        if (chosen === undefined || !chosen.unsent) return [{}, existing];
        return [
          turnSettingsOf(chosen),
          new Map(existing).set(threadId, { ...chosen, unsent: false }),
        ];
      },
    );

  const dispatchCommand: (
    command: OrchestrationV2Command,
  ) => Effect.Effect<{ readonly sequence: number }, OrchestrationV2DispatchCommandError> =
    Effect.fn("clientRuntime.trevize.cloudSession.dispatchCommand")(function* (
      command: OrchestrationV2Command,
    ) {
      switch (command.type) {
        case "thread.create": {
          if (command.initialMessage && command.initialMessage.attachments.length > 0) {
            return yield* new OrchestrationV2DispatchCommandError({
              commandId: command.commandId,
              commandType: command.type,
              message: "Attachments are not supported in Trevize Cloud threads.",
            });
          }
          if (command.initialMessage) {
            const workspaceId = yield* resolveWorkspaceForProject(command.projectId).pipe(
              Effect.mapError(
                (error) =>
                  new OrchestrationV2DispatchCommandError({
                    commandId: command.commandId,
                    commandType: command.type,
                    message: error.message,
                    cause: error,
                  }),
              ),
            );
            const started = yield* provideHttp(
              startCloudThread(config, {
                workspaceId,
                projectId: command.projectId,
                prompt: command.initialMessage.text,
                providerInstanceId: command.modelSelection.instanceId,
                model: command.modelSelection.model,
                title: command.title,
              }),
            ).pipe(
              Effect.mapError(
                (error) =>
                  new OrchestrationV2DispatchCommandError({
                    commandId: command.commandId,
                    commandType: command.type,
                    message: error.message,
                    cause: error,
                  }),
              ),
            );
            yield* registerStartedThread(started, workspaceId, command.projectId);
            return { sequence: yield* nextCommandSequence };
          }
          yield* Ref.update(pendingCreatesRef, (existing) => {
            const next = new Map(existing);
            next.set(command.threadId, {
              projectId: command.projectId,
              title: command.title,
              modelSelection: command.modelSelection,
            });
            return next;
          });
          return { sequence: yield* nextCommandSequence };
        }

        case "message.dispatch": {
          if (command.attachments.length > 0) {
            return yield* new OrchestrationV2DispatchCommandError({
              commandId: command.commandId,
              commandType: command.type,
              message: "Attachments are not supported in Trevize Cloud threads.",
            });
          }
          const pending = yield* Ref.modify(pendingCreatesRef, (existing) => {
            const found = existing.get(command.threadId);
            if (found === undefined) return [undefined, existing] as const;
            const next = new Map(existing);
            next.delete(command.threadId);
            return [found, next] as const;
          });
          if (pending !== undefined) {
            const workspaceId = yield* resolveWorkspaceForProject(pending.projectId).pipe(
              Effect.mapError(
                (error) =>
                  new OrchestrationV2DispatchCommandError({
                    commandId: command.commandId,
                    commandType: command.type,
                    message: error.message,
                    cause: error,
                  }),
              ),
            );
            const selection = command.modelSelection ?? pending.modelSelection;
            const started = yield* provideHttp(
              startCloudThread(config, {
                workspaceId,
                projectId: pending.projectId,
                prompt: command.text,
                providerInstanceId: selection.instanceId,
                model: selection.model,
                title: pending.title,
              }),
            ).pipe(
              Effect.mapError(
                (error) =>
                  new OrchestrationV2DispatchCommandError({
                    commandId: command.commandId,
                    commandType: command.type,
                    message: error.message,
                    cause: error,
                  }),
              ),
            );
            yield* registerStartedThread(started, workspaceId, pending.projectId);
            return { sequence: yield* nextCommandSequence };
          }

          const mapping = (yield* Ref.get(threadIndexRef)).get(command.threadId);
          const apiThreadId = mapping?.trevizeThreadId ?? command.threadId;
          const mode = resolveDispatchSendMode(command);
          if (command.modelSelection !== undefined) {
            yield* chooseSettings(command.threadId, { modelSelection: command.modelSelection });
          }
          const settings = yield* takeUnsentSettings(command.threadId);
          yield* Ref.update(sentMessageIdsRef, (existing) =>
            new Map(existing).set(messageIdForCommand(command.commandId), command.messageId),
          );
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            sendThreadMessageOnce(config, apiThreadId, {
              prompt: command.text,
              ...(mode !== undefined ? { mode } : {}),
              commandId: command.commandId,
              ...settings,
            }),
          ).pipe(
            // Not delivered: the next message carries the settings again.
            Effect.tapError(() =>
              Object.keys(settings).length > 0
                ? Ref.update(chosenSettingsRef, (existing) => {
                    const chosen = existing.get(command.threadId);
                    return chosen
                      ? new Map(existing).set(command.threadId, { ...chosen, unsent: true })
                      : existing;
                  })
                : Effect.void,
            ),
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        case "runtime-request.respond": {
          if (
            command.attachmentsByQuestionId &&
            Object.keys(command.attachmentsByQuestionId).length > 0
          ) {
            return yield* new OrchestrationV2DispatchCommandError({
              commandId: command.commandId,
              commandType: command.type,
              message: "Attachments are not supported in Trevize Cloud threads.",
            });
          }
          const mapping = (yield* Ref.get(threadIndexRef)).get(command.threadId);
          const apiThreadId = mapping?.trevizeThreadId ?? command.threadId;
          const payload =
            command.decision !== undefined
              ? { decision: command.decision }
              : command.answers !== undefined
                ? extractStringAnswers(command.answers)
                : undefined;
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            respondToThreadOnce(config, apiThreadId, {
              interruptId: command.requestId,
              status: "resolved",
              ...(payload !== undefined ? { payload } : {}),
              commandId: command.commandId,
            }),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        case "thread.user-input.dismiss": {
          const mapping = (yield* Ref.get(threadIndexRef)).get(command.threadId);
          const apiThreadId = mapping?.trevizeThreadId ?? command.threadId;
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            respondToThreadOnce(config, apiThreadId, {
              interruptId: command.requestId,
              status: "cancelled",
              commandId: command.commandId,
            }),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        case "thread.stop":
        case "run.interrupt": {
          const mapping = (yield* Ref.get(threadIndexRef)).get(command.threadId);
          const apiThreadId = mapping?.trevizeThreadId ?? command.threadId;
          yield* provideHttp(stopThread(config, apiThreadId)).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        case "thread.pin":
          return yield* setUserState(command, { pinnedAt: yield* nowIso });
        case "thread.unpin":
          return yield* setUserState(command, { pinnedAt: null });
        case "thread.settle":
          return yield* setUserState(command, {
            settledOverride: "settled",
            settledAt: command.settledAt ? DateTime.formatIso(command.settledAt) : yield* nowIso,
            unsettledAt: null,
          });
        case "thread.unsettle":
          return yield* setUserState(command, {
            settledOverride: "active",
            settledAt: null,
            unsettledAt: command.restoreUnsettledAt ?? (yield* nowIso),
          });
        case "thread.snooze":
          return yield* setUserState(command, {
            snoozedUntil: command.snoozedUntil,
            snoozedAt: yield* nowIso,
          });
        case "thread.unsnooze":
          return yield* setUserState(command, { snoozedUntil: null, snoozedAt: null });
        case "thread.visit":
          return yield* setUserState(command, { lastVisitedAt: command.visitedAt });
        case "thread.mark-unread": {
          // Like Trevize Code: move the read watermark just before the latest activity.
          const shell = (yield* Ref.get(threadShellsRef)).get(command.threadId);
          const latest = shell?.latestRunCompletedAt ?? shell?.updatedAt ?? null;
          return yield* setUserState(command, {
            lastVisitedAt:
              latest === null
                ? null
                : DateTime.formatIso(DateTime.subtract(latest, { milliseconds: 1 })),
          });
        }

        case "thread.model-selection.set":
          return yield* chooseSettings(command.threadId, {
            modelSelection: command.modelSelection,
          });
        case "thread.runtime-mode.set":
          return yield* chooseSettings(command.threadId, { runtimeMode: command.runtimeMode });
        case "thread.interaction-mode.set":
          return yield* chooseSettings(command.threadId, {
            interactionMode: command.interactionMode,
          });

        case "thread.metadata.update": {
          const { type: _type, commandId: _commandId, threadId, title, ...rest } = command;
          const other = Object.entries(rest)
            .filter(([, value]) => value !== undefined)
            .map(([key]) => key);
          if (title === undefined || other.length > 0) {
            return yield* new OrchestrationV2DispatchCommandError({
              commandId: command.commandId,
              commandType: command.type,
              message:
                other.length > 0
                  ? `Trevize Cloud threads cannot change ${other.join(", ")}.`
                  : "Nothing to change.",
            });
          }
          const { apiThreadId, mapping } = yield* apiThreadIdOf(threadId);
          const renamed = yield* retryOnWakeConflict(threadId, mapping?.environmentId ?? null, () =>
            renameThreadOnce(config, apiThreadId, title),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* publishShellChange(threadId, (shell) => ({ ...shell, title: renamed.title }));
          return { sequence: yield* nextCommandSequence };
        }

        case "thread.delete": {
          // A draft that never sent its first message exists only here.
          const draft = yield* Ref.modify(pendingCreatesRef, (existing) => {
            if (!existing.has(command.threadId)) return [false, existing] as const;
            const next = new Map(existing);
            next.delete(command.threadId);
            return [true, next] as const;
          });
          if (draft || command.onlyIfUnused === true) {
            return { sequence: yield* nextCommandSequence };
          }
          const { apiThreadId, mapping } = yield* apiThreadIdOf(command.threadId);
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            deleteThreadOnce(config, apiThreadId),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          const removed = (yield* Ref.get(threadShellsRef)).get(command.threadId);
          yield* Ref.update(threadShellsRef, (existing) => {
            const next = new Map(existing);
            next.delete(command.threadId);
            return next;
          });
          yield* Ref.update(chosenSettingsRef, (existing) => {
            const next = new Map(existing);
            next.delete(command.threadId);
            return next;
          });
          const sequence = yield* nextShellSequence;
          yield* PubSub.publish(shellDirectItemsPubSub, {
            kind: "thread.removed",
            sequence,
            location: removed?.archivedAt != null ? "archive" : "active",
            threadId: command.threadId,
          });
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        // Cloud threads expose no provider sessions (see getThreadProjection).
        case "provider-session.detach":
          return { sequence: yield* nextCommandSequence };

        case "thread.archive":
        case "thread.unarchive": {
          const mapping = (yield* Ref.get(threadIndexRef)).get(command.threadId);
          const apiThreadId = mapping?.trevizeThreadId ?? command.threadId;
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            setThreadArchivedOnce(config, apiThreadId, command.type === "thread.archive"),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationV2DispatchCommandError({
                  commandId: command.commandId,
                  commandType: command.type,
                  message: error.message,
                  cause: error,
                }),
            ),
          );
          yield* PubSub.publish(shellRefreshPubSub, undefined);
          return { sequence: yield* nextCommandSequence };
        }

        default:
          return yield* new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message: `Command "${command.type}" is not supported in Trevize Cloud.`,
          });
      }
    });

  // The cloud session streams thread history but keeps no projection records:
  // callers that read one (stopping provider sessions before a delete) get the
  // thread with no runs or sessions.
  const getThreadProjection = Effect.fn("clientRuntime.trevize.cloudSession.getThreadProjection")(
    function* (input: OrchestrationV2GetThreadProjectionInput) {
      const shell = (yield* Ref.get(threadShellsRef)).get(input.threadId);
      const mapping = (yield* Ref.get(threadIndexRef)).get(input.threadId);
      const projectId = shell?.projectId ?? mapping?.projectId;
      if (shell === undefined || projectId === undefined) {
        return yield* unsupportedRpcError(ORCHESTRATION_V2_WS_METHODS.getThreadProjection);
      }
      const projection = emptyThreadProjection({
        threadId: input.threadId,
        projectId,
        title: shell.title,
        modelSelection: shell.modelSelection,
        now: shell.updatedAt,
      });
      return {
        ...projection,
        thread: { ...projection.thread, createdAt: shell.createdAt, archivedAt: shell.archivedAt },
      };
    },
  );

  // Trevize projects only have a name to change here; their repositories are
  // edited in project settings through the Trevize API.
  const mutateProject: (mutation: ProjectMutation) => Effect.Effect<Project, ProjectMutationError> =
    Effect.fn("clientRuntime.trevize.cloudSession.mutateProject")(function* (
      mutation: ProjectMutation,
    ) {
      const fail = (message: string, cause?: unknown) =>
        new ProjectMutationError({
          commandId: mutation.commandId,
          message,
          ...(cause === undefined ? {} : { cause }),
        });
      if (mutation.type !== "project.update") {
        return yield* fail(`Trevize Cloud projects cannot be changed with "${mutation.type}".`);
      }
      const { type: _type, commandId: _commandId, projectId, title, ...rest } = mutation;
      const unsupported = Object.entries(rest)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key);
      if (unsupported.length > 0 || title === undefined) {
        return yield* fail(
          unsupported.length > 0
            ? `Trevize Cloud projects cannot change ${unsupported.join(", ")}.`
            : "Nothing to change.",
        );
      }
      const known = (yield* Ref.get(projectTitlesRef)).get(projectId);
      const name = known ? trevizeProjectName(title, known) : title;
      const updated = yield* provideHttp(updateProject(config, projectId, { name })).pipe(
        Effect.mapError((error) => fail(error.message, error)),
      );
      yield* PubSub.publish(shellRefreshPubSub, undefined);
      const nowMs = yield* Clock.currentTimeMillis;
      const nowIso = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs)));
      const [shell] = mapTrevizeProjectsToProjectShells({
        projects: [updated],
        workspaces: [],
        repositoriesById: new Map(),
        nowIso,
      });
      if (shell === undefined) return yield* fail("Trevize returned no project.");
      return { ...shell, deletedAt: null };
    });

  const launchThread: (
    input: OrchestrationV2ThreadLaunchInput,
  ) => Effect.Effect<OrchestrationV2ThreadLaunchResult, OrchestrationV2ThreadLaunchError> =
    Effect.fn("clientRuntime.trevize.cloudSession.launchThread")(function* (
      input: OrchestrationV2ThreadLaunchInput,
    ) {
      if (input.initialMessage && input.initialMessage.attachments.length > 0) {
        return yield* new OrchestrationV2ThreadLaunchError({
          commandId: input.commandId,
          projectId: input.projectId,
          message: "Attachments are not supported in Trevize Cloud threads.",
        });
      }
      const workspaceId = yield* resolveWorkspaceForProject(input.projectId).pipe(
        Effect.mapError(
          (error) =>
            new OrchestrationV2ThreadLaunchError({
              commandId: input.commandId,
              projectId: input.projectId,
              message: error.message,
              cause: error,
            }),
        ),
      );
      const prompt = input.initialMessage?.text ?? input.title;
      const started = yield* provideHttp(
        startCloudThread(config, {
          workspaceId,
          projectId: input.projectId,
          prompt,
          providerInstanceId: input.modelSelection.instanceId,
          model: input.modelSelection.model,
          title: input.title,
        }),
      ).pipe(
        Effect.mapError(
          (error) =>
            new OrchestrationV2ThreadLaunchError({
              commandId: input.commandId,
              projectId: input.projectId,
              message: error.message,
              cause: error,
            }),
        ),
      );
      const { runtimeThreadId, projectId } = yield* registerStartedThread(
        started,
        workspaceId,
        input.projectId,
      );
      const nowMs = yield* Clock.currentTimeMillis;
      const sequence = yield* nextCommandSequence;
      return {
        threadId: runtimeThreadId,
        projection: emptyThreadProjection({
          threadId: runtimeThreadId,
          projectId,
          title: started.title?.trim() || input.title,
          modelSelection: input.modelSelection,
          now: DateTime.makeUnsafe(nowMs),
        }),
        resumed: false,
        sequence,
      };
    });

  const forceStopThread: (
    input: OrchestrationV2ForceStopThreadInput,
  ) => Effect.Effect<OrchestrationV2ForceStopThreadResult, OrchestrationV2ForceStopThreadError> =
    Effect.fn("clientRuntime.trevize.cloudSession.forceStopThread")(function* (
      input: OrchestrationV2ForceStopThreadInput,
    ) {
      const mapping = (yield* Ref.get(threadIndexRef)).get(input.threadId);
      const apiThreadId = mapping?.trevizeThreadId ?? input.threadId;
      yield* provideHttp(stopThread(config, apiThreadId)).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2ForceStopThreadError({
              threadId: input.threadId,
              cause,
            }),
        ),
      );
      yield* PubSub.publish(shellRefreshPubSub, undefined);
      return {
        outcome: "killed",
        sharedWithThreadIds: [],
      };
    });

  const subscribeServerConfig = (): Stream.Stream<
    ServerConfigStreamEvent,
    RpcClientError.RpcClientError
  > =>
    Stream.concat(
      Stream.succeed<ServerConfigStreamEvent>({
        version: 1,
        type: "snapshot",
        config: serverConfig,
      }),
      Stream.fromEffect(Deferred.await(closedDeferred)).pipe(
        Stream.mapError(
          (cause) =>
            new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: cause.detail,
                cause,
              }),
            }),
        ),
      ),
    );

  const probe = provideHttp(listWorkspaces(config)).pipe(
    Effect.asVoid,
    Effect.tap(() => bumpInboundFrames),
    Effect.mapError(mapApiErrorToConnectionAttempt),
  );

  const serverProbe = () =>
    provideHttp(listWorkspaces(config)).pipe(
      Effect.flatMap(() => Clock.currentTimeMillis),
      Effect.map((nowMs) => ({
        serverTime: IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs))),
      })),
      Effect.mapError(mapApiErrorToRpcClientError),
    );

  const handlers: Record<string, (...args: ReadonlyArray<never>) => unknown> = {
    [WS_METHODS.serverGetConfig]: () => Effect.succeed(serverConfig),
    [WS_METHODS.serverProbe]: serverProbe,
    [WS_METHODS.subscribeServerConfig]: subscribeServerConfig,
    [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: subscribeShell,
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: subscribeThread as (
      ...args: ReadonlyArray<never>
    ) => unknown,
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: dispatchCommand as (
      ...args: ReadonlyArray<never>
    ) => unknown,
    [WS_METHODS.projectsMutate]: mutateProject as (...args: ReadonlyArray<never>) => unknown,
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: getThreadProjection as (
      ...args: ReadonlyArray<never>
    ) => unknown,
    [WS_METHODS.subscribeVcsStatus]: () =>
      Stream.concat(Stream.succeed(NOT_A_REPOSITORY_STATUS), Stream.never),
    [WS_METHODS.subscribeVcsBranch]: () =>
      Stream.concat(Stream.succeed(NOT_A_REPOSITORY_BRANCH), Stream.never),
    [WS_METHODS.vcsRefreshBranch]: () => Effect.void,
    [WS_METHODS.subscribeWorktreeSetup]: () => Stream.never,
    [WS_METHODS.serverGetProviderRuntimeModeLimits]: () => Effect.succeed(NO_RUNTIME_MODE_LIMITS),
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: launchThread as (
      ...args: ReadonlyArray<never>
    ) => unknown,
    [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: forceStopThread as (
      ...args: ReadonlyArray<never>
    ) => unknown,
  };

  interface ActivePullRequestClient {
    readonly client: WsRpcProtocolClient;
    readonly scope: Scope.Closeable;
  }

  const prClientStateRef = yield* Ref.make<ActivePullRequestClient | null>(null);
  const prClientConnectGate = yield* Semaphore.make(1);

  const defaultMakePullRequestRpcClient = Effect.fn(
    "clientRuntime.trevize.cloudSession.connectPullRequestRpc",
  )(function* (input: PullRequestRpcClientConnectInput) {
    const ticket = yield* issueRemoteWebSocketTicket({
      httpBaseUrl: input.httpBaseUrl,
      bearerToken: input.token,
      use: "rpc",
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.mapError((error): ConnectionAttemptError =>
        error._tag === "EnvironmentAuthInvalidError"
          ? new ConnectionBlockedError({
              reason: "authentication",
              detail: error.message,
              hop: "server",
              via: "direct",
            })
          : new ConnectionTransientError({
              reason: "network",
              detail: error.message,
              hop: "server",
              via: "direct",
            }),
      ),
    );
    const wsUrl = new URL(`${input.wsBaseUrl}/ws`);
    wsUrl.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
    wsUrl.searchParams.set("wsTicket", Redacted.value(ticket.ticket));
    const protocolContext = yield* Layer.build(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Layer.mergeAll(
            Socket.layerWebSocket(wsUrl.toString()).pipe(
              Layer.provide(Socket.layerWebSocketConstructorGlobal),
            ),
            RpcSerialization.layerJson,
          ),
        ),
      ),
    );
    return yield* RpcClient.make(WsRpcClientGroup).pipe(Effect.provide(protocolContext));
  });

  const connectPullRequestRpcClient =
    options.makePullRequestRpcClient ?? defaultMakePullRequestRpcClient;

  const closePullRequestClient = Effect.fn(
    "clientRuntime.trevize.cloudSession.closePullRequestClient",
  )(function* (expected?: ActivePullRequestClient) {
    const toClose = yield* Ref.modify(prClientStateRef, (current) => {
      if (current === null) return [null, null] as const;
      if (expected !== undefined && current !== expected) return [null, current] as const;
      return [current, null] as const;
    });
    if (toClose !== null) {
      yield* Scope.close(toClose.scope, Exit.void).pipe(Effect.ignore);
    }
  });

  const getOrConnectPullRequestClient: Effect.Effect<
    ActivePullRequestClient,
    PullRequestConnectError
  > = prClientConnectGate.withPermits(1)(
    Effect.gen(function* () {
      if (cloudPrServer === null) {
        return yield* unsupportedRpcError("pullRequests");
      }
      const existing = yield* Ref.get(prClientStateRef);
      if (existing !== null) return existing;
      const childScope = yield* Scope.fork(sessionScope, "sequential");
      const maybeClient = yield* connectPullRequestRpcClient({
        httpBaseUrl: cloudPrServer.httpBaseUrl,
        wsBaseUrl: cloudPrServer.wsBaseUrl,
        token: config.apiKey,
      }).pipe(
        Scope.provide(childScope),
        Effect.timeoutOption(pullRequestConnectTimeout),
        Effect.onError(() => Scope.close(childScope, Exit.void).pipe(Effect.ignore)),
        Effect.onInterrupt(() => Scope.close(childScope, Exit.void).pipe(Effect.ignore)),
        Effect.mapError(mapConnectionAttemptToPullRequestError),
      );
      if (Option.isNone(maybeClient)) {
        yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
        return yield* mapConnectionAttemptToPullRequestError(
          new ConnectionTransientError({
            reason: "network",
            detail: "Timed out connecting to Trevize Cloud pull request server.",
            hop: "server",
            via: "direct",
          }),
        );
      }
      const active: ActivePullRequestClient = { client: maybeClient.value, scope: childScope };
      yield* Ref.set(prClientStateRef, active);
      return active;
    }),
  );

  const callPullRequestRpcUnary = (
    method: string,
    args: ReadonlyArray<unknown>,
  ): Effect.Effect<unknown, PullRequestRpcError> => {
    const attempt: (allowRetry: boolean) => Effect.Effect<unknown, PullRequestRpcError> = Effect.fn(
      "clientRuntime.trevize.cloudSession.callPullRequestRpcUnary",
    )(function* (allowRetry: boolean) {
      const active = yield* getOrConnectPullRequestClient;
      return yield* invokePullRequestRpcUnary(active.client, method, args).pipe(
        Effect.catchIf(isRetryablePullRequestTransportError, (error) =>
          closePullRequestClient(active).pipe(
            Effect.andThen(
              allowRetry
                ? Effect.sleep(pullRequestUnaryRetryDelay).pipe(Effect.andThen(attempt(false)))
                : Effect.fail(error),
            ),
          ),
        ),
      );
    });
    return attempt(true);
  };

  const callPullRequestRpcStream = (
    method: string,
    args: ReadonlyArray<unknown>,
  ): Stream.Stream<unknown, PullRequestRpcError> => {
    const sleepBackoff = (failures: number) => {
      const backoffMs = pullRequestStreamBackoffMs(failures);
      return backoffMs > 0 ? Effect.sleep(backoffMs) : Effect.void;
    };
    const connect = (failures: number): Stream.Stream<unknown, PullRequestRpcError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const active = yield* getOrConnectPullRequestClient;
          let emitted = false;
          return invokePullRequestRpcStream(active.client, method, args).pipe(
            Stream.tap(() =>
              Effect.sync(() => {
                emitted = true;
              }),
            ),
            Stream.catch((error) => {
              if (!isRetryablePullRequestTransportError(error)) {
                return Stream.fail(error);
              }
              const nextFailures = emitted ? 0 : failures;
              return Stream.unwrap(
                closePullRequestClient(active).pipe(
                  Effect.andThen(sleepBackoff(nextFailures)),
                  Effect.map(() => connect(nextFailures + 1)),
                ),
              );
            }),
          );
        }).pipe(
          Effect.catchIf(isRetryablePullRequestTransportError, () =>
            sleepBackoff(failures).pipe(Effect.map(() => connect(failures + 1))),
          ),
        ),
      );
    return connect(0);
  };

  const client = new Proxy(handlers, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      if (Object.hasOwn(target, prop)) {
        return target[prop];
      }
      const rpc = WsRpcGroup.requests.get(prop);
      const isStream = rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
      if (cloudPrServer !== null && PULL_REQUEST_WS_METHODS.has(prop)) {
        return isStream
          ? (...args: ReadonlyArray<unknown>) => callPullRequestRpcStream(prop, args)
          : (...args: ReadonlyArray<unknown>) => callPullRequestRpcUnary(prop, args);
      }
      return isStream
        ? () => Stream.fail(unsupportedRpcError(prop))
        : () => Effect.fail(unsupportedRpcError(prop));
    },
  }) as unknown as WsRpcProtocolClient;

  yield* Effect.addFinalizer(() =>
    closePullRequestClient().pipe(
      Effect.andThen(
        Deferred.fail(
          closedDeferred,
          new ConnectionTransientError({
            reason: "transport",
            ...translatableDetail(msg`Trevize Cloud disconnected.`),
            hop: "server",
            via: "direct",
          }),
        ).pipe(Effect.ignore),
      ),
    ),
  );

  return {
    client,
    initialConfig: Effect.succeed(serverConfig),
    subscribeServerConfig,
    ready: Effect.void,
    probe,
    inboundFrames: Ref.get(inboundFramesRef),
    awaitingReply: Effect.succeed(false),
    closed: Deferred.await(closedDeferred),
    wakeProgress,
    threadMapping: (threadId: ThreadId) =>
      Ref.get(threadIndexRef).pipe(Effect.map((map) => Option.fromNullishOr(map.get(threadId)))),
  } satisfies TrevizeCloudSession;
});

/** Convenience helper to build a `TrevizeApiConfig` from a bearer route's URL and token. */
export function cloudApiConfigFromPrepared(input: {
  readonly httpBaseUrl: string;
  readonly token: string;
}): TrevizeApiConfig {
  return {
    baseUrl: TrimmedNonEmptyString.make(input.httpBaseUrl),
    apiKey: input.token,
  };
}
