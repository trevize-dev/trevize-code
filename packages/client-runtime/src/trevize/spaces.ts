import type { EnvironmentId, RepositoryIdentity } from "@t3tools/contracts";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  normalizeTrevizeBaseUrl,
  type TrevizeEnvironment,
  type TrevizeRepository,
  type TrevizeSpace,
  type TrevizeSpaceMember,
  type TrevizeSpacePatch,
  type TrevizeSpaceRole,
  type TrevizeSpaceVisibility,
  type TrevizeThread,
  type TrevizeWorkspaceMember,
} from "./api.ts";
import { findSavedTrevizeEnvironment } from "./connect.ts";
import type { TrevizeClientSettings, TrevizeCloudSyncState } from "./sync.ts";
import { deriveMyTaskStatus, myTaskActivityAt } from "./myTasks.ts";

/**
 * Spaces: an orchestrator thread plus the agent threads it hands work to, all
 * running in environments Trevize created for the space. A thread belongs to
 * a space through its environment's `spaceId`.
 */

export const MAX_SPACE_ENVIRONMENTS = 32;

/**
 * The saved (T3) environment ids of Trevize environments that run for a space.
 * Their threads are a space's orchestrator and agents, so the native thread
 * lists leave them to the space instead of listing them as regular threads.
 */
export function spaceEnvironmentIds(
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "httpBaseUrl" | "spaceId">>,
  saved: Iterable<ConnectionCatalogEntry>,
): ReadonlySet<EnvironmentId> {
  const entries = [...saved];
  const ids = new Set<EnvironmentId>();
  for (const environment of environments) {
    if (!environment.spaceId) continue;
    const environmentId = findSavedTrevizeEnvironment(entries, environment.httpBaseUrl);
    if (environmentId !== null) ids.add(environmentId);
  }
  return ids;
}
export const DEFAULT_SPACE_ENVIRONMENTS = 4;

/** Every thread of a space, the orchestrator included, in listing order. */
export function spaceThreads(
  spaceId: string,
  threads: ReadonlyArray<TrevizeThread>,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "id" | "spaceId">>,
): ReadonlyArray<TrevizeThread> {
  const spaceEnvironments = new Set(
    environments.filter((environment) => environment.spaceId === spaceId).map(({ id }) => id),
  );
  return threads.filter((thread) => spaceEnvironments.has(thread.environmentId));
}

export function findOrchestratorThread(
  space: Pick<TrevizeSpace, "orchestratorThreadId">,
  threads: ReadonlyArray<TrevizeThread>,
): TrevizeThread | null {
  if (space.orchestratorThreadId === null) return null;
  return threads.find((thread) => thread.id === space.orchestratorThreadId) ?? null;
}

/** Whether a space's environment failed to start (its orchestrator waits for a restart). */
export function spaceEnvironmentFailed(
  spaceId: string,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "spaceId" | "status">>,
): boolean {
  return environments.some(
    (environment) => environment.spaceId === spaceId && environment.status === "failed",
  );
}

/**
 * The space's primary environment: its oldest non-archived environment,
 * matching server-side `lockSpaceFleet` ordering.
 */
export function primarySpaceEnvironment<
  E extends Pick<TrevizeEnvironment, "id" | "spaceId" | "status" | "createdAt">,
>(spaceId: string, environments: ReadonlyArray<E>): E | null {
  const candidates = environments
    .filter((environment) => environment.spaceId === spaceId && environment.status !== "archived")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return candidates[0] ?? null;
}

/**
 * Ordered stages shown while a new space starts up before the orchestrator
 * chat becomes interactive.
 */
export const SPACE_BOOT_STAGES = [
  "sandbox",
  "network",
  "repositories",
  "runtime",
  "orchestrator",
  "connecting",
] as const;
export type SpaceBootStage = (typeof SPACE_BOOT_STAGES)[number];

export interface SpaceBootProgress {
  readonly stage: SpaceBootStage;
  /** 0-based index into {@link SPACE_BOOT_STAGES}. */
  readonly stageIndex: number;
  readonly failed: boolean;
  readonly error: string | null;
  readonly recovering: boolean;
  readonly phaseStartedAt: string | null;
  readonly environmentId: string | null;
}

function spaceBootStageForPhase(phase: string | null | undefined): SpaceBootStage {
  switch (phase) {
    case "network":
    case "runtime-env":
      return "network";
    case "repositories":
    case "space":
      return "repositories";
    case "runtime":
      return "runtime";
    default:
      return "sandbox";
  }
}

/**
 * Maps a space's primary environment and orchestrator thread state into an
 * ordered incremental boot progress snapshot for the UI.
 */
export function resolveSpaceBootProgress(input: {
  readonly environment: Pick<TrevizeEnvironment, "id" | "status" | "error" | "start"> | null;
  readonly orchestratorThread: Pick<TrevizeThread, "id"> | null;
}): SpaceBootProgress {
  const { environment, orchestratorThread } = input;
  if (orchestratorThread !== null) {
    const stage: SpaceBootStage = "connecting";
    return {
      stage,
      stageIndex: SPACE_BOOT_STAGES.indexOf(stage),
      failed: false,
      error: null,
      recovering: false,
      phaseStartedAt: null,
      environmentId: environment?.id ?? null,
    };
  }
  if (environment === null) {
    return {
      stage: "sandbox",
      stageIndex: 0,
      failed: false,
      error: null,
      recovering: false,
      phaseStartedAt: null,
      environmentId: null,
    };
  }
  if (environment.status === "failed") {
    const stage = spaceBootStageForPhase(environment.start?.phase);
    return {
      stage,
      stageIndex: SPACE_BOOT_STAGES.indexOf(stage),
      failed: true,
      error: environment.error ?? null,
      recovering: environment.start?.recovering ?? false,
      phaseStartedAt: environment.start?.phaseStartedAt ?? null,
      environmentId: environment.id,
    };
  }
  if (environment.status === "running") {
    const stage: SpaceBootStage = "orchestrator";
    return {
      stage,
      stageIndex: SPACE_BOOT_STAGES.indexOf(stage),
      failed: false,
      error: null,
      recovering: false,
      phaseStartedAt: null,
      environmentId: environment.id,
    };
  }
  const stage = spaceBootStageForPhase(environment.start?.phase);
  return {
    stage,
    stageIndex: SPACE_BOOT_STAGES.indexOf(stage),
    failed: false,
    error: null,
    recovering: environment.start?.recovering ?? false,
    phaseStartedAt: environment.start?.phaseStartedAt ?? null,
    environmentId: environment.id,
  };
}

/** Maximum time to poll at 1 Hz after a space's primary env is `running` without an orchestrator. */
export const SPACE_ORCHESTRATOR_POLL_WINDOW_MS = 60_000;

/** Maximum time to poll at 1 Hz for a newly created space whose primary env has not appeared yet. */
export const SPACE_PRIMARY_ENV_POLL_WINDOW_MS = 30_000;

export interface BootingSpace {
  readonly spaceId: string;
  readonly workspaceId: string;
  readonly environmentId: string | null;
  readonly reason: "starting" | "orchestrator";
}

/**
 * Spaces eligible for fast 1 Hz polling: starting primary env, or running/newly
 * created without an orchestrator (bounded by the sync poller's time window).
 */
export function bootingSpaces(
  spaces: ReadonlyArray<
    Pick<TrevizeSpace, "id" | "workspaceId" | "orchestratorThreadId" | "repositoryIds">
  >,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "id" | "spaceId" | "status" | "createdAt">>,
): ReadonlyArray<BootingSpace> {
  const result: Array<BootingSpace> = [];
  for (const space of spaces) {
    const primary = primarySpaceEnvironment(space.id, environments);
    if (primary !== null && (primary.status === "provisioning" || primary.status === "starting")) {
      result.push({
        spaceId: space.id,
        workspaceId: space.workspaceId,
        environmentId: primary.id,
        reason: "starting",
      });
      continue;
    }
    if (space.orchestratorThreadId !== null) continue;
    if (primary?.status === "running") {
      result.push({
        spaceId: space.id,
        workspaceId: space.workspaceId,
        environmentId: primary.id,
        reason: "orchestrator",
      });
      continue;
    }
    if (primary === null && space.repositoryIds.length > 0) {
      result.push({
        spaceId: space.id,
        workspaceId: space.workspaceId,
        environmentId: null,
        reason: "orchestrator",
      });
    }
  }
  return result;
}

/** The space's agents: its live threads except the orchestrator, most recent activity first. */
export function spaceAgents(
  space: Pick<TrevizeSpace, "id" | "orchestratorThreadId">,
  threads: ReadonlyArray<TrevizeThread>,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "id" | "spaceId">>,
): ReadonlyArray<TrevizeThread> {
  return spaceThreads(space.id, threads, environments)
    .filter((thread) => thread.id !== space.orchestratorThreadId && thread.archived !== true)
    .sort((a, b) => myTaskActivityAt(b).localeCompare(myTaskActivityAt(a)));
}

/** Whether any live thread of the space, the orchestrator included, waits on the user. */
export function spaceNeedsYou(
  spaceId: string,
  threads: ReadonlyArray<TrevizeThread>,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "id" | "spaceId">>,
): boolean {
  return spaceThreads(spaceId, threads, environments).some(
    (thread) => thread.archived !== true && deriveMyTaskStatus(thread) === "waiting",
  );
}

/** The latest activity in a space: its own update or any of its threads'. */
export function spaceActivityAt(
  space: Pick<TrevizeSpace, "id" | "updatedAt">,
  threads: ReadonlyArray<TrevizeThread>,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "id" | "spaceId">>,
): string {
  let latest = space.updatedAt;
  for (const thread of spaceThreads(space.id, threads, environments)) {
    const at = myTaskActivityAt(thread);
    if (at > latest) latest = at;
  }
  return latest;
}

/** Up to two letters for a space's badge: the first two words' initials, or one word's first two letters. */
export function spaceInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const [first, second] = words;
  if (first === undefined) return "?";
  const letters = second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`;
  return letters.toUpperCase();
}

/** A stable index into a palette of `count` colors, so a space keeps its color everywhere. */
export function spaceColorIndex(spaceId: string, count: number): number {
  let hash = 0;
  for (let index = 0; index < spaceId.length; index++) {
    hash = (hash * 31 + spaceId.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % Math.max(1, count);
}

export type SpaceIcon =
  | { readonly kind: "icon"; readonly name: string }
  | { readonly kind: "emoji"; readonly emoji: string };

const SPACE_ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A space's stored icon: a kebab-case Lucide icon name, else an emoji; null shows initials. */
export function parseSpaceIcon(icon: string | null | undefined): SpaceIcon | null {
  const value = icon?.trim();
  if (!value) return null;
  return SPACE_ICON_NAME.test(value)
    ? { kind: "icon", name: value }
    : { kind: "emoji", emoji: value };
}

/** A space's stored color when it is `#rrggbb`, lowercased; anything else uses the default tone. */
export function normalizeSpaceColor(color: string | null | undefined): string | null {
  const value = color?.trim().toLowerCase();
  return value && /^#[0-9a-f]{6}$/.test(value) ? value : null;
}

/** Roles from most to least access. */
export const SPACE_ROLES: ReadonlyArray<TrevizeSpaceRole> = ["owner", "member", "viewer"];

/** The caller's role; servers from before space members made everyone an owner. */
function spaceRole(space: Pick<TrevizeSpace, "role">): TrevizeSpaceRole {
  return space.role ?? "owner";
}

/** Servers from before space members showed every space to the whole workspace. */
export function spaceVisibility(space: Pick<TrevizeSpace, "visibility">): TrevizeSpaceVisibility {
  return space.visibility ?? "workspace";
}

/** Whether the server knows space members, so the members API exists. */
export function spaceHasMembers(space: Pick<TrevizeSpace, "role">): boolean {
  return space.role !== undefined;
}

/** Owners manage members, visibility and archiving. */
export function canManageSpace(space: Pick<TrevizeSpace, "role">): boolean {
  return spaceRole(space) === "owner";
}

/** Owners and members talk to the orchestrator, start agents and change settings; viewers read. */
export function canOperateSpace(space: Pick<TrevizeSpace, "role">): boolean {
  return spaceRole(space) !== "viewer";
}

type MemberIdentity = Pick<TrevizeSpaceMember, "userId" | "name" | "email">;

/** How a member is named: their name, else their email, else their id. */
export function spaceMemberLabel(member: MemberIdentity): string {
  return member.name?.trim() || member.email?.trim() || member.userId;
}

/** Up to two letters for a member's avatar fallback. */
export function spaceMemberInitials(member: MemberIdentity): string {
  const name = member.name?.trim();
  if (name) return spaceInitials(name);
  const email = member.email?.trim();
  return email ? email.slice(0, 1).toUpperCase() : "?";
}

/** Owners first, then members, then viewers; by name within a role. */
export function sortSpaceMembers<M extends MemberIdentity & Pick<TrevizeSpaceMember, "role">>(
  members: ReadonlyArray<M>,
): ReadonlyArray<M> {
  return [...members].sort(
    (a, b) =>
      SPACE_ROLES.indexOf(a.role) - SPACE_ROLES.indexOf(b.role) ||
      spaceMemberLabel(a).localeCompare(spaceMemberLabel(b)),
  );
}

/** Whether `userId` is the space's only owner, whom the server won't demote or remove. */
export function isLastSpaceOwner(
  members: ReadonlyArray<Pick<TrevizeSpaceMember, "userId" | "role">>,
  userId: string,
): boolean {
  const owners = members.filter((member) => member.role === "owner");
  return owners.length === 1 && owners[0]?.userId === userId;
}

type SelfCheck = Pick<TrevizeSpaceMember, "userId" | "self">;

/**
 * Whether a listed member is the caller: the server's `self` flag, else (older
 * servers) a match with `fallbackUserId`, the signed-in account's id if known.
 */
export function isSelfSpaceMember(member: SelfCheck, fallbackUserId: string | null): boolean {
  return member.self ?? (fallbackUserId !== null && member.userId === fallbackUserId);
}

/** The caller's own row, or null when they aren't listed (or can't be told apart). */
export function selfSpaceMember<M extends SelfCheck>(
  members: ReadonlyArray<M>,
  fallbackUserId: string | null,
): M | null {
  return members.find((member) => isSelfSpaceMember(member, fallbackUserId)) ?? null;
}

/**
 * Whether the caller can leave: they are listed in a members-only space and
 * are not its last owner. In a workspace-wide space leaving would leave them a
 * member anyway (and a viewer would gain access), so it isn't offered there.
 */
export function canLeaveSpace(
  space: Pick<TrevizeSpace, "visibility">,
  members: ReadonlyArray<SelfCheck & Pick<TrevizeSpaceMember, "role">>,
  fallbackUserId: string | null,
): boolean {
  if (spaceVisibility(space) !== "private") return false;
  const self = selfSpaceMember(members, fallbackUserId);
  return self !== null && !isLastSpaceOwner(members, self.userId);
}

/** Workspace members not yet listed in the space, matching `query` by name or email. */
export function spaceMemberCandidates(
  workspaceMembers: ReadonlyArray<TrevizeWorkspaceMember>,
  members: ReadonlyArray<Pick<TrevizeSpaceMember, "userId">>,
  query: string,
): ReadonlyArray<TrevizeWorkspaceMember> {
  const listed = new Set(members.map((member) => member.userId));
  const needle = query.trim().toLowerCase();
  const candidates = workspaceMembers.filter(
    (candidate) =>
      !listed.has(candidate.userId) &&
      (needle === "" ||
        [candidate.name, candidate.email].some((value) => value?.toLowerCase().includes(needle))),
  );
  return candidates.sort((a, b) => spaceMemberLabel(a).localeCompare(spaceMemberLabel(b)));
}

/** Distinct warnings of a space's environments, e.g. providers a shared space can't use. */
export function spaceEnvironmentWarnings(
  spaceId: string,
  environments: ReadonlyArray<Pick<TrevizeEnvironment, "spaceId" | "status" | "warnings">>,
): ReadonlyArray<string> {
  const warnings = new Set<string>();
  for (const environment of environments) {
    if (environment.spaceId !== spaceId || environment.status === "archived") continue;
    for (const warning of environment.warnings ?? []) {
      if (warning.trim()) warnings.add(warning.trim());
    }
  }
  return [...warnings];
}

/** What the space settings dialog edits. */
export interface SpaceSettingsDraft {
  readonly name: string;
  readonly icon: string | null;
  readonly color: string | null;
  readonly instructions: string;
  readonly maxEnvironments: number;
  readonly visibility: TrevizeSpaceVisibility;
}

type SpaceSettingsFields = Pick<
  TrevizeSpace,
  "name" | "icon" | "color" | "instructions" | "maxEnvironments" | "visibility"
>;

export function spaceSettingsDraft(space: SpaceSettingsFields): SpaceSettingsDraft {
  return {
    name: space.name,
    icon: space.icon ?? null,
    color: normalizeSpaceColor(space.color),
    instructions: space.instructions ?? "",
    maxEnvironments: space.maxEnvironments ?? DEFAULT_SPACE_ENVIRONMENTS,
    visibility: spaceVisibility(space),
  };
}

/**
 * The fields of `draft` that differ from the space, or null when nothing
 * changed. Blank instructions clear them; a blank name is never sent.
 */
export function spaceSettingsPatch(
  space: SpaceSettingsFields,
  draft: SpaceSettingsDraft,
): TrevizeSpacePatch | null {
  const current = spaceSettingsDraft(space);
  const name = draft.name.trim();
  const instructions = draft.instructions.trim() ? draft.instructions : null;
  const patch: {
    -readonly [K in keyof TrevizeSpacePatch]: TrevizeSpacePatch[K];
  } = {};
  if (name && name !== current.name) patch.name = name;
  if (draft.icon !== current.icon) patch.icon = draft.icon;
  if (draft.color !== current.color) patch.color = draft.color;
  if (instructions !== (current.instructions.trim() ? current.instructions : null)) {
    patch.instructions = instructions;
  }
  if (draft.maxEnvironments !== current.maxEnvironments) {
    patch.maxEnvironments = draft.maxEnvironments;
  }
  if (draft.visibility !== current.visibility) patch.visibility = draft.visibility;
  return Object.keys(patch).length > 0 ? patch : null;
}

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

/** The default workspace for cloud work: the one picked in settings when it has spaces, else the first that does. */
export function defaultSpaceWorkspaceId(
  preferred: string | null,
  available: ReadonlyArray<string>,
): string | null {
  if (preferred !== null && available.includes(preferred)) return preferred;
  return available[0] ?? null;
}

/** How `connectedRepositories` names a repository: its lowercased `owner/repo` and its Trevize id. */
export function connectedRepositoryKeys(
  repositories: ReadonlyArray<TrevizeRepository>,
): ReadonlySet<string> {
  return new Set(
    repositories.flatMap((repository) => [
      repository.fullName.toLowerCase(),
      String(repository.id),
    ]),
  );
}

/**
 * Where cloud work on some repositories runs: the first workspace, default
 * first, with all of them `Connected`. Otherwise the default workspace, where
 * to connect them (`NotConnected`) or a guess when some listing failed (`Unknown`).
 */
export type RepositoryPlacement =
  | { readonly _tag: "Connected"; readonly workspaceId: string }
  | { readonly _tag: "NotConnected"; readonly workspaceId: string }
  | { readonly _tag: "Unknown"; readonly workspaceId: string };

/** Places `repositoryIds` (`owner/repo` or Trevize ids); null when no workspace has environments. */
export function placeRepositories(input: {
  readonly preferredWorkspaceId: string | null;
  /** Workspaces with environments, as the sync lists them. */
  readonly spaceWorkspaceIds: ReadonlyArray<string>;
  /** Connected repository keys per workspace; a missing workspace is unknown. */
  readonly connectedRepositories: ReadonlyMap<string, ReadonlySet<string>>;
  readonly repositoryIds: ReadonlyArray<string>;
}): RepositoryPlacement | null {
  const preferred = defaultSpaceWorkspaceId(input.preferredWorkspaceId, input.spaceWorkspaceIds);
  if (preferred === null) return null;
  const candidates = [
    preferred,
    ...input.spaceWorkspaceIds.filter((candidate) => candidate !== preferred),
  ];
  const wanted = input.repositoryIds.map((repository) => repository.toLowerCase());
  const connected = candidates.find((workspaceId) => {
    const keys = input.connectedRepositories.get(workspaceId);
    return keys !== undefined && wanted.every((repository) => keys.has(repository));
  });
  if (connected !== undefined) return { _tag: "Connected", workspaceId: connected };
  if (wanted.length === 0) return { _tag: "Connected", workspaceId: preferred };
  const known = candidates.every((workspaceId) => input.connectedRepositories.has(workspaceId));
  return { _tag: known ? "NotConnected" : "Unknown", workspaceId: preferred };
}

/** The Trevize page where a workspace connects GitHub repositories. */
export function connectRepositoriesUrl(baseUrl: string, workspaceSlug: string): string {
  return `${normalizeTrevizeBaseUrl(baseUrl)}/${encodeURIComponent(workspaceSlug)}/settings/integrations/github`;
}

/** Where cloud work on some repositories would run, as far as the last sync knows. */
export interface CloudPlacement {
  /** `unknown` when a workspace's repositories could not be listed; launching still tries. */
  readonly status: "connected" | "not-connected" | "unknown";
  /** The workspace it runs in, named only when the user has several. */
  readonly workspaceName: string | null;
  /** The Trevize page to connect the repositories on, when not connected anywhere. */
  readonly connectUrl: string | null;
}

const PLACEMENT_STATUS = {
  Connected: "connected",
  NotConnected: "not-connected",
  Unknown: "unknown",
} as const;

/** Places `repositoryIds` with the sync state; null when cloud work is unavailable. */
export function describeCloudPlacement(
  sync: TrevizeCloudSyncState,
  settings: Pick<TrevizeClientSettings, "baseUrl" | "workspaceId">,
  repositoryIds: ReadonlyArray<string>,
): CloudPlacement | null {
  if (!sync.signedIn) return null;
  const placement = placeRepositories({
    preferredWorkspaceId: settings.workspaceId,
    spaceWorkspaceIds: sync.spaceWorkspaceIds,
    connectedRepositories: sync.connectedRepositories,
    repositoryIds,
  });
  if (placement === null) return null;
  const workspace = sync.workspaces.find((candidate) => candidate.id === placement.workspaceId);
  const status = PLACEMENT_STATUS[placement._tag];
  return {
    status,
    workspaceName: sync.spaceWorkspaceIds.length > 1 ? (workspace?.name ?? null) : null,
    connectUrl:
      status === "not-connected" && workspace
        ? connectRepositoriesUrl(settings.baseUrl, workspace.slug)
        : null,
  };
}

export const sameCloudPlacement = (a: CloudPlacement | null, b: CloudPlacement | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.status === b.status &&
    a.workspaceName === b.workspaceName &&
    a.connectUrl === b.connectUrl);

/** Space tabs: the space chat first, then opened agents. The active tab lives in the route; `null` is the orchestrator. */
export function openSpaceTab(tabs: ReadonlyArray<string>, threadId: string): ReadonlyArray<string> {
  return tabs.includes(threadId) ? tabs : [...tabs, threadId];
}

/** Closes a tab; closing the active one activates its right neighbour, else its left, else the space chat. */
export function closeSpaceTab(
  tabs: ReadonlyArray<string>,
  threadId: string,
  active: string | null,
): { readonly tabs: ReadonlyArray<string>; readonly active: string | null } {
  const index = tabs.indexOf(threadId);
  if (index === -1) return { tabs, active };
  const next = tabs.filter((tab) => tab !== threadId);
  if (active !== threadId) return { tabs: next, active };
  return { tabs: next, active: next[index] ?? next[index - 1] ?? null };
}
