import * as rawAppExtensionModule from "#app-extension";
import type { TrevizeAccount } from "@t3tools/client-runtime/trevize";
import { Atom } from "effect/reactivity";

import { trevizeAccountSource } from "../cloud/trevizeAccount";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { resolveStoredTrevizeCloudServerUrl } from "../trevize/settingsStore";
import type {
  AppExtension,
  AppExtensionModule,
  AppHostCloudConnectionSettings,
  AppHostServices,
} from "./types";

/** Reads the current effective Trevize Cloud connection settings (stored override or build default). */
function readHostCloudConnectionSettings(): AppHostCloudConnectionSettings {
  return {
    cloudServerUrl: resolveStoredTrevizeCloudServerUrl(),
  };
}

/**
 * Builds a reactive read-only atom over a Trevize account source's signed-in user id.
 * Returns `null` when signed out or when no Trevize account exists (public Code).
 * Reading it loads the account when nothing has yet: only the relay auth shell loads it
 * otherwise, and that shell runs only in builds with relay config.
 */
export function createAuthenticatedUserIdAtom(
  source: Pick<TrevizeAccount, "getSnapshot" | "subscribe" | "refresh">,
): Atom.Atom<string | null> {
  return Atom.make((get): string | null => {
    get.addFinalizer(
      source.subscribe(() => {
        get.setSelf(source.getSnapshot().userId);
      }),
    );
    const snapshot = source.getSnapshot();
    if (!snapshot.isLoaded) source.refresh();
    return snapshot.userId;
  }).pipe(Atom.withLabel("app-extension-authenticated-user-id"));
}

/** Reactive read-only atom of the host's signed-in Trevize Cloud user id, or `null`. */
export const hostAuthenticatedUserIdAtom: Atom.Atom<string | null> =
  createAuthenticatedUserIdAtom(trevizeAccountSource);

function readHostAuthenticatedUserId(): string | null {
  return trevizeAccountSource.getSnapshot().userId;
}

/** Constructs the host service bundle supplied to `#app-extension`'s `createAppExtension(host)`. */
export function createAppHostServices(): AppHostServices {
  return {
    connectionAtomRuntime,
    atomRegistry: appAtomRegistry,
    getCloudConnectionSettings: readHostCloudConnectionSettings,
    getAuthenticatedUserId: readHostAuthenticatedUserId,
    authenticatedUserIdAtom: hostAuthenticatedUserIdAtom,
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
