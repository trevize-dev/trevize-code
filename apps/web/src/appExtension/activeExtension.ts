import * as rawAppExtensionModule from "#app-extension";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  TrevizeCloudProjection,
  type TrevizeAccount,
  type TrevizeCloudSession,
} from "@t3tools/client-runtime/trevize";
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import { trevizeAccountSource } from "../cloud/trevizeAccount";
import { cloudProjectWorkspacesRef, connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "../state/projects";
import { environmentThreadShells } from "../state/threads";
import { cloudProjectWorkspacesAtom } from "../trevize/cloudEnvironment";
import { defaultTrevizeCloudServerUrl, readStoredTrevizeSettings } from "../trevize/settingsStore";
import type {
  AppExtension,
  AppExtensionModule,
  AppHostCloudConnectionSettings,
  AppHostServices,
  AppHostThreadSummary,
  CloudProjectWorkspaceLookup,
  CloudProjectWorkspaceOwner,
  CloudThreadSubscriptionLookup,
} from "./types";

export function toCloudProjectWorkspaceOwner(
  info: TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo,
): CloudProjectWorkspaceOwner {
  return {
    id: info.workspaceId,
    slug: info.workspaceSlug,
    name: info.workspaceName,
  };
}

const cloudProjectWorkspaceOwnersAtom: Atom.Atom<
  ReadonlyMap<ProjectId, CloudProjectWorkspaceOwner>
> = Atom.make((get): ReadonlyMap<ProjectId, CloudProjectWorkspaceOwner> => {
  const live = get(cloudProjectWorkspacesAtom);
  const owners = new Map<ProjectId, CloudProjectWorkspaceOwner>();
  for (const [projectId, info] of live) {
    owners.set(projectId, toCloudProjectWorkspaceOwner(info));
  }
  return owners;
}).pipe(Atom.withLabel("app-extension-cloud-project-workspaces"));

/** Reads the current effective Trevize Cloud connection settings (stored override or build default). */
function readHostCloudConnectionSettings(): AppHostCloudConnectionSettings {
  return {
    cloudServerUrl: readStoredTrevizeSettings().cloudServerUrl ?? defaultTrevizeCloudServerUrl(),
  };
}

/**
 * Builds a reactive read-only atom over a Trevize account source's signed-in user id.
 * Returns `null` when signed out or when no Trevize account exists (public Code).
 */
export function createAuthenticatedUserIdAtom(
  source: Pick<TrevizeAccount, "getSnapshot" | "subscribe">,
): Atom.Atom<string | null> {
  return Atom.make((get): string | null => {
    get.addFinalizer(
      source.subscribe(() => {
        get.setSelf(source.getSnapshot().userId);
      }),
    );
    return source.getSnapshot().userId;
  }).pipe(Atom.withLabel("app-extension-authenticated-user-id"));
}

/** Reactive read-only atom of the host's signed-in Trevize Cloud user id, or `null`. */
export const hostAuthenticatedUserIdAtom: Atom.Atom<string | null> =
  createAuthenticatedUserIdAtom(trevizeAccountSource);

function readHostAuthenticatedUserId(): string | null {
  return trevizeAccountSource.getSnapshot().userId;
}

const cloudThreadSummaryAtomFamily = Atom.family((threadId: ThreadId) =>
  Atom.make((get): AppHostThreadSummary | null => {
    const environmentId = TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;
    const ref = scopeThreadRef(environmentId, threadId);
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell === null) {
      return null;
    }
    const project = get(
      environmentProjects.projectAtom(scopeProjectRef(environmentId, shell.projectId)),
    );
    const workspaceInfo = get(cloudProjectWorkspacesAtom).get(shell.projectId);
    return {
      ref,
      title: shell.title,
      status: shell.latestRun?.status ?? shell.source.status,
      projectId: shell.projectId,
      projectName: project?.title ?? workspaceInfo?.projectName ?? null,
      branch: shell.branch,
      updatedAt: shell.updatedAt,
    };
  }).pipe(Atom.withLabel(`app-extension-cloud-thread:${threadId}`)),
);

const cloudThreadsListAtom: Atom.Atom<ReadonlyArray<AppHostThreadSummary>> = Atom.make(
  (get): ReadonlyArray<AppHostThreadSummary> => {
    const environmentId = TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;
    const shells = get(environmentThreadShells.environmentThreadsAtom(environmentId));
    if (shells.length === 0) {
      return [];
    }
    const projects = get(environmentProjects.projectsAtom);
    const projectTitleById = new Map<ProjectId, string>();
    for (const project of projects) {
      if (project.environmentId === environmentId) {
        projectTitleById.set(project.id, project.title);
      }
    }
    const workspaceInfoById = get(cloudProjectWorkspacesAtom);
    return shells.map((shell) => ({
      ref: scopeThreadRef(environmentId, shell.id),
      title: shell.title,
      status: shell.status,
      projectId: shell.projectId,
      projectName:
        projectTitleById.get(shell.projectId) ??
        workspaceInfoById.get(shell.projectId)?.projectName ??
        null,
      branch: shell.branch,
      updatedAt: String(shell.updatedAt),
    }));
  },
).pipe(Atom.withLabel("app-extension-cloud-threads"));

/** Read-only host lookup over existing T3 environment subscriptions for Trevize Cloud threads. */
export const hostCloudThreads: CloudThreadSubscriptionLookup = {
  threadAtom: cloudThreadSummaryAtomFamily,
  listAtom: cloudThreadsListAtom,
};

/** Read-only host lookup from a Trevize Cloud project to its owning workspace. */
export const hostCloudProjectWorkspaces: CloudProjectWorkspaceLookup = {
  atom: cloudProjectWorkspaceOwnersAtom,
  get: (projectId) => {
    const info = Effect.runSync(SubscriptionRef.get(cloudProjectWorkspacesRef)).get(projectId);
    return info ? toCloudProjectWorkspaceOwner(info) : null;
  },
};

/** Constructs the host service bundle supplied to `#app-extension`'s `createAppExtension(host)`. */
export function createAppHostServices(): AppHostServices {
  return {
    connectionAtomRuntime,
    atomRegistry: appAtomRegistry,
    getCloudConnectionSettings: readHostCloudConnectionSettings,
    getAuthenticatedUserId: readHostAuthenticatedUserId,
    authenticatedUserIdAtom: hostAuthenticatedUserIdAtom,
    cloudProjectWorkspaces: hostCloudProjectWorkspaces,
    cloudThreads: hostCloudThreads,
  };
}

/**
 * Instantiates an `#app-extension` module against the supplied host services.
 * Supports both the factory export (`createAppExtension(host)`) and the legacy static
 * `appExtension` export; `createAppExtension` takes precedence when both are present.
 */
export function resolveAppExtensionModule(
  extensionModule: AppExtensionModule,
  host: AppHostServices,
): AppExtension {
  if (typeof extensionModule.createAppExtension === "function") {
    return extensionModule.createAppExtension(host);
  }
  return extensionModule.appExtension ?? {};
}

let cachedActiveAppExtension: AppExtension | null = null;

/**
 * Resolves and caches the build-time `#app-extension` singleton once.
 * Called during `startAppServices()` before atoms subscribe to `connectionAtomRuntime`.
 */
export function getActiveAppExtension(): AppExtension {
  if (cachedActiveAppExtension === null) {
    cachedActiveAppExtension = resolveAppExtensionModule(
      rawAppExtensionModule,
      createAppHostServices(),
    );
  }
  return cachedActiveAppExtension;
}
