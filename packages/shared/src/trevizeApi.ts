import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type RepositoryIdentity, ThreadId } from "@t3tools/contracts";

/**
 * Client for the Trevize public API (`/api/v1`). Trevize runs T3 servers in
 * cloud sandboxes and acts as a trusted broker: `connect` returns a one-time
 * pairing token that the client redeems against the environment with the
 * ordinary pairing flow (see `./connect.ts`).
 */

export const DEFAULT_TREVIZE_API_URL = "https://app.trevize.dev";

export interface TrevizeApiConfig {
  /** Trevize app origin, e.g. `https://app.trevize.dev`. */
  readonly baseUrl: string;
  /** A Trevize API key (`tvz_…`). */
  readonly apiKey: string;
}

export const TrevizeWorkspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
});
export type TrevizeWorkspace = typeof TrevizeWorkspace.Type;

export const TrevizeRepository = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  fullName: Schema.String,
  private: Schema.Boolean,
});
export type TrevizeRepository = typeof TrevizeRepository.Type;

export const TrevizeEnvironmentStatus = Schema.Literals([
  "provisioning",
  "starting",
  "running",
  "stopped",
  "failed",
  "archived",
]);
export type TrevizeEnvironmentStatus = typeof TrevizeEnvironmentStatus.Type;

/**
 * What an in-flight start is doing. `phase` stays an open string so newer
 * servers can add phases; `recovering` means the start replaced a sandbox
 * that broke on the provider.
 */
export const TrevizeEnvironmentStart = Schema.Struct({
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  phaseStartedAt: Schema.optional(Schema.NullOr(Schema.String)),
  recovering: Schema.optional(Schema.Boolean),
});
export type TrevizeEnvironmentStart = typeof TrevizeEnvironmentStart.Type;

export const TrevizeEnvironment = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  title: Schema.NullOr(Schema.String),
  status: TrevizeEnvironmentStatus,
  /** What runs in the sandbox, `"trevize-code"` today; absent on older servers. */
  runtime: Schema.optional(Schema.String),
  repositoryIds: Schema.Array(Schema.String),
  httpBaseUrl: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastActivityAt: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  /** The space this environment runs for; absent on servers without spaces. */
  spaceId: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * Non-fatal problems, e.g. a sandbox replaced after a provider failure or
   * providers a shared space cannot use.
   */
  warnings: Schema.optional(Schema.Array(Schema.String)),
  /** Start progress while one is in flight; absent on older servers. */
  start: Schema.optional(Schema.NullOr(TrevizeEnvironmentStart)),
  /** When a start last replaced a broken sandbox; absent on older servers. */
  sandboxReplacedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeEnvironment = typeof TrevizeEnvironment.Type;

/**
 * A thread Trevize launched in one of its environments (`GET /threads`).
 * `environmentId` is the Trevize environment id, not the T3 server's.
 * Decoded tolerantly: kinds and statuses are open strings, and the live
 * thread status fields are optional until Trevize reports them.
 */
export const TrevizeThread = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  environmentTitle: Schema.optional(Schema.NullOr(Schema.String)),
  environmentStatus: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceId: Schema.optional(Schema.String),
  runtimeThreadId: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  sourceKind: Schema.String,
  sourceRef: Schema.optional(Schema.NullOr(Schema.String)),
  sourceUrl: Schema.optional(Schema.NullOr(Schema.String)),
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  deepLinkUrl: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  waiting: Schema.optional(Schema.NullOr(Schema.Boolean)),
  pendingRuntimeRequest: Schema.optional(Schema.Unknown),
  archived: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type TrevizeThread = typeof TrevizeThread.Type;

/** A space member's role; owners manage members, viewers only read. */
export const TrevizeSpaceRole = Schema.Literals(["owner", "member", "viewer"]);
export type TrevizeSpaceRole = typeof TrevizeSpaceRole.Type;

/** `private`: only the space's members see it; `workspace`: every workspace member does. */
export const TrevizeSpaceVisibility = Schema.Literals(["private", "workspace"]);
export type TrevizeSpaceVisibility = typeof TrevizeSpaceVisibility.Type;

/**
 * A space (`GET /spaces`): an orchestrator chat plus the environments it runs
 * agents in, all sharing a `/shared` volume. `orchestratorThreadId` is a
 * Trevize thread id, null until Trevize has launched the orchestrator (it
 * does so in the background after the space is created).
 */
export const TrevizeSpace = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  /** A Lucide icon name or an emoji; absent on servers from before space icons. */
  icon: Schema.optional(Schema.NullOr(Schema.String)),
  /** `#rrggbb`; absent on servers from before space icons. */
  color: Schema.optional(Schema.NullOr(Schema.String)),
  instructions: Schema.optional(Schema.NullOr(Schema.String)),
  repositoryIds: Schema.Array(Schema.String),
  orchestratorThreadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
  /** Absent on servers from before the sandbox limit. */
  maxEnvironments: Schema.optional(Schema.Number),
  /** Absent on servers from before space members, where every space is workspace-wide. */
  visibility: Schema.optional(TrevizeSpaceVisibility),
  /** The caller's effective role; absent on servers from before space members. */
  role: Schema.optional(TrevizeSpaceRole),
});
export type TrevizeSpace = typeof TrevizeSpace.Type;

/** A listed member of a space (`GET /spaces/{id}/members`). */
export const TrevizeSpaceMember = Schema.Struct({
  userId: Schema.String,
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  image: Schema.NullOr(Schema.String),
  role: TrevizeSpaceRole,
  addedByUserId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** True for the caller; absent on servers from before it, where `isSelfSpaceMember` falls back. */
  self: Schema.optional(Schema.Boolean),
});
export type TrevizeSpaceMember = typeof TrevizeSpaceMember.Type;

/** An active workspace member, someone a space can add (`GET /workspaces/{id}/members`). */
export const TrevizeWorkspaceMember = Schema.Struct({
  userId: Schema.String,
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  image: Schema.NullOr(Schema.String),
  /** The workspace role, e.g. `admin`; not a space role. */
  role: Schema.String,
});
export type TrevizeWorkspaceMember = typeof TrevizeWorkspaceMember.Type;

const TrevizeConnectReady = Schema.Struct({
  status: Schema.Literal("ready"),
  httpBaseUrl: Schema.String,
  wsBaseUrl: Schema.String,
  pairingToken: Schema.String,
  pairingUrl: Schema.String,
  expiresAt: Schema.String,
  label: Schema.String,
});
export type TrevizeConnectReady = typeof TrevizeConnectReady.Type;

const TrevizeConnectStarting = Schema.Struct({
  status: Schema.Literal("starting"),
  retryAfterSeconds: Schema.Number,
  /** See `TrevizeEnvironmentStart`; absent on older servers. */
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  recovering: Schema.optional(Schema.Boolean),
});

/** Answered for a recently failed environment; connecting again after `retryAfterSeconds` retries the start. */
const TrevizeConnectFailed = Schema.Struct({
  status: Schema.Literal("failed"),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  retryAfterSeconds: Schema.optional(Schema.Number),
});

/**
 * `wake` answers with the environment's progress and never a pairing token.
 * `ready`/`running` mean it is up; unknown statuses are treated as starting.
 */
const TrevizeWakeResult = Schema.Struct({
  status: Schema.String,
  retryAfterSeconds: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  /** See `TrevizeEnvironmentStart`; absent on older servers. */
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  recovering: Schema.optional(Schema.Boolean),
});

/** What a wake reported on one poll, for clients showing progress. */
export interface TrevizeWakeProgress {
  readonly status: string;
  readonly phase: string | null;
  readonly recovering: boolean;
  readonly error: string | null;
}

const TrevizeConnectResult = Schema.Union([
  TrevizeConnectReady,
  TrevizeConnectStarting,
  TrevizeConnectFailed,
]);
export type TrevizeConnectResult = typeof TrevizeConnectResult.Type;

const WorkspacesResponse = Schema.Struct({
  items: Schema.Array(TrevizeWorkspace),
});
const RepositoriesResponse = Schema.Struct({
  items: Schema.Array(TrevizeRepository),
});
const EnvironmentsResponse = Schema.Struct({
  environments: Schema.Array(TrevizeEnvironment),
});
const ThreadsResponse = Schema.Struct({
  threads: Schema.Array(TrevizeThread),
});
const SpacesResponse = Schema.Struct({
  spaces: Schema.Array(TrevizeSpace),
});
const SpaceMembersResponse = Schema.Struct({
  members: Schema.Array(TrevizeSpaceMember),
});
const WorkspaceMembersResponse = Schema.Struct({
  members: Schema.Array(TrevizeWorkspaceMember),
});
const RemovedSpaceMember = Schema.Struct({ removed: Schema.Boolean });
/** Both the public-API auth middleware (`{ error: { message } }`) and oRPC (`{ message }`) shapes. */
const ErrorBody = Schema.Struct({
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
});

export class TrevizeApiError extends Schema.TaggedError<TrevizeApiError>()("TrevizeApiError", {
  reason: Schema.Literals(["unauthorized", "network", "request", "decode", "timeout", "failed"]),
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

/** No Trevize workspace with environments has all of `repositoryIds` connected. */
export class TrevizeRepositoryNotConnectedError extends Schema.TaggedError<TrevizeRepositoryNotConnectedError>()(
  "TrevizeRepositoryNotConnectedError",
  {
    repositoryIds: Schema.Array(Schema.String),
    /** Where to connect them: the default workspace's GitHub settings on Trevize. */
    connectUrl: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return this.repositoryIds.length === 1
      ? `Repository ${this.repositoryIds[0]} is not connected to any of your Trevize workspaces.`
      : `None of your Trevize workspaces has all of ${this.repositoryIds.join(", ")} connected.`;
  }
}

export function normalizeTrevizeBaseUrl(value: string): string {
  const trimmed = value.trim() || DEFAULT_TREVIZE_API_URL;
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  return url.origin;
}

function apiUrl(config: TrevizeApiConfig, path: string): string {
  return `${normalizeTrevizeBaseUrl(config.baseUrl)}/api/v1${path}`;
}

const decodeErrorBody = Schema.decodeUnknownEffect(ErrorBody);

const failureFromResponse = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(decodeErrorBody),
    Effect.map((body) => body.error?.message ?? body.message ?? null),
    Effect.orElseSucceed(() => null),
    Effect.flatMap((detail) =>
      Effect.fail(
        new TrevizeApiError({
          reason: response.status === 401 || response.status === 403 ? "unauthorized" : "request",
          status: response.status,
          message: detail ?? `Trevize answered with HTTP ${response.status}.`,
        }),
      ),
    ),
  );

/** Sends an authenticated request; any HTTP status is a success here. */
const send = Effect.fn("trevizeApi.send")(function* (
  config: TrevizeApiConfig,
  request: HttpClientRequest.HttpClientRequest,
) {
  const client = yield* HttpClient.HttpClient;
  return yield* client
    .execute(
      request.pipe(
        HttpClientRequest.bearerToken(config.apiKey.trim()),
        HttpClientRequest.acceptJson,
      ),
    )
    .pipe(
      // Trevize's CORS policy does not allow `traceparent`/`b3`, so a
      // propagated trace header would fail the browser preflight.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(
        (cause) =>
          new TrevizeApiError({
            reason: "network",
            message: `Could not reach Trevize: ${cause.message}`,
          }),
      ),
    );
});

const decodeResponse = <S extends Schema.Constraint>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S,
) =>
  response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(
      (cause) =>
        new TrevizeApiError({
          reason: "decode",
          status: response.status,
          message: `Unexpected response from Trevize: ${cause.message}`,
        }),
    ),
  );

const execute = Effect.fn("trevizeApi.execute")(function* <S extends Schema.Constraint>(
  config: TrevizeApiConfig,
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
) {
  const response = yield* send(config, request);
  if (response.status < 200 || response.status >= 300) {
    return yield* failureFromResponse(response);
  }
  return yield* decodeResponse(response, schema);
});

export const listWorkspaces = Effect.fn("trevizeApi.listWorkspaces")(function* (
  config: TrevizeApiConfig,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, "/workspaces")),
    WorkspacesResponse,
  );
  return body.items;
});

export const listRepositories = Effect.fn("trevizeApi.listRepositories")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(
      apiUrl(config, `/workspaces/${encodeURIComponent(workspaceId)}/repositories`),
    ),
    RepositoriesResponse,
  );
  return body.items;
});

export const listEnvironments = Effect.fn("trevizeApi.listEnvironments")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, "/environments")).pipe(
      HttpClientRequest.setUrlParam("workspaceId", workspaceId),
    ),
    EnvironmentsResponse,
  );
  return body.environments;
});

export const getEnvironment = Effect.fn("trevizeApi.getEnvironment")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/environments/${encodeURIComponent(environmentId)}`)),
    TrevizeEnvironment,
  );
});

export const createEnvironment = Effect.fn("trevizeApi.createEnvironment")(function* (
  config: TrevizeApiConfig,
  input: {
    readonly workspaceId: string;
    readonly repositoryIds: ReadonlyArray<string>;
    readonly title?: string;
  },
) {
  const title = input.title?.trim();
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, "/environments")).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        workspaceId: input.workspaceId,
        repositoryIds: input.repositoryIds,
        ...(title ? { title } : {}),
      }),
    ),
    TrevizeEnvironment,
  );
});

export const stopEnvironment = Effect.fn("trevizeApi.stopEnvironment")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(
      apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/stop`),
    ),
    TrevizeEnvironment,
  );
});

/**
 * Gives up on an in-flight start and starts the environment again (Trevize
 * fails and cancels the stuck attempt). `false` from a Trevize without
 * `restart` (HTTP 404); poll with {@link wakeWhenReady} either way.
 */
export const restartEnvironment = Effect.fn("trevizeApi.restartEnvironment")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(
      apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/restart`),
    ),
    TrevizeWakeResult,
  ).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeed(false),
    ),
  );
});

/** Stops the environment's sandbox for good and hides it from listings. */
export const archiveEnvironment = Effect.fn("trevizeApi.archiveEnvironment")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(
      apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/archive`),
    ),
    TrevizeEnvironment,
  );
});

/** One `connect` call. Wakes a stopped environment and may answer `starting`. */
export const requestConnect = Effect.fn("trevizeApi.requestConnect")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(
      apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/connect`),
    ),
    TrevizeConnectResult,
  );
});

/** Long enough for a cold sandbox to clone its repositories and start T3. */
const DEFAULT_CONNECT_MAX_WAIT_MS = 5 * 60_000;
const MIN_RETRY_SECONDS = 1;
const MAX_RETRY_SECONDS = 15;
/** Used when `wake` answers a non-final status without `retryAfterSeconds`. */
const DEFAULT_WAKE_RETRY_SECONDS = 2;

/**
 * Calls `connect` until the environment is ready, honouring `retryAfterSeconds`
 * (clamped to 1–15s), and fails with a `timeout` error once `maxWaitMs` would
 * be exceeded.
 */
export const connectWhenReady = Effect.fn("trevizeApi.connectWhenReady")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
  options?: { readonly maxWaitMs?: number },
) {
  const maxWaitMs = options?.maxWaitMs ?? DEFAULT_CONNECT_MAX_WAIT_MS;
  const startedAt = yield* Clock.currentTimeMillis;
  while (true) {
    const result = yield* requestConnect(config, environmentId);
    if (result.status === "ready") {
      return result;
    }
    if (result.status === "failed") {
      return yield* new TrevizeApiError({
        reason: "failed",
        message: result.error
          ? `The Trevize environment failed to start: ${result.error}`
          : "The Trevize environment failed to start. Try connecting again in a minute.",
      });
    }
    const delayMs =
      Math.min(MAX_RETRY_SECONDS, Math.max(MIN_RETRY_SECONDS, result.retryAfterSeconds)) * 1000;
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    if (elapsedMs + delayMs > maxWaitMs) {
      return yield* new TrevizeApiError({
        reason: "timeout",
        message: "The Trevize environment is still starting. Try connecting again in a minute.",
      });
    }
    yield* Effect.sleep(Duration.millis(delayMs));
  }
});

/**
 * Calls `wake` until the environment is running, like `connectWhenReady` but
 * without minting a pairing token: the client's saved credential still works.
 * Servers without `wake` (HTTP 404) fall back to `connectWhenReady`, whose
 * token is dropped.
 */
export const wakeWhenReady = Effect.fn("trevizeApi.wakeWhenReady")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
  options?: {
    readonly maxWaitMs?: number;
    /** Told what each poll answered, e.g. to show the start's progress. */
    readonly onProgress?: (progress: TrevizeWakeProgress) => Effect.Effect<void>;
  },
) {
  const maxWaitMs = options?.maxWaitMs ?? DEFAULT_CONNECT_MAX_WAIT_MS;
  const startedAt = yield* Clock.currentTimeMillis;
  while (true) {
    const result = yield* execute(
      config,
      HttpClientRequest.post(
        apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/wake`),
      ),
      TrevizeWakeResult,
    ).pipe(
      Effect.asSome,
      // An older Trevize without `wake`.
      Effect.catchIf(
        (error) => error.status === 404,
        () => Effect.succeedNone,
      ),
    );
    if (Option.isNone(result)) {
      const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
      yield* connectWhenReady(config, environmentId, {
        maxWaitMs: Math.max(0, maxWaitMs - elapsedMs),
      });
      return;
    }
    const wake = result.value;
    if (options?.onProgress) {
      yield* options.onProgress({
        status: wake.status,
        phase: wake.phase ?? null,
        recovering: wake.recovering ?? false,
        error: wake.error ?? null,
      });
    }
    if (wake.status === "ready" || wake.status === "running") return;
    if (wake.status === "failed") {
      return yield* new TrevizeApiError({
        reason: "failed",
        message: wake.error
          ? `The Trevize environment failed to start: ${wake.error}`
          : "The Trevize environment failed to start. Try waking it again in a minute.",
      });
    }
    const delayMs =
      Math.min(
        MAX_RETRY_SECONDS,
        Math.max(MIN_RETRY_SECONDS, wake.retryAfterSeconds ?? DEFAULT_WAKE_RETRY_SECONDS),
      ) * 1000;
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    if (elapsedMs + delayMs > maxWaitMs) {
      return yield* new TrevizeApiError({
        reason: "timeout",
        message: "The Trevize environment is still starting. Try again in a minute.",
      });
    }
    yield* Effect.sleep(Duration.millis(delayMs));
  }
});

/** Only the runtime thread id matters to the client: it opens the thread with it. */
const DispatchedThread = Schema.Struct({ threadId: ThreadId });
const SentThreadMessage = Schema.Struct({ threadId: Schema.String });

export interface TrevizeThreadDispatchInput {
  /** `owner/repo` or a Trevize repository id; must be one of the environment's. */
  readonly repositoryId: string;
  readonly prompt: string;
  /** A T3 provider instance id, e.g. `codex`; the environment's default otherwise. */
  readonly providerInstanceId?: string;
  readonly model?: string;
  /** Makes retries idempotent: a repeat returns the thread the first call started. */
  readonly dispatchKey?: string;
  /** The branch to work on; the repository's default branch otherwise. */
  readonly branch?: string;
  /** Run in its own git worktree (Trevize's default) or in the checkout itself. */
  readonly worktree?: boolean;
}

/** How long a just-connected environment may keep answering 409 before launching gives up. */
const DISPATCH_MAX_WAIT_MS = 60_000;
const DISPATCH_RETRY_MS = 2_000;

/**
 * Starts a thread with a first prompt in an environment. Trevize answers 409
 * while the environment is not running yet, so that is retried briefly; pass
 * a `dispatchKey` so a retry never starts a second thread.
 */
export const dispatchThread = Effect.fn("trevizeApi.dispatchThread")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
  input: TrevizeThreadDispatchInput,
) {
  const request = HttpClientRequest.post(
    apiUrl(config, `/environments/${encodeURIComponent(environmentId)}/threads`),
  ).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      repositoryId: input.repositoryId,
      prompt: input.prompt,
      ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.dispatchKey ? { dispatchKey: input.dispatchKey } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
    }),
  );
  return yield* retryWhileStarting(execute(config, request, DispatchedThread));
});

/** Retries a call Trevize answers with 409 while its environment is not running yet. */
const retryWhileStarting = Effect.fn("trevizeApi.retryWhileStarting")(function* <A, R>(
  call: Effect.Effect<A, TrevizeApiError, R>,
) {
  const startedAt = yield* Clock.currentTimeMillis;
  while (true) {
    const result = yield* call.pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.status === 409,
        () => Effect.succeedNone,
      ),
    );
    if (Option.isSome(result)) return result.value;
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    if (elapsedMs + DISPATCH_RETRY_MS > DISPATCH_MAX_WAIT_MS) {
      return yield* new TrevizeApiError({
        reason: "timeout",
        message: "The Trevize environment is still starting. Try again in a minute.",
      });
    }
    yield* Effect.sleep(Duration.millis(DISPATCH_RETRY_MS));
  }
});

/**
 * Sends a follow-up prompt to a thread (Trevize id or runtime thread id), like
 * the composer: it starts a run when the thread is idle and otherwise steers or
 * queues behind the active run.
 */
export const sendThreadMessage = Effect.fn("trevizeApi.sendThreadMessage")(function* (
  config: TrevizeApiConfig,
  threadId: string,
  prompt: string,
) {
  const request = HttpClientRequest.post(
    apiUrl(config, `/threads/${encodeURIComponent(threadId)}/messages`),
  ).pipe(HttpClientRequest.bodyJsonUnsafe({ prompt }));
  yield* retryWhileStarting(execute(config, request, SentThreadMessage));
});

/**
 * Every thread Trevize launched in one workspace, newest first. Spaces group
 * them by their environment's `spaceId`.
 */
export const listWorkspaceThreads = Effect.fn("trevizeApi.listWorkspaceThreads")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, "/threads")).pipe(
      HttpClientRequest.setUrlParam("workspaceId", workspaceId),
    ),
    ThreadsResponse,
  );
  return body.threads;
});

/**
 * The workspace's spaces, or none when spaces are unavailable to it: Trevize
 * answers 404 unless the workspace has the `environments` flag, and older servers do
 * not know the route at all.
 */
export const listSpaces = Effect.fn("trevizeApi.listSpaces")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, "/spaces")).pipe(
      HttpClientRequest.setUrlParam("workspaceId", workspaceId),
    ),
    SpacesResponse,
  ).pipe(
    Effect.map((body) => body.spaces),
    Effect.asSome,
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeedNone,
    ),
  );
});

export interface TrevizeOrchestratorModel {
  /** A T3 provider driver kind, e.g. `codex`. */
  readonly provider: string;
  readonly model: string;
}

export interface TrevizeSpaceInput {
  readonly workspaceId: string;
  readonly name: string;
  readonly instructions?: string;
  /** `owner/repo` slugs or Trevize repository ids. */
  readonly repositoryIds: ReadonlyArray<string>;
  /** Most sandboxes the space runs at once, 1–32. */
  readonly maxEnvironments?: number;
  /** The orchestrator's model; Trevize launches it with the space. */
  readonly orchestratorModel?: TrevizeOrchestratorModel | null;
  /** Who sees the space; Trevize defaults to `private`. */
  readonly visibility?: TrevizeSpaceVisibility;
}

/** Creates a space. Trevize launches its orchestrator in the background. */
export const createSpace = Effect.fn("trevizeApi.createSpace")(function* (
  config: TrevizeApiConfig,
  input: TrevizeSpaceInput,
) {
  const instructions = input.instructions?.trim();
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, "/spaces")).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        workspaceId: input.workspaceId,
        name: input.name.trim(),
        repositoryIds: input.repositoryIds,
        ...(instructions ? { instructions } : {}),
        ...(input.maxEnvironments === undefined ? {} : { maxEnvironments: input.maxEnvironments }),
        ...(input.visibility === undefined ? {} : { visibility: input.visibility }),
        ...(input.orchestratorModel
          ? {
              orchestrator: {
                provider: input.orchestratorModel.provider,
                model: input.orchestratorModel.model,
              },
            }
          : {}),
      }),
    ),
    TrevizeSpace,
  );
});

/** Fields a space's settings can change; `null` resets `icon`, `color` and `instructions`. */
export interface TrevizeSpacePatch {
  readonly name?: string;
  readonly icon?: string | null;
  readonly color?: string | null;
  readonly instructions?: string | null;
  readonly maxEnvironments?: number;
  /** Owners only. */
  readonly visibility?: TrevizeSpaceVisibility;
}

export const updateSpace = Effect.fn("trevizeApi.updateSpace")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
  patch: TrevizeSpacePatch,
) {
  return yield* execute(
    config,
    HttpClientRequest.patch(apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}`)).pipe(
      HttpClientRequest.bodyJsonUnsafe(patch),
    ),
    TrevizeSpace,
  );
});

export const archiveSpace = Effect.fn("trevizeApi.archiveSpace")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}/archive`)),
    TrevizeSpace,
  );
});

const spaceMemberUrl = (config: TrevizeApiConfig, spaceId: string, userId: string) =>
  apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(userId)}`);

/** A space's listed members, owners first. In a workspace-wide space everyone else is a member too. */
export const listSpaceMembers = Effect.fn("trevizeApi.listSpaceMembers")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}/members`)),
    SpaceMembersResponse,
  );
  return body.members;
});

/** Adds a workspace member to a space or changes their role. Owners only. */
export const setSpaceMember = Effect.fn("trevizeApi.setSpaceMember")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
  userId: string,
  role: TrevizeSpaceRole,
) {
  return yield* execute(
    config,
    HttpClientRequest.put(spaceMemberUrl(config, spaceId, userId)).pipe(
      HttpClientRequest.bodyJsonUnsafe({ role }),
    ),
    TrevizeSpaceMember,
  );
});

/** Removes someone from a space; anyone may remove themselves. */
export const removeSpaceMember = Effect.fn("trevizeApi.removeSpaceMember")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
  userId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.delete(spaceMemberUrl(config, spaceId, userId)),
    RemovedSpaceMember,
  );
  return body.removed;
});

/** The workspace's active members, whom its spaces can add. */
export const listWorkspaceMembers = Effect.fn("trevizeApi.listWorkspaceMembers")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/workspaces/${encodeURIComponent(workspaceId)}/members`)),
    WorkspaceMembersResponse,
  );
  return body.members;
});

/**
 * The `owner/repo` slug Trevize clones a project from, or null when the
 * project has no GitHub remote. A fork's own remote wins over its upstream,
 * since that is where agents push.
 */
export function githubRepositorySlug(
  identity: RepositoryIdentity | null | undefined,
): string | null {
  if (!identity) return null;
  const key = identity.origin?.canonicalKey ?? identity.canonicalKey;
  // Canonical keys are `host/owner/repo`, lowercased.
  const [host, owner, repo, ...rest] = key.split("/").filter(Boolean);
  if (host !== "github.com" || !owner || !repo || rest.length > 0) return null;
  return `${owner}/${repo}`;
}
