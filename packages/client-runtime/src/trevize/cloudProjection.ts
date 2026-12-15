import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  EnvironmentId,
  GitRefName,
  IsoDateTime,
  ORCHESTRATION_PROTOCOL_VERSION,
  OrchestrationV2ThreadStreamItem,
  PREFERRED_DEFAULT_CODEX_MODELS,
  PROVIDER_DISPLAY_NAMES,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  SourceControlProviderKind,
  ThreadId,
  TrimmedNonEmptyString,
  type AuthSessionState,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2ThreadShell,
  type RepositoryIdentity,
  type ServerAuthDescriptor,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type {
  TrevizeCloudProvider,
  TrevizeProject,
  TrevizeRepository,
  TrevizeThread,
  TrevizeThreadEventFrame,
  TrevizeWorkspace,
} from "./api.ts";
import { TrevizeWorkspaceId } from "./refs.ts";

export const TREVIZE_CLOUD_ENVIRONMENT_ID = EnvironmentId.make("trevize-cloud");
export const TREVIZE_CLOUD_CONNECTION_ID = "trevize:cloud";
export const TREVIZE_CLOUD_LABEL = "Trevize Cloud";
const TREVIZE_CLOUD_ROOT = "/trevize";

const TREVIZE_CLOUD_AUTH: ServerAuthDescriptor = {
  policy: "remote-reachable",
  bootstrapMethods: [],
  sessionMethods: ["bearer-access-token"],
  sessionCookieName: TrimmedNonEmptyString.make("trevize_cloud"),
  serverUpdateScope: AuthEnvironmentMaintainScope,
};

/**
 * The session `trevize-cloud` reports in place of asking a server: Trevize has
 * no T3 auth endpoint, and the API key may read and operate threads and
 * projects. Trevize still checks each request (renaming a project is limited
 * to its creator and workspace admins).
 */
export const TREVIZE_CLOUD_SESSION_STATE: AuthSessionState = {
  authenticated: true,
  auth: TREVIZE_CLOUD_AUTH,
  permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  sessionMethod: "bearer-access-token",
};

const DEFAULT_CLOUD_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("codex");
const DEFAULT_CLOUD_MODEL = DEFAULT_MODEL;

export class CloudThreadProtocolMismatchError extends Schema.TaggedError<CloudThreadProtocolMismatchError>()(
  "CloudThreadProtocolMismatchError",
  {
    expectedVersion: Schema.Number,
    actualVersion: Schema.Number,
  },
) {
  override get message(): string {
    return `Trevize thread stream uses orchestration protocol v${this.actualVersion}, expected v${this.expectedVersion}.`;
  }
}

export class CloudThreadDecodeError extends Schema.TaggedError<CloudThreadDecodeError>()(
  "CloudThreadDecodeError",
  {
    sequence: Schema.Number,
    message: Schema.String,
  },
) {}

export function cloudProjectWorkspaceRoot(projectId: string): string {
  return `${TREVIZE_CLOUD_ROOT}/${projectId}`;
}

export function parseCloudProjectIdFromWorkspaceRoot(cwd: string): string | null {
  const trimmed = cwd.trim();
  const prefix = `${TREVIZE_CLOUD_ROOT}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const rest = trimmed.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  const candidate = (slashIndex === -1 ? rest : rest.slice(0, slashIndex)).trim();
  if (candidate.length === 0 || candidate === "." || candidate === "..") {
    return null;
  }
  return candidate;
}

function nowIsoDateTime(): IsoDateTime {
  return IsoDateTime.make(DateTime.formatIso(DateTime.nowUnsafe()));
}

function parseGitHubFullName(
  fullName: string,
): { readonly owner: string; readonly name: string } | null {
  const trimmed = fullName.trim().replace(/^\/+|\/+$/g, "");
  const parts = trimmed.split("/");
  if (parts.length !== 2) return null;
  const owner = parts[0]?.trim() ?? "";
  const name = parts[1]?.trim() ?? "";
  if (owner.length === 0 || name.length === 0) return null;
  return { owner, name };
}

/**
 * Builds a GitHub `RepositoryIdentity` whose canonical key matches local git
 * checkouts (`github.com/<owner>/<repo>`), so cloud projects group with local
 * checkouts of the same repository.
 */
export function buildCloudRepositoryIdentity(
  fullName: string,
  workspaceRoot: string,
): RepositoryIdentity | null {
  const parsed = parseGitHubFullName(fullName);
  if (parsed === null) return null;
  const { owner, name } = parsed;
  const canonicalKey = `github.com/${owner.toLowerCase()}/${name.toLowerCase()}`;
  const displayName = `${owner}/${name}`;
  return {
    canonicalKey: TrimmedNonEmptyString.make(canonicalKey),
    locator: {
      source: "git-remote",
      remoteName: GitRefName.make("origin"),
      remoteUrl: TrimmedNonEmptyString.make(`https://github.com/${displayName}.git`),
    },
    webUrl: TrimmedNonEmptyString.make(`https://github.com/${displayName}`),
    rootPath: TrimmedNonEmptyString.make(workspaceRoot),
    displayName: TrimmedNonEmptyString.make(displayName),
    provider: SourceControlProviderKind.make("github"),
    owner: TrimmedNonEmptyString.make(owner),
    name: TrimmedNonEmptyString.make(name),
  };
}

function builtInModelsForDriver(
  driver: ProviderDriverKind,
  defaultModel: string | null,
): ReadonlyArray<ServerProviderModel> {
  const slugs: Array<string> = [];
  const addSlug = (slug: string | null | undefined) => {
    const trimmed = slug?.trim();
    if (trimmed && !slugs.includes(trimmed)) {
      slugs.push(trimmed);
    }
  };

  addSlug(defaultModel);
  if (driver === "codex") {
    for (const preferred of PREFERRED_DEFAULT_CODEX_MODELS) {
      addSlug(preferred);
    }
  }
  addSlug(DEFAULT_MODEL_BY_PROVIDER[driver]);

  const effectiveDefault = defaultModel?.trim() || DEFAULT_MODEL_BY_PROVIDER[driver] || slugs[0];
  return slugs.map((slug) => ({
    slug: TrimmedNonEmptyString.make(slug),
    name: TrimmedNonEmptyString.make(slug),
    isCustom: false,
    ...(slug === effectiveDefault ? { isDefault: true } : {}),
    capabilities: null,
  }));
}

function mapCloudProviderModels(
  driver: ProviderDriverKind,
  provider: TrevizeCloudProvider,
): ReadonlyArray<ServerProviderModel> {
  if (provider.models === null) {
    return builtInModelsForDriver(driver, provider.defaultModel);
  }
  const defaultModel = provider.defaultModel?.trim() || null;
  const models: Array<ServerProviderModel> = [];
  const seen = new Set<string>();
  for (const model of provider.models) {
    const slug = model.id.trim();
    const name = model.displayName.trim() || slug;
    if (slug.length === 0 || seen.has(slug)) continue;
    seen.add(slug);
    models.push({
      slug: TrimmedNonEmptyString.make(slug),
      name: TrimmedNonEmptyString.make(name),
      isCustom: false,
      ...(defaultModel !== null && slug === defaultModel ? { isDefault: true } : {}),
      capabilities: null,
    });
  }
  if (defaultModel !== null && !seen.has(defaultModel)) {
    models.unshift({
      slug: TrimmedNonEmptyString.make(defaultModel),
      name: TrimmedNonEmptyString.make(defaultModel),
      isCustom: false,
      isDefault: true,
      capabilities: null,
    });
  }
  return models;
}

function mapSingleCloudProviderToServerProvider(
  provider: TrevizeCloudProvider,
  nowIso: IsoDateTime,
  options?: {
    readonly workspaceId?: TrevizeWorkspaceId;
    readonly workspaceSnapshotCwd?: string;
  },
): ServerProvider {
  const driver = ProviderDriverKind.make(provider.driver.trim() || "codex");
  const instanceId = ProviderInstanceId.make(provider.providerInstanceId.trim());
  const displayName =
    provider.displayName.trim() || PROVIDER_DISPLAY_NAMES[driver] || provider.providerInstanceId;
  const reason = provider.reason?.trim() || undefined;
  const models = mapCloudProviderModels(driver, provider);
  const snapshotCwd =
    options?.workspaceSnapshotCwd !== undefined && options.workspaceSnapshotCwd.trim().length > 0
      ? TrimmedNonEmptyString.make(options.workspaceSnapshotCwd.trim())
      : undefined;
  return {
    instanceId,
    driver,
    displayName: TrimmedNonEmptyString.make(displayName),
    enabled: provider.available,
    installed: provider.available,
    version: null,
    status: provider.available ? "ready" : "warning",
    auth: {
      status: provider.available ? "authenticated" : "unauthenticated",
      ...(options?.workspaceId !== undefined ? { workspaceId: options.workspaceId } : {}),
    },
    checkedAt: nowIso,
    ...(reason ? { message: TrimmedNonEmptyString.make(reason) } : {}),
    availability: provider.available ? "available" : "unavailable",
    ...(reason && !provider.available
      ? { unavailableReason: TrimmedNonEmptyString.make(reason) }
      : {}),
    models,
    slashCommands: [],
    skills: [],
    ...(snapshotCwd !== undefined
      ? {
          workspaceSnapshots: [
            {
              cwd: snapshotCwd,
              checkedAt: nowIso,
              slashCommands: [],
              skills: [],
              models,
            },
          ],
        }
      : {}),
  };
}

/**
 * Converts a single workspace/project's Trevize cloud providers into
 * `ServerProvider` entries (aligned with the native cloud server's
 * `server.refreshProviders({ cwd })` projection). Never merges across
 * workspaces; if an ID repeats, fails closed (keeps unavailable over available).
 */
export function mapCloudProvidersToServerProviders(
  providers: ReadonlyArray<TrevizeCloudProvider>,
  nowIso: IsoDateTime = nowIsoDateTime(),
  options?: {
    readonly workspaceId?: TrevizeWorkspaceId;
    readonly workspaceSnapshotCwd?: string;
  },
): ReadonlyArray<ServerProvider> {
  const deduped = new Map<string, TrevizeCloudProvider>();
  for (const provider of providers) {
    const id = provider.providerInstanceId.trim();
    if (id.length === 0) continue;
    const existing = deduped.get(id);
    if (existing === undefined || (existing.available && !provider.available)) {
      deduped.set(id, provider);
    }
  }

  const mapped: Array<ServerProvider> = [];
  for (const provider of deduped.values()) {
    mapped.push(mapSingleCloudProviderToServerProvider(provider, nowIso, options));
  }
  return mapped;
}

/**
 * Resolves the default available provider and model for a single workspace,
 * never borrowing another workspace's available providers.
 */
export function resolveWorkspaceDefaultProvider(
  providersByWorkspace: ReadonlyMap<TrevizeWorkspaceId, ReadonlyArray<TrevizeCloudProvider>>,
  workspaceId: TrevizeWorkspaceId,
): {
  readonly defaultProviderInstanceId?: ProviderInstanceId;
  readonly defaultModel?: string;
} {
  const providers = providersByWorkspace.get(workspaceId);
  if (providers === undefined || providers.length === 0) return {};
  const available = providers.find((provider) => provider.available);
  if (available === undefined) return {};
  const driver = ProviderDriverKind.make(available.driver.trim() || "codex");
  const models = mapCloudProviderModels(driver, available);
  const defaultModel = models.find((m) => m.isDefault)?.slug ?? models[0]?.slug;
  return {
    defaultProviderInstanceId: ProviderInstanceId.make(available.providerInstanceId.trim()),
    ...(defaultModel !== undefined ? { defaultModel } : {}),
  };
}

/**
 * Synthesizes a connection-wide `ServerConfig` for the virtual `trevize-cloud`
 * environment. `providers` is intentionally empty because one cloud connection
 * spans multiple workspaces with different provider permissions; clients
 * resolve per-project providers on demand via `server.refreshProviders({ cwd })`.
 */
export function synthesizeCloudServerConfig(options?: {
  readonly nowIso?: IsoDateTime;
  readonly pullRequests?: boolean;
}): ServerConfig {
  const nowIso = options?.nowIso ?? nowIsoDateTime();
  return {
    environment: {
      environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: TrimmedNonEmptyString.make(TREVIZE_CLOUD_LABEL),
      platform: {
        os: "linux",
        arch: "x64",
        machine: "cloud",
      },
      serverVersion: TrimmedNonEmptyString.make("trevize-cloud"),
      orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      capabilities: {
        repositoryIdentity: true,
        threadStop: true,
        // The session answers git status with "not a repository" (one branch
        // stream per row instead of a status stream).
        vcsBranchStatus: true,
        threadForceStop: true,
        providerWorkspaceSnapshotsOnDemand: true,
        ...(options?.pullRequests === true ? { pullRequests: true, pullRequestChecks: true } : {}),
      },
    },
    auth: TREVIZE_CLOUD_AUTH,
    cwd: TrimmedNonEmptyString.make(TREVIZE_CLOUD_ROOT),
    keybindingsConfigPath: TrimmedNonEmptyString.make(`${TREVIZE_CLOUD_ROOT}/keybindings.json`),
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: TrimmedNonEmptyString.make(`${TREVIZE_CLOUD_ROOT}/logs`),
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
    threadSnapshotPagination: true,
    serverTime: nowIso,
  };
}

function safeIsoDateTime(value: string | null | undefined, fallback: IsoDateTime): IsoDateTime {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(parsed)))
    : fallback;
}

function safeDateTimeUtc(value: string | null | undefined, fallback: DateTime.Utc): DateTime.Utc {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? DateTime.makeUnsafe(parsed) : fallback;
}

function resolveProjectFirstRepositoryFullName(
  project: TrevizeProject,
  repositoriesById: ReadonlyMap<string, TrevizeRepository>,
): string | null {
  const firstRepo = project.repositories[0];
  if (firstRepo === undefined) return null;
  const repo = repositoriesById.get(firstRepo.repositoryId);
  if (repo !== undefined) {
    return repo.fullName;
  }
  return parseGitHubFullName(firstRepo.repositoryId) !== null ? firstRepo.repositoryId : null;
}

/**
 * Maps Trevize projects across all workspaces into `OrchestrationProjectShell`
 * rows. Appends `(<workspaceName>)` to a project's title only when two or more
 * projects share the same name.
 */
export function mapTrevizeProjectsToProjectShells(input: {
  readonly projects: ReadonlyArray<TrevizeProject>;
  readonly workspaces: ReadonlyArray<TrevizeWorkspace>;
  readonly repositoriesById: ReadonlyMap<string, TrevizeRepository>;
  readonly nowIso?: IsoDateTime;
}): ReadonlyArray<OrchestrationProjectShell> {
  const fallbackIso = input.nowIso ?? nowIsoDateTime();
  const workspaceNameById = new Map(input.workspaces.map((ws) => [ws.id, ws.name.trim()]));

  const nameCounts = new Map<string, number>();
  for (const project of input.projects) {
    const normalized = project.name.trim().toLowerCase();
    nameCounts.set(normalized, (nameCounts.get(normalized) ?? 0) + 1);
  }

  return input.projects.map((project): OrchestrationProjectShell => {
    const baseName = project.name.trim() || project.id;
    const hasNameClash = (nameCounts.get(baseName.toLowerCase()) ?? 0) > 1;
    const workspaceName = workspaceNameById.get(project.workspaceId);
    const title =
      hasNameClash && workspaceName && workspaceName.length > 0
        ? `${baseName} (${workspaceName})`
        : baseName;

    const workspaceRoot = cloudProjectWorkspaceRoot(project.id);
    const firstRepoFullName = resolveProjectFirstRepositoryFullName(
      project,
      input.repositoriesById,
    );
    const repositoryIdentity =
      firstRepoFullName !== null
        ? buildCloudRepositoryIdentity(firstRepoFullName, workspaceRoot)
        : null;

    const createdAt = safeIsoDateTime(project.createdAt, fallbackIso);
    const updatedAt = safeIsoDateTime(project.updatedAt, createdAt);
    const archivedAt = project.archivedAt ? safeIsoDateTime(project.archivedAt, updatedAt) : null;

    return {
      id: ProjectId.make(project.id),
      title: TrimmedNonEmptyString.make(title),
      hasCustomTitle: true,
      workspaceRoot: TrimmedNonEmptyString.make(workspaceRoot),
      repositoryIdentity,
      defaultModelSelection: null,
      scripts: [],
      archivedAt,
      createdAt,
      updatedAt,
    };
  });
}

function mapTrevizeThreadStatus(thread: TrevizeThread): OrchestrationV2ShellThreadStatus {
  if (thread.waiting === true) return "waiting";
  switch (thread.status?.trim().toLowerCase()) {
    case "dispatching":
    case "starting":
      return "starting";
    case "preparing":
      return "preparing";
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "interrupted":
      return "interrupted";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return "idle";
  }
}

const DAY_MS = 24 * 60 * 60 * 1_000;

const NON_SETTLABLE_THREAD_STATUSES = new Set<OrchestrationV2ShellThreadStatus>([
  "starting",
  "preparing",
  "queued",
  "running",
  "waiting",
  "failed",
]);

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Mirrors T3's server-side auto-settlement rules for Trevize cloud threads,
 * which do not persist settled state on the server yet.
 */
export function cloudThreadSettledAt(
  thread: TrevizeThread,
  options: {
    readonly nowMs: number;
    readonly autoSettleAfterDays?: number | null;
    readonly autoSettleOnMerge?: boolean;
  },
): DateTime.Utc | null {
  if (thread.archived === true) return null;
  if (thread.activeRunId != null && thread.activeRunId.trim().length > 0) return null;
  if (thread.pendingRuntimeRequest != null && thread.pendingRuntimeRequest !== false) return null;
  if (thread.lastError != null && thread.lastError.trim().length > 0) return null;
  if (NON_SETTLABLE_THREAD_STATUSES.has(mapTrevizeThreadStatus(thread))) return null;

  const activityAtMs = parseTimestampMs(thread.updatedAt) ?? parseTimestampMs(thread.createdAt);
  if (activityAtMs === null) return null;

  const autoSettleOnMerge =
    options.autoSettleOnMerge ?? DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge;
  const autoSettleAfterDays =
    options.autoSettleAfterDays === undefined
      ? DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS
      : options.autoSettleAfterDays;

  const pullRequests = thread.pullRequests ?? [];
  const allPullRequestsTerminal =
    pullRequests.length > 0 &&
    pullRequests.every((pullRequest) => {
      const state = pullRequest.state.trim().toLowerCase();
      return state === "merged" || state === "closed";
    });
  if (allPullRequestsTerminal && autoSettleOnMerge) {
    return DateTime.makeUnsafe(activityAtMs);
  }

  if (autoSettleAfterDays === null) return null;
  return activityAtMs < options.nowMs - autoSettleAfterDays * DAY_MS
    ? DateTime.makeUnsafe(activityAtMs)
    : null;
}

/**
 * Maps a Trevize thread row into an `OrchestrationV2ThreadShell`. Returns
 * `null` for legacy threads without a `projectId`, which are skipped.
 */
export function mapTrevizeThreadToThreadShell(
  thread: TrevizeThread,
  options?: {
    readonly defaultProviderInstanceId?: ProviderInstanceId;
    readonly defaultModel?: string;
    readonly now?: DateTime.Utc;
    readonly autoSettleAfterDays?: number | null;
    readonly autoSettleOnMerge?: boolean;
  },
): OrchestrationV2ThreadShell | null {
  const projectId = thread.projectId?.trim();
  if (!projectId) return null;

  const fallbackNow = options?.now ?? DateTime.nowUnsafe();
  const id = ThreadId.make(thread.runtimeThreadId);
  const providerInstanceId =
    options?.defaultProviderInstanceId ?? DEFAULT_CLOUD_PROVIDER_INSTANCE_ID;
  const model = options?.defaultModel ?? DEFAULT_CLOUD_MODEL;
  const createdAt = safeDateTimeUtc(thread.createdAt, fallbackNow);
  const updatedAt = safeDateTimeUtc(thread.updatedAt, createdAt);
  const activeRunId = thread.activeRunId ? RunId.make(thread.activeRunId) : null;
  const branch = thread.branch?.trim() ? GitRefName.make(thread.branch.trim()) : null;
  const status = mapTrevizeThreadStatus(thread);
  const userState = thread.userState ?? null;
  const userTime = (value: string | null | undefined) =>
    value ? safeDateTimeUtc(value, fallbackNow) : null;
  const autoSettledAt = cloudThreadSettledAt(thread, {
    nowMs: DateTime.toEpochMillis(fallbackNow),
    autoSettleAfterDays:
      options?.autoSettleAfterDays === undefined
        ? DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS
        : options.autoSettleAfterDays,
    autoSettleOnMerge:
      options?.autoSettleOnMerge ?? DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge,
  });

  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make(projectId),
    title: thread.title?.trim() ?? "",
    providerInstanceId,
    modelSelection: {
      instanceId: providerInstanceId,
      model: TrimmedNonEmptyString.make(model),
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: "default",
    branch,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: activeRunId,
    activeRunId,
    status,
    lastError: thread.lastError ?? null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [providerInstanceId],
    itemCount: 0,
    visibleItemCount: 0,
    createdAt,
    updatedAt,
    archivedAt: thread.archived === true ? updatedAt : null,
    // A settle or unsettle by this user wins over the derived auto-settle.
    settledOverride: userState?.settledOverride ?? null,
    settledAt:
      userState?.settledOverride === "settled"
        ? (userTime(userState.settledAt) ?? updatedAt)
        : userState?.settledOverride === "active"
          ? null
          : autoSettledAt,
    unsettledAt: userTime(userState?.unsettledAt),
    snoozedUntil: userTime(userState?.snoozedUntil),
    snoozedAt: userTime(userState?.snoozedAt),
    pinnedAt: userTime(userState?.pinnedAt),
    lastVisitedAt: userTime(userState?.lastVisitedAt),
    deletedAt: null,
  };
}

/**
 * Rewrites `projection.thread.projectId` on thread snapshot items (and
 * `thread.created` events) from the sandbox's internal project id to the
 * Trevize project id.
 */
export function rewriteThreadStreamItemProjectId(
  item: OrchestrationV2ThreadStreamItem,
  projectId: ProjectId,
): OrchestrationV2ThreadStreamItem {
  if (item.kind === "snapshot") {
    return {
      ...item,
      projection: {
        ...item.projection,
        thread: {
          ...item.projection.thread,
          projectId,
        },
      },
    };
  }
  if (item.kind === "event" && item.event.type === "thread.created") {
    return {
      ...item,
      event: {
        ...item.event,
        payload: {
          ...item.event.payload,
          projectId,
        },
      },
    };
  }
  return item;
}

const decodeThreadStreamItem = Schema.decodeUnknownEffect(OrchestrationV2ThreadStreamItem);

/**
 * Validates the SSE frame's `protocolVersion`, decodes the embedded native
 * `OrchestrationV2ThreadStreamItem` tolerantly, and rewrites its `projectId`
 * to the Trevize project id.
 */
export const decodeCloudThreadStreamItem = Effect.fn(
  "clientRuntime.trevize.decodeCloudThreadStreamItem",
)(function* (frame: TrevizeThreadEventFrame, projectId: ProjectId) {
  if (frame.protocolVersion !== ORCHESTRATION_PROTOCOL_VERSION) {
    return yield* new CloudThreadProtocolMismatchError({
      expectedVersion: ORCHESTRATION_PROTOCOL_VERSION,
      actualVersion: frame.protocolVersion,
    });
  }
  const decoded = yield* decodeThreadStreamItem(frame.item).pipe(
    Effect.mapError(
      (cause) =>
        new CloudThreadDecodeError({
          sequence: frame.sequence,
          message: cause.message,
        }),
    ),
  );
  return rewriteThreadStreamItemProjectId(decoded, projectId);
});
