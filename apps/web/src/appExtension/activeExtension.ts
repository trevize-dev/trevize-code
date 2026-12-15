import * as rawAppExtensionModule from "#app-extension";
import type { TrevizeCloudSession } from "@t3tools/client-runtime/trevize";
import type { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import { cloudProjectWorkspacesRef, connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { cloudProjectWorkspacesAtom } from "../trevize/cloudEnvironment";
import { defaultTrevizeCloudServerUrl, readStoredTrevizeSettings } from "../trevize/settingsStore";
import type {
  AppExtension,
  AppExtensionModule,
  AppHostCloudConnectionSettings,
  AppHostServices,
  CloudProjectWorkspaceLookup,
  CloudProjectWorkspaceOwner,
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
    cloudProjectWorkspaces: hostCloudProjectWorkspaces,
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
