import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { type ProviderOptionSelection, ThreadId } from "@t3tools/contracts";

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
  logo: Schema.optional(Schema.NullOr(Schema.String)),
  role: Schema.optional(Schema.String),
  isOwner: Schema.optional(Schema.Boolean),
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
  /** The project this environment belongs to; absent on older servers. */
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  /** The cloud environment version backing this environment; absent on older servers. */
  cloudEnvironmentVersionId: Schema.optional(Schema.NullOr(Schema.String)),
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

export const TrevizeThreadPullRequest = Schema.Struct({
  url: Schema.String,
  /** Open string (`open`, `draft`, `merged`, `closed`, `unknown`, …) so future states decode. */
  state: Schema.String,
});
export type TrevizeThreadPullRequest = typeof TrevizeThreadPullRequest.Type;

/**
 * A thread Trevize launched in one of its environments (`GET /threads`).
 * `environmentId` is the Trevize environment id, not the T3 server's.
 * Decoded tolerantly: kinds and statuses are open strings, and the live
 * thread status fields are optional until Trevize reports them.
 */
/** The calling user's own triage state for a thread; every field is optional to set. */
export const TrevizeThreadUserState = Schema.Struct({
  pinnedAt: Schema.NullOr(Schema.String),
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])),
  settledAt: Schema.NullOr(Schema.String),
  unsettledAt: Schema.NullOr(Schema.String),
  snoozedUntil: Schema.NullOr(Schema.String),
  snoozedAt: Schema.NullOr(Schema.String),
  lastVisitedAt: Schema.NullOr(Schema.String),
});
export type TrevizeThreadUserState = typeof TrevizeThreadUserState.Type;

export const TrevizeThread = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  environmentTitle: Schema.optional(Schema.NullOr(Schema.String)),
  environmentStatus: Schema.optional(Schema.NullOr(Schema.String)),
  environmentVisibility: Schema.optional(Schema.String),
  environmentKind: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  cloudEnvironmentVersionId: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceId: Schema.optional(Schema.String),
  runtimeThreadId: Schema.String,
  runtimeProjectId: Schema.optional(Schema.NullOr(Schema.String)),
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
  activeRunId: Schema.optional(Schema.NullOr(Schema.String)),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
  pullRequestUrls: Schema.optional(Schema.Array(Schema.String)),
  pullRequests: Schema.optional(Schema.Array(TrevizeThreadPullRequest)),
  pendingRuntimeRequest: Schema.optional(Schema.Unknown),
  archived: Schema.optional(Schema.NullOr(Schema.Boolean)),
  /** Older Trevize servers omit it. */
  userState: Schema.optional(Schema.NullOr(TrevizeThreadUserState)),
});
export type TrevizeThread = typeof TrevizeThread.Type;

export const TrevizeProjectRepository = Schema.Struct({
  repositoryId: Schema.String,
  folder: Schema.optional(Schema.NullOr(Schema.String)),
  /** `owner/repo`; older Trevize servers omit it. */
  fullName: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeProjectRepository = typeof TrevizeProjectRepository.Type;

export const TrevizeProject = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  icon: Schema.optional(Schema.NullOr(Schema.String)),
  repositories: Schema.Array(TrevizeProjectRepository),
  visibility: Schema.optional(Schema.String),
  cloudEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  createdByUserId: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeProject = typeof TrevizeProject.Type;

export const TrevizeThreadHistoryItem = Schema.Struct({
  sequence: Schema.Number,
  kind: Schema.Literals(["snapshot", "event"]),
  item: Schema.Unknown,
});
export type TrevizeThreadHistoryItem = typeof TrevizeThreadHistoryItem.Type;

export const TrevizeThreadHistory = Schema.Struct({
  protocolVersion: Schema.NullOr(Schema.Number),
  items: Schema.Array(TrevizeThreadHistoryItem),
});
export type TrevizeThreadHistory = typeof TrevizeThreadHistory.Type;

export const TrevizeThreadEventFrame = Schema.Struct({
  protocolVersion: Schema.Number,
  sequence: Schema.Number,
  kind: Schema.Literals(["snapshot", "event"]),
  item: Schema.Unknown,
});
export type TrevizeThreadEventFrame = typeof TrevizeThreadEventFrame.Type;

export const TrevizeCloudProviderModel = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
});
export type TrevizeCloudProviderModel = typeof TrevizeCloudProviderModel.Type;

export const TrevizeCloudProvider = Schema.Struct({
  providerInstanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.String,
  available: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
  defaultModel: Schema.NullOr(Schema.String),
  models: Schema.NullOr(Schema.Array(TrevizeCloudProviderModel)),
});
export type TrevizeCloudProvider = typeof TrevizeCloudProvider.Type;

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
const ProjectsResponse = Schema.Struct({
  projects: Schema.Array(TrevizeProject),
});
const CloudProvidersResponse = Schema.Struct({
  providers: Schema.Array(TrevizeCloudProvider),
});
const RemovedSpaceMember = Schema.Struct({ removed: Schema.Boolean });
const ErrorBodyData = Schema.Struct({
  retryAfterSeconds: Schema.optional(Schema.Number),
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  recovering: Schema.optional(Schema.Boolean),
});
const ErrorBodyDetail = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
/** Both the public-API auth middleware (`{ error: { code, message } }`) and oRPC (`{ code, message }`) shapes. */
const ErrorBody = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Union([Schema.String, ErrorBodyDetail])),
  data: Schema.optional(ErrorBodyData),
  retryAfterSeconds: Schema.optional(Schema.Number),
});

export class TrevizeApiError extends Schema.TaggedError<TrevizeApiError>()("TrevizeApiError", {
  reason: Schema.Literals(["unauthorized", "network", "request", "decode", "timeout", "failed"]),
  message: Schema.String,
  code: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Number),
  retryAfterSeconds: Schema.optional(Schema.Number),
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  recovering: Schema.optional(Schema.Boolean),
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
    Effect.map((body) => {
      const errorObject = typeof body.error === "object" && body.error !== null ? body.error : null;
      const errorString = typeof body.error === "string" ? body.error : null;
      return {
        code: errorObject?.code ?? body.code ?? errorString ?? undefined,
        detail: errorObject?.message ?? body.message ?? errorString ?? null,
        retryAfterSeconds: body.data?.retryAfterSeconds ?? body.retryAfterSeconds,
        phase: body.data?.phase,
        recovering: body.data?.recovering,
      };
    }),
    Effect.orElseSucceed(() => ({
      code: undefined,
      detail: null,
      retryAfterSeconds: undefined,
      phase: undefined,
      recovering: undefined,
    })),
    Effect.flatMap(({ code, detail, retryAfterSeconds, phase, recovering }) =>
      Effect.fail(
        new TrevizeApiError({
          reason: response.status === 401 || response.status === 403 ? "unauthorized" : "request",
          status: response.status,
          message: detail ?? `Trevize answered with HTTP ${response.status}.`,
          ...(code !== undefined ? { code } : {}),
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
          ...(phase !== undefined ? { phase } : {}),
          ...(recovering !== undefined ? { recovering } : {}),
        }),
      ),
    ),
  );

/** Sends an authenticated request; any HTTP status is a success here. */
const send = Effect.fn("clientRuntime.trevize.send")(function* (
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

const execute = Effect.fn("clientRuntime.trevize.execute")(function* <S extends Schema.Constraint>(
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

export const listWorkspaces = Effect.fn("clientRuntime.trevize.listWorkspaces")(function* (
  config: TrevizeApiConfig,
) {
  const body = yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, "/workspaces")),
    WorkspacesResponse,
  );
  return body.items;
});

export const listRepositories = Effect.fn("clientRuntime.trevize.listRepositories")(function* (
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

export const listEnvironments = Effect.fn("clientRuntime.trevize.listEnvironments")(function* (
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

export const getEnvironment = Effect.fn("clientRuntime.trevize.getEnvironment")(function* (
  config: TrevizeApiConfig,
  environmentId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/environments/${encodeURIComponent(environmentId)}`)),
    TrevizeEnvironment,
  );
});

export const createEnvironment = Effect.fn("clientRuntime.trevize.createEnvironment")(function* (
  config: TrevizeApiConfig,
  input: {
    readonly workspaceId: string;
    readonly repositoryIds: ReadonlyArray<string>;
    readonly title?: string;
    readonly projectId?: string;
  },
) {
  const title = input.title?.trim();
  const projectId = input.projectId?.trim();
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, "/environments")).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        workspaceId: input.workspaceId,
        repositoryIds: input.repositoryIds,
        ...(title ? { title } : {}),
        ...(projectId ? { projectId } : {}),
      }),
    ),
    TrevizeEnvironment,
  );
});

export const stopEnvironment = Effect.fn("clientRuntime.trevize.stopEnvironment")(function* (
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
export const restartEnvironment = Effect.fn("clientRuntime.trevize.restartEnvironment")(function* (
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
export const archiveEnvironment = Effect.fn("clientRuntime.trevize.archiveEnvironment")(function* (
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
const requestConnect = Effect.fn("clientRuntime.trevize.requestConnect")(function* (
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
const MIN_START_POLL_MS = 250;
/** Progressive poll intervals so waking sandboxes connect quickly without busy-polling cold starts. */
const START_POLL_RAMP_MS = [250, 400, 600, 1_000] as const;

function clampStartPollDelayMs(retryAfterSeconds: number | undefined, attempt = 0): number {
  const rampMs = START_POLL_RAMP_MS[Math.min(attempt, START_POLL_RAMP_MS.length - 1)]!;
  if (retryAfterSeconds === undefined || !Number.isFinite(retryAfterSeconds)) {
    return rampMs;
  }
  const hintedMs = Math.round(retryAfterSeconds * 1_000);
  return Math.min(rampMs, Math.max(MIN_START_POLL_MS, hintedMs));
}

/**
 * Calls `connect` until the environment is ready, polling progressively
 * (250ms -> 400ms -> 600ms -> 1s, clamped to server hints when shorter), and
 * fails with a `timeout` error once `maxWaitMs` would be exceeded.
 */
export const connectWhenReady = Effect.fn("clientRuntime.trevize.connectWhenReady")(function* (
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
  let pollAttempt = 0;
  while (true) {
    const result = yield* requestConnect(config, environmentId);
    if (result.status === "ready") {
      if (options?.onProgress) {
        yield* options.onProgress({
          status: "ready",
          phase: null,
          recovering: false,
          error: null,
        });
      }
      return result;
    }
    if (result.status === "failed") {
      if (options?.onProgress) {
        yield* options.onProgress({
          status: "failed",
          phase: null,
          recovering: false,
          error: result.error ?? null,
        });
      }
      return yield* new TrevizeApiError({
        reason: "failed",
        message: result.error
          ? `The Trevize environment failed to start: ${result.error}`
          : "The Trevize environment failed to start. Try connecting again in a minute.",
      });
    }
    if (options?.onProgress) {
      yield* options.onProgress({
        status: result.status,
        phase: result.phase ?? null,
        recovering: result.recovering ?? false,
        error: null,
      });
    }
    const delayMs = clampStartPollDelayMs(result.retryAfterSeconds, pollAttempt);
    pollAttempt += 1;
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
export const wakeWhenReady = Effect.fn("clientRuntime.trevize.wakeWhenReady")(function* (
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
  let pollAttempt = 0;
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
        ...(options?.onProgress ? { onProgress: options.onProgress } : {}),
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
    const delayMs = clampStartPollDelayMs(wake.retryAfterSeconds, pollAttempt);
    pollAttempt += 1;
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
  /** Images and files of the first message. */
  readonly attachments?: ReadonlyArray<TrevizeDispatchAttachment>;
}

/** An attachment of a dispatched thread's first message, its bytes as base64. */
export interface TrevizeDispatchAttachment {
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64: string;
}

/** How long a just-connected environment may keep answering 409 before launching gives up. */
const DISPATCH_MAX_WAIT_MS = 60_000;
const DISPATCH_RETRY_MS = 1_000;

/**
 * Starts a thread with a first prompt in an environment. Trevize answers 409
 * while the environment is not running yet, so that is retried briefly; pass
 * a `dispatchKey` so a retry never starts a second thread.
 */
export const dispatchThread = Effect.fn("clientRuntime.trevize.dispatchThread")(function* (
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
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    }),
  );
  return yield* retryWhileStarting(execute(config, request, DispatchedThread));
});

/** Retries a call Trevize answers with 409 while its environment is not running yet. */
const retryWhileStarting = Effect.fn("clientRuntime.trevize.retryWhileStarting")(function* <A, R>(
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
export const sendThreadMessage = Effect.fn("clientRuntime.trevize.sendThreadMessage")(function* (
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
 * them by their environment's `spaceId`; `spaceId: "none"` returns only
 * threads outside spaces.
 */
export const listWorkspaceThreads = Effect.fn("clientRuntime.trevize.listWorkspaceThreads")(
  function* (
    config: TrevizeApiConfig,
    workspaceId: string,
    options?: { readonly spaceId?: string },
  ) {
    let request = HttpClientRequest.get(apiUrl(config, "/threads")).pipe(
      HttpClientRequest.setUrlParam("workspaceId", workspaceId),
    );
    if (options?.spaceId !== undefined) {
      request = request.pipe(HttpClientRequest.setUrlParam("spaceId", options.spaceId));
    }
    const body = yield* execute(config, request, ThreadsResponse);
    return body.threads;
  },
);

/**
 * The workspace's spaces, or none when spaces are unavailable to it: Trevize
 * answers 404 unless the workspace has the `environments` flag, and older servers do
 * not know the route at all.
 */
export const listSpaces = Effect.fn("clientRuntime.trevize.listSpaces")(function* (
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
export const createSpace = Effect.fn("clientRuntime.trevize.createSpace")(function* (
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

export const getSpace = Effect.fn("clientRuntime.trevize.getSpace")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}`)),
    TrevizeSpace,
  );
});

export const TrevizeSpaceMessageResult = Schema.Struct({
  threadId: Schema.String,
  deepLinkUrl: Schema.String,
  environmentId: Schema.String,
  launched: Schema.Boolean,
  messageId: Schema.NullOr(Schema.String),
});
export type TrevizeSpaceMessageResult = typeof TrevizeSpaceMessageResult.Type;

export const sendSpaceMessage = Effect.fn("clientRuntime.trevize.sendSpaceMessage")(function* (
  config: TrevizeApiConfig,
  spaceId: string,
  message: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}/messages`)).pipe(
      HttpClientRequest.bodyJsonUnsafe({ message }),
    ),
    TrevizeSpaceMessageResult,
  );
});

const TrevizeSpaceFirstMessageQueued = Schema.Struct({
  status: Schema.Literal("queued"),
  environmentId: Schema.String,
});

const TrevizeSpaceFirstMessageDelivered = Schema.Struct({
  status: Schema.Literal("delivered"),
  threadId: Schema.String,
  deepLinkUrl: Schema.String,
  environmentId: Schema.String,
  launched: Schema.Boolean,
  messageId: Schema.NullOr(Schema.String),
});

const TrevizeSpaceFirstMessageWireResult = Schema.Union([
  TrevizeSpaceFirstMessageQueued,
  TrevizeSpaceFirstMessageDelivered,
]);

export type TrevizeSpaceFirstMessageResult =
  | typeof TrevizeSpaceFirstMessageQueued.Type
  | typeof TrevizeSpaceFirstMessageDelivered.Type
  | { readonly status: "client-queued" };

/**
 * Queues a first user message while a space boots so the server launches the
 * orchestrator directly with it. Treats 409 (waking space, queue full, or
 * unavailable launch workflow) as client-queued, and falls back to
 * `POST /spaces/{id}/messages` on older servers without `/first-message` (404).
 */
export const queueSpaceFirstMessage = Effect.fn("clientRuntime.trevize.queueSpaceFirstMessage")(
  function* (config: TrevizeApiConfig, spaceId: string, message: string) {
    return yield* execute(
      config,
      HttpClientRequest.post(
        apiUrl(config, `/spaces/${encodeURIComponent(spaceId)}/first-message`),
      ).pipe(HttpClientRequest.bodyJsonUnsafe({ message })),
      TrevizeSpaceFirstMessageWireResult,
    ).pipe(
      Effect.catchIf(
        (error) => error.status === 409,
        () => Effect.succeed<TrevizeSpaceFirstMessageResult>({ status: "client-queued" }),
      ),
      Effect.catchIf(
        (error) => error.status === 404,
        () =>
          sendSpaceMessage(config, spaceId, message).pipe(
            Effect.map((delivered): TrevizeSpaceFirstMessageResult => ({
              status: "delivered",
              ...delivered,
            })),
            Effect.catchIf(
              (error) => error.status === 409,
              () => Effect.succeed<TrevizeSpaceFirstMessageResult>({ status: "client-queued" }),
            ),
          ),
      ),
    );
  },
);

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

export const updateSpace = Effect.fn("clientRuntime.trevize.updateSpace")(function* (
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

export const archiveSpace = Effect.fn("clientRuntime.trevize.archiveSpace")(function* (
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
export const listSpaceMembers = Effect.fn("clientRuntime.trevize.listSpaceMembers")(function* (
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
export const setSpaceMember = Effect.fn("clientRuntime.trevize.setSpaceMember")(function* (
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
export const removeSpaceMember = Effect.fn("clientRuntime.trevize.removeSpaceMember")(function* (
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
export const listWorkspaceMembers = Effect.fn("clientRuntime.trevize.listWorkspaceMembers")(
  function* (config: TrevizeApiConfig, workspaceId: string) {
    const body = yield* execute(
      config,
      HttpClientRequest.get(
        apiUrl(config, `/workspaces/${encodeURIComponent(workspaceId)}/members`),
      ),
      WorkspaceMembersResponse,
    );
    return body.members;
  },
);

export const listProjects = Effect.fn("clientRuntime.trevize.listProjects")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
  options?: { readonly includeArchived?: boolean },
) {
  let request = HttpClientRequest.get(apiUrl(config, "/projects")).pipe(
    HttpClientRequest.setUrlParam("workspaceId", workspaceId),
  );
  if (options?.includeArchived) {
    request = request.pipe(HttpClientRequest.setUrlParam("includeArchived", "true"));
  }
  const body = yield* execute(config, request, ProjectsResponse);
  return body.projects;
});

export const getProject = Effect.fn("clientRuntime.trevize.getProject")(function* (
  config: TrevizeApiConfig,
  projectId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(apiUrl(config, `/projects/${encodeURIComponent(projectId)}`)),
    TrevizeProject,
  );
});

export interface TrevizeProjectInput {
  readonly workspaceId: string;
  readonly name: string;
  /** Repositories connected to the workspace, by Trevize id or `owner/repo` name. */
  readonly repositories: ReadonlyArray<string>;
  /** `workspace` lets every member start threads in it; Trevize defaults to `private`. */
  readonly visibility?: "private" | "workspace";
}

/** Creates a project; Trevize gives it a cloud environment with default settings. */
export const createProject = Effect.fn("clientRuntime.trevize.createProject")(function* (
  config: TrevizeApiConfig,
  input: TrevizeProjectInput,
) {
  return yield* execute(
    config,
    HttpClientRequest.post(apiUrl(config, "/projects")).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        workspaceId: input.workspaceId,
        name: input.name,
        repositories: input.repositories.map((repositoryId) => ({ repositoryId, folder: null })),
        ...(input.visibility ? { visibility: input.visibility } : {}),
      }),
    ),
    TrevizeProject,
  );
});

export interface TrevizeProjectPatch {
  readonly name?: string;
  /** A repository is referenced by its Trevize id or its `owner/repo` name. */
  readonly repositories?: ReadonlyArray<{
    readonly repositoryId: string;
    readonly folder: string | null;
  }>;
}

/** Renames a project or replaces its repositories. Creator or workspace admin only. */
export const updateProject = Effect.fn("clientRuntime.trevize.updateProject")(function* (
  config: TrevizeApiConfig,
  projectId: string,
  patch: TrevizeProjectPatch,
) {
  return yield* execute(
    config,
    HttpClientRequest.patch(apiUrl(config, `/projects/${encodeURIComponent(projectId)}`)).pipe(
      HttpClientRequest.bodyJsonUnsafe(patch),
    ),
    TrevizeProject,
  );
});

export interface TrevizeStartCloudThreadInput {
  readonly workspaceId: string;
  readonly projectId?: string;
  readonly repositoryId?: string;
  readonly prompt: string;
  readonly providerInstanceId?: string;
  readonly model?: string;
  readonly title?: string;
  readonly branch?: string;
  readonly visibility?: "private" | "workspace";
}

export const startCloudThread = Effect.fn("clientRuntime.trevize.startCloudThread")(function* (
  config: TrevizeApiConfig,
  input: TrevizeStartCloudThreadInput,
) {
  const title = input.title?.trim();
  const request = HttpClientRequest.post(apiUrl(config, "/threads")).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      workspaceId: input.workspaceId,
      prompt: input.prompt,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
      ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(title ? { title } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.visibility ? { visibility: input.visibility } : {}),
    }),
  );
  return yield* execute(config, request, TrevizeThread);
});

export const getThreadHistory = Effect.fn("clientRuntime.trevize.getThreadHistory")(function* (
  config: TrevizeApiConfig,
  threadId: string,
  options?: { readonly after?: number },
) {
  let request = HttpClientRequest.get(
    apiUrl(config, `/threads/${encodeURIComponent(threadId)}/history`),
  );
  if (options?.after !== undefined) {
    request = request.pipe(HttpClientRequest.setUrlParam("after", String(options.after)));
  }
  return yield* execute(config, request, TrevizeThreadHistory);
});

export type TrevizeThreadMessageMode = "steer" | "queue";

/** Thread settings applied before a message's turn, like the composer's pickers. */
export interface TrevizeThreadTurnSettings {
  readonly modelSelection?: {
    readonly instanceId: string;
    readonly model: string;
    /** Provider options as `[{ id, value }]`, like Trevize Code's model selection. */
    readonly options?: ReadonlyArray<ProviderOptionSelection>;
  };
  readonly runtimeMode?: string;
  readonly interactionMode?: string;
}

export interface TrevizeSendThreadMessageInput extends TrevizeThreadTurnSettings {
  readonly prompt: string;
  readonly mode?: TrevizeThreadMessageMode;
  readonly commandId?: string;
}

export const TrevizeSendThreadMessageResult = Schema.Struct({
  threadId: Schema.String,
  messageId: Schema.optional(Schema.NullOr(Schema.String)),
  commandId: Schema.optional(Schema.NullOr(Schema.String)),
  dispatchMode: Schema.optional(Schema.NullOr(Schema.String)),
  deliveryIntent: Schema.optional(Schema.NullOr(Schema.String)),
  activeRunId: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeSendThreadMessageResult = typeof TrevizeSendThreadMessageResult.Type;

/** Sends one message attempt without retrying 409; callers handle wake progress and retry with the same `commandId`. */
export const sendThreadMessageOnce = Effect.fn("clientRuntime.trevize.sendThreadMessageOnce")(
  function* (config: TrevizeApiConfig, threadId: string, input: TrevizeSendThreadMessageInput) {
    const request = HttpClientRequest.post(
      apiUrl(config, `/threads/${encodeURIComponent(threadId)}/messages`),
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        prompt: input.prompt,
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.commandId ? { commandId: input.commandId } : {}),
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
        ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
      }),
    );
    return yield* execute(config, request, TrevizeSendThreadMessageResult);
  },
);

export type TrevizeApprovalDecision =
  | "accept"
  | "acceptForSession"
  | "acceptAlways"
  | "decline"
  | "cancel";

export interface TrevizeThreadRespondInput {
  readonly interruptId: string;
  readonly status: "resolved" | "cancelled";
  readonly payload?:
    | { readonly decision: TrevizeApprovalDecision }
    | Readonly<Record<string, string | ReadonlyArray<string>>>;
  readonly commandId?: string;
}

export const TrevizeThreadRespondResult = Schema.Struct({
  threadId: Schema.String,
  requestId: Schema.String,
  outcome: Schema.Literals(["resolved", "cancelled"]),
  requestKind: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeThreadRespondResult = typeof TrevizeThreadRespondResult.Type;

export const respondToThreadOnce = Effect.fn("clientRuntime.trevize.respondToThreadOnce")(
  function* (config: TrevizeApiConfig, threadId: string, input: TrevizeThreadRespondInput) {
    const request = HttpClientRequest.post(
      apiUrl(config, `/threads/${encodeURIComponent(threadId)}/respond`),
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        interruptId: input.interruptId,
        status: input.status,
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
        ...(input.commandId ? { commandId: input.commandId } : {}),
      }),
    );
    return yield* execute(config, request, TrevizeThreadRespondResult);
  },
);

export const TrevizeStopThreadResult = Schema.Struct({
  threadId: Schema.String,
  interrupted: Schema.Boolean,
  runId: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  activeRunId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type TrevizeStopThreadResult = typeof TrevizeStopThreadResult.Type;

export const stopThread = Effect.fn("clientRuntime.trevize.stopThread")(function* (
  config: TrevizeApiConfig,
  threadId: string,
) {
  const request = HttpClientRequest.post(
    apiUrl(config, `/threads/${encodeURIComponent(threadId)}/stop`),
  );
  return yield* execute(config, request, TrevizeStopThreadResult);
});

/** Lists cloud providers configured for a workspace; falls back to `[]` when the server returns 404. */
export const listCloudProviders = Effect.fn("clientRuntime.trevize.listCloudProviders")(function* (
  config: TrevizeApiConfig,
  workspaceId: string,
) {
  return yield* execute(
    config,
    HttpClientRequest.get(
      apiUrl(config, `/workspaces/${encodeURIComponent(workspaceId)}/cloud-providers`),
    ),
    CloudProvidersResponse,
  ).pipe(
    Effect.map((body) => body.providers),
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeed<ReadonlyArray<TrevizeCloudProvider>>([]),
    ),
  );
});

interface ParsedSseEvent {
  readonly id: string | null;
  readonly event: string | null;
  readonly data: string;
}

/** Stateful incremental SSE parser for chunked `text/event-stream` responses. */
function createSseParser() {
  let buffer = "";
  let currentId: string | null = null;
  let currentEvent: string | null = null;
  let dataLines: Array<string> = [];

  const flushEvent = (): ParsedSseEvent | null => {
    if (dataLines.length === 0) {
      currentEvent = null;
      return null;
    }
    const parsed: ParsedSseEvent = {
      id: currentId,
      event: currentEvent,
      data: dataLines.join("\n"),
    };
    dataLines = [];
    currentEvent = null;
    return parsed;
  };

  const processLine = (rawLine: string): ParsedSseEvent | null => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) {
      return flushEvent();
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "data") {
      dataLines.push(value);
    } else if (field === "id" && !value.includes("\0")) {
      currentId = value;
    } else if (field === "event") {
      currentEvent = value;
    }
    return null;
  };

  return {
    push(chunk: string): ReadonlyArray<ParsedSseEvent> {
      buffer += chunk;
      const emitted: Array<ParsedSseEvent> = [];
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const event = processLine(line);
        if (event !== null) {
          emitted.push(event);
        }
        newlineIndex = buffer.indexOf("\n");
      }
      return emitted;
    },
    finish(): ReadonlyArray<ParsedSseEvent> {
      const emitted: Array<ParsedSseEvent> = [];
      if (buffer.length > 0) {
        const event = processLine(buffer);
        buffer = "";
        if (event !== null) {
          emitted.push(event);
        }
      }
      const trailing = flushEvent();
      if (trailing !== null) {
        emitted.push(trailing);
      }
      return emitted;
    },
  };
}

const decodeThreadEventFrameJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TrevizeThreadEventFrame),
);

/**
 * Streams native thread events from `GET /api/v1/threads/{id}/events` (SSE).
 * Replays mirrored history first, then live updates; passes `Last-Event-ID` when resuming.
 */
export function streamThreadEvents(
  config: TrevizeApiConfig,
  threadId: string,
  options?: { readonly lastEventId?: string | number },
): Stream.Stream<TrevizeThreadEventFrame, TrevizeApiError, HttpClient.HttpClient> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      let request = HttpClientRequest.get(
        apiUrl(config, `/threads/${encodeURIComponent(threadId)}/events`),
      ).pipe(
        HttpClientRequest.bearerToken(config.apiKey.trim()),
        HttpClientRequest.setHeader("accept", "text/event-stream"),
      );
      if (options?.lastEventId !== undefined) {
        request = request.pipe(
          HttpClientRequest.setHeader("last-event-id", String(options.lastEventId)),
        );
      }
      const response = yield* client.execute(request).pipe(
        // Trevize's CORS policy does not allow `traceparent`/`b3`.
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(
          (cause) =>
            new TrevizeApiError({
              reason: "network",
              message: `Could not reach Trevize: ${cause.message}`,
            }),
        ),
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* failureFromResponse(response);
      }
      const parser = createSseParser();
      const textChunks = response.stream.pipe(
        Stream.decodeText(),
        Stream.mapError(
          (cause) =>
            new TrevizeApiError({
              reason: "network",
              message: `Thread event stream failed: ${cause.message}`,
            }),
        ),
      );
      const parsedEvents = Stream.concat(
        textChunks.pipe(Stream.flatMap((chunk) => Stream.fromIterable(parser.push(chunk)))),
        Stream.suspend(() => Stream.fromIterable(parser.finish())),
      );
      return parsedEvents.pipe(
        Stream.mapEffect((sse) =>
          decodeThreadEventFrameJson(sse.data).pipe(
            Effect.mapError(
              (cause) =>
                new TrevizeApiError({
                  reason: "decode",
                  status: response.status,
                  message: `Unexpected SSE frame from Trevize: ${cause.message}`,
                }),
            ),
          ),
        ),
      );
    }),
  );
}
