import {
  DEFAULT_RUNTIME_MODE,
  IsoDateTime,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2ThreadLaunchError,
  ProjectId,
  ProjectMutationError,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ForceStopThreadInput,
  type OrchestrationV2ForceStopThreadResult,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2SubscribeThreadInput,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadLaunchResult,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  type Project,
  type ProjectMutation,
  type ServerConfigStreamEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSchema from "effect/rpc/RpcSchema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import { translatableDetail } from "../errors/translatable.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  TrevizeApiError,
  clampStartPollDelayMs,
  listCloudProviders,
  listProjects,
  listRepositories,
  listWorkspaceThreads,
  listWorkspaces,
  respondToThreadOnce,
  sendThreadMessageOnce,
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

export interface TrevizeCloudSessionOptions {
  readonly config: TrevizeApiConfig;
  readonly wakeups?: Stream.Stream<unknown>;
  readonly pollInterval?: Duration.Input;
  readonly wakeMaxWaitMs?: number;
  readonly wakeProgressRef?: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>
  >;
}

export interface TrevizeCloudSession extends RpcSession {
  readonly wakeProgress: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>
  >;
  readonly threadMapping: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<TrevizeCloudThreadMapping>>;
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
      message: `Trevize Cloud does not support RPC method "${method}".`,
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
  const { config } = options;
  const pollInterval = options.pollInterval ?? DEFAULT_SHELL_POLL_INTERVAL;
  const wakeMaxWaitMs = options.wakeMaxWaitMs ?? DEFAULT_WAKE_MAX_WAIT_MS;

  const wakeProgress =
    options.wakeProgressRef ??
    (yield* SubscriptionRef.make<ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>>(new Map()));
  const threadIndexRef = yield* Ref.make<ReadonlyMap<ThreadId, TrevizeCloudThreadMapping>>(
    new Map(),
  );
  const projectWorkspaceRef = yield* Ref.make<ReadonlyMap<ProjectId, string>>(new Map());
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
              return yield* decodeCloudThreadStreamItem(frame, projectId);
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
          yield* retryOnWakeConflict(command.threadId, mapping?.environmentId ?? null, () =>
            sendThreadMessageOnce(config, apiThreadId, {
              prompt: command.text,
              ...(mode !== undefined ? { mode } : {}),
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

        default:
          return yield* new OrchestrationV2DispatchCommandError({
            commandId: command.commandId,
            commandType: command.type,
            message: `Command "${command.type}" is not supported in Trevize Cloud.`,
          });
      }
    });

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
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: launchThread as (
      ...args: ReadonlyArray<never>
    ) => unknown,
    [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: forceStopThread as (
      ...args: ReadonlyArray<never>
    ) => unknown,
  };

  const client = new Proxy(handlers, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      if (Object.hasOwn(target, prop)) {
        return target[prop];
      }
      const rpc = WsRpcGroup.requests.get(prop);
      const isStream = rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
      return isStream
        ? () => Stream.fail(unsupportedRpcError(prop))
        : () => Effect.fail(unsupportedRpcError(prop));
    },
  }) as unknown as WsRpcProtocolClient;

  yield* Effect.addFinalizer(() =>
    Deferred.fail(
      closedDeferred,
      new ConnectionTransientError({
        reason: "transport",
        ...translatableDetail(msg`Trevize Cloud disconnected.`),
        hop: "server",
        via: "direct",
      }),
    ).pipe(Effect.ignore),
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
