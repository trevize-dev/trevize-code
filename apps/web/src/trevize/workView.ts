import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { TrevizeApi } from "@t3tools/client-runtime/trevize";
import type { ScopedProjectRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { isGuestPage } from "~/guestPage";
import { resolveStorage } from "~/lib/storage";
import { environmentProjects } from "~/state/projects";
import { cloudProjectWorkspacesAtom, isTrevizeCloudEnvironment } from "./cloudEnvironment";
import { hasCredentialAtom, syncStateValueAtom } from "./commands";

/** Whose work the sidebar lists. It only filters: a thread's project decides where it runs. */
export type WorkView = "inbox" | "all" | "personal" | `workspace:${string}`;

type OwnerWorkspace = Pick<
  TrevizeApi.TrevizeWorkspace,
  "id" | "name" | "slug" | "logo" | "role" | "isOwner"
>;

export interface ViewWorkspace extends OwnerWorkspace {
  /** Its place in the account's list, which picks the color of its mark. */
  readonly tone: number;
}

export const workspaceView = (workspaceId: string): WorkView => `workspace:${workspaceId}`;

/** What Trevize last said about who owns what, so a restart shows the same view at once. */
const WorkOwnership = Schema.Struct({
  workspaces: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      slug: Schema.String,
      logo: Schema.optional(Schema.NullOr(Schema.String)),
      role: Schema.optional(Schema.String),
      isOwner: Schema.optional(Schema.Boolean),
    }),
  ),
  /** Workspace ids by Trevize Cloud project id. */
  cloudProjects: Schema.Record(Schema.String, Schema.String),
  /** Workspace ids by the environment id of a sandbox Trevize started. */
  sandboxes: Schema.Record(Schema.String, Schema.String),
});
type WorkOwnership = typeof WorkOwnership.Type;

const NO_OWNERSHIP: WorkOwnership = { workspaces: [], cloudProjects: {}, sandboxes: {} };

const decodePersisted = Schema.decodeUnknownOption(
  Schema.Struct({
    view: Schema.String,
    ownership: WorkOwnership,
    workspaceOrder: Schema.optional(Schema.Array(Schema.String)),
  }),
);

export function parseWorkView(value: string): WorkView {
  if (value === "inbox" || value === "personal") return value;
  const workspaceId = value.startsWith("workspace:") ? value.slice("workspace:".length) : "";
  return workspaceId === "" ? "all" : workspaceView(workspaceId);
}

interface WorkViewStore {
  readonly view: WorkView;
  readonly ownership: WorkOwnership;
  /** Workspace ids as this device arranged them. Outlives a sign-out, unlike the ownership. */
  readonly workspaceOrder: ReadonlyArray<string>;
}

const useWorkViewStore = create<WorkViewStore>()(
  persist((): WorkViewStore => ({ view: "all", ownership: NO_OWNERSHIP, workspaceOrder: [] }), {
    name: "t3code:trevize:work-view:v1",
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
    merge: (persisted, current) =>
      Option.match(decodePersisted(persisted), {
        onNone: () => current,
        onSome: ({ view, ownership, workspaceOrder = [] }) => ({
          view: parseWorkView(view),
          ownership,
          workspaceOrder,
        }),
      }),
  }),
);

export function setWorkView(view: WorkView): void {
  useWorkViewStore.setState({ view });
}

/** The arranged workspaces first, then any others in the account's order. */
function arrangeWorkspaces<T extends { readonly id: string }>(
  workspaces: ReadonlyArray<T>,
  order: ReadonlyArray<string>,
): ReadonlyArray<T> {
  const place = ({ id }: T) => {
    const index = order.indexOf(id);
    return index === -1 ? order.length : index;
  };
  return workspaces.toSorted((left, right) => place(left) - place(right));
}

/** Moves a workspace to where another one is, and remembers the arrangement on this device. */
export function moveWorkspace(workspaceId: string, targetId: string): void {
  const { ownership, workspaceOrder } = useWorkViewStore.getState();
  const ids = arrangeWorkspaces(ownership.workspaces, workspaceOrder).map(({ id }) => id);
  const from = ids.indexOf(workspaceId);
  const to = ids.indexOf(targetId);
  if (from === -1 || to === -1 || from === to) return;
  useWorkViewStore.setState({
    workspaceOrder: ids.toSpliced(from, 1).toSpliced(to, 0, workspaceId),
  });
}

function updateOwnership(update: (current: WorkOwnership) => WorkOwnership): void {
  const { ownership } = useWorkViewStore.getState();
  const next = update(ownership);
  // Trevize is listed every few seconds and rarely differs.
  if (JSON.stringify(next) !== JSON.stringify(ownership)) {
    useWorkViewStore.setState({ ownership: next });
  }
}

/** Keeps the stored ownership current, and forgets it once this device is signed out. */
export function startWorkOwnershipSync(registry: AtomRegistry.AtomRegistry): void {
  if (isGuestPage()) return;
  registry.subscribe(
    syncStateValueAtom,
    (sync) => {
      if (sync.lastSyncedAt === null) return;
      updateOwnership((current) => ({
        ...current,
        workspaces: sync.workspaces.map(({ id, name, slug, logo, role, isOwner }) => ({
          id,
          name,
          slug,
          logo: logo ?? null,
          ...(role !== undefined ? { role } : {}),
          ...(isOwner !== undefined ? { isOwner } : {}),
        })),
        sandboxes: Object.fromEntries(
          [...sync.managedEnvironments].map(([id, environment]) => [id, environment.workspaceId]),
        ),
      }));
    },
    { immediate: true },
  );
  registry.subscribe(
    cloudProjectWorkspacesAtom,
    (projects) => {
      // Empty until Trevize Cloud connects.
      if (projects.size === 0) return;
      updateOwnership((current) => ({
        ...current,
        cloudProjects: Object.fromEntries(
          [...projects].map(([projectId, info]) => [projectId, info.workspaceId]),
        ),
      }));
    },
    { immediate: true },
  );
  registry.subscribe(
    hasCredentialAtom,
    (result) => {
      if (Option.contains(AsyncResult.value(result), false)) updateOwnership(() => NO_OWNERSHIP);
    },
    { immediate: true },
  );
}

type OwnableProject = Pick<EnvironmentProject, "environmentId" | "id" | "repositoryIdentity">;

const projectKeyOf = (project: OwnableProject) =>
  scopedProjectKey(scopeProjectRef(project.environmentId, project.id));

// A fork belongs with the repository it was forked from as well as with itself.
const repositoryKeysOf = ({ repositoryIdentity: identity }: OwnableProject): string[] =>
  identity
    ? [identity.canonicalKey, ...(identity.origin ? [identity.origin.canonicalKey] : [])]
    : [];

/**
 * The workspaces each project belongs to, none of them for personal work. A cloud project or a
 * sandbox belongs to its workspace; any other project belongs to every workspace with a cloud
 * project for the same repository. A cloud project Trevize has not described yet is left out.
 */
function resolveProjectOwners(input: {
  readonly projects: ReadonlyArray<OwnableProject>;
  readonly ownership: Pick<WorkOwnership, "cloudProjects" | "sandboxes">;
}): ReadonlyMap<string, ReadonlySet<string>> {
  const { cloudProjects, sandboxes } = input.ownership;
  const owners = new Map<string, ReadonlySet<string>>();
  const workspacesByRepository = new Map<string, Set<string>>();
  const elsewhere: OwnableProject[] = [];
  for (const project of input.projects) {
    if (!isTrevizeCloudEnvironment(project.environmentId)) {
      const workspaceId = sandboxes[project.environmentId];
      if (workspaceId === undefined) elsewhere.push(project);
      else owners.set(projectKeyOf(project), new Set([workspaceId]));
      continue;
    }
    const workspaceId = cloudProjects[project.id];
    if (workspaceId === undefined) continue;
    owners.set(projectKeyOf(project), new Set([workspaceId]));
    for (const key of repositoryKeysOf(project)) {
      const workspaces = workspacesByRepository.get(key);
      if (workspaces) workspaces.add(workspaceId);
      else workspacesByRepository.set(key, new Set([workspaceId]));
    }
  }
  for (const project of elsewhere) {
    owners.set(
      projectKeyOf(project),
      new Set(
        repositoryKeysOf(project).flatMap((key) => [...(workspacesByRepository.get(key) ?? [])]),
      ),
    );
  }
  return owners;
}

/** Project keys a view lists, or null when it lists everything. */
function projectKeysInView(
  view: WorkView,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> | null {
  if (view === "all" || view === "inbox") return null;
  const keys = new Set<string>();
  for (const [key, workspaceIds] of owners) {
    const listed =
      view === "personal"
        ? workspaceIds.size === 0
        : [...workspaceIds].some((workspaceId) => workspaceView(workspaceId) === view);
    if (listed) keys.add(key);
  }
  return keys;
}

export interface WorkViewState {
  readonly view: WorkView;
  /** Set only in a workspace's own view. */
  readonly workspace: ViewWorkspace | null;
  readonly workspaces: ReadonlyArray<ViewWorkspace>;
  /** Whether the work rail is shown: any account with at least one Trevize workspace. */
  readonly pickable: boolean;
  /** Whether there is more than one place to look, showing All work and Personal on the rail. */
  readonly multiplePlaces: boolean;
  /** `scopedProjectKey`s the view lists, or null when it lists everything. */
  readonly projectKeys: ReadonlySet<string> | null;
  readonly owners: ReadonlyMap<string, ReadonlySet<string>>;
}

export function resolveWorkView(input: {
  readonly stored: WorkView;
  readonly ownership: WorkOwnership;
  readonly workspaceOrder?: ReadonlyArray<string>;
  readonly projects: ReadonlyArray<OwnableProject>;
}): WorkViewState {
  const owners = resolveProjectOwners(input);
  // The tone comes from the account's order, so moving a workspace keeps its color.
  const workspaces = arrangeWorkspaces(
    input.ownership.workspaces.map((workspace, tone) => ({ ...workspace, tone })),
    input.workspaceOrder ?? [],
  );
  const hasPersonalWork = [...owners.values()].some((workspaceIds) => workspaceIds.size === 0);
  const pickable = workspaces.length > 0;
  const multiplePlaces = workspaces.length > 1 || (workspaces.length === 1 && hasPersonalWork);
  if (!pickable) {
    return {
      view: "all",
      workspace: null,
      workspaces,
      pickable: false,
      multiplePlaces: false,
      projectKeys: null,
      owners,
    };
  }
  if (input.stored === "inbox") {
    return {
      view: "inbox",
      workspace: null,
      workspaces,
      pickable: true,
      multiplePlaces,
      projectKeys: null,
      owners,
    };
  }
  if (!multiplePlaces) {
    const soleWorkspace = workspaces[0]!;
    return {
      view: workspaceView(soleWorkspace.id),
      workspace: soleWorkspace,
      workspaces,
      pickable: true,
      multiplePlaces: false,
      projectKeys: null,
      owners,
    };
  }
  const workspace = workspaces.find((candidate) => workspaceView(candidate.id) === input.stored);
  // A workspace this account has left opens on All work.
  const view = workspace || input.stored === "personal" ? input.stored : "all";
  return {
    view,
    workspace: workspace ?? null,
    workspaces,
    pickable: true,
    multiplePlaces: true,
    projectKeys: projectKeysInView(view, owners),
    owners,
  };
}

interface ProjectGroupRefs {
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
}

/** The project groups a view lists: those with a member in it. */
export function projectGroupsInView<T extends ProjectGroupRefs>(
  groups: T[],
  projectKeys: ReadonlySet<string> | null,
): T[] {
  if (projectKeys === null) return groups;
  return groups.filter((group) =>
    group.memberProjectRefs.some((ref) => projectKeys.has(scopedProjectKey(ref))),
  );
}

/** Every project group, the view's own ones first. */
export function projectGroupsByView<T extends ProjectGroupRefs>(
  groups: T[],
  projectKeys: ReadonlySet<string> | null,
): T[] {
  const inView = projectGroupsInView(groups, projectKeys);
  return inView.length === groups.length
    ? groups
    : [...inView, ...groups.filter((group) => !inView.includes(group))];
}

const workViewStoreAtom = Atom.make((get) => {
  get.addFinalizer(useWorkViewStore.subscribe((store) => get.setSelf(store)));
  return useWorkViewStore.getState();
});

export const workViewAtom = Atom.make((get): WorkViewState => {
  const { view, ownership, workspaceOrder } = get(workViewStoreAtom);
  return resolveWorkView({
    stored: view,
    ownership,
    workspaceOrder,
    projects: get(environmentProjects.projectsAtom),
  });
}).pipe(Atom.withLabel("trevize-work-view"));

export function useWorkView(): WorkViewState {
  return useAtomValue(workViewAtom);
}

/** Whether a signed-in device has yet to hear which workspaces its account has. */
export function useViewWorkspacesPending(): boolean {
  const { workspaces } = useWorkView();
  const { lastSyncedAt } = useAtomValue(syncStateValueAtom);
  const signedOut = Option.contains(AsyncResult.value(useAtomValue(hasCredentialAtom)), false);
  return workspaces.length === 0 && lastSyncedAt === null && !signedOut;
}

/** The workspace to name beside a project's work: null unless the list on screen mixes several. */
const projectWorkspaceMarkAtom = Atom.family((projectKey: string) =>
  Atom.make((get): ViewWorkspace | null => {
    const { view, workspaces, owners } = get(workViewAtom);
    if ((view !== "all" && view !== "inbox") || workspaces.length < 2) return null;
    const [workspaceId, ...others] = owners.get(projectKey) ?? [];
    if (workspaceId === undefined || others.length > 0) return null;
    return workspaces.find((workspace) => workspace.id === workspaceId) ?? null;
  }),
);

export function useProjectWorkspaceMark(projectKey: string): ViewWorkspace | null {
  return useAtomValue(projectWorkspaceMarkAtom(projectKey));
}
