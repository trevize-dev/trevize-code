import { useAtomValue } from "@effect/atom-react";
import { connectionRoutes, type ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import {
  TrevizeCloudProjection,
  TrevizeWorkspaceIsolation,
  trevizeOrigin,
  type TrevizeSync,
} from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  TREVIZE_SETTINGS_STORAGE_KEY,
  TrevizeClientSettings,
  defaultTrevizeSettings,
  syncStateValueAtom,
} from "./commands";

const DEFAULT_SETTINGS = defaultTrevizeSettings();

export interface ManagedSandboxContext {
  readonly managedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly sessionEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly managedOrigins: ReadonlySet<string>;
}

export interface ManagedSandboxCandidate {
  readonly environmentId: EnvironmentId;
  readonly entry?: ConnectionCatalogEntry;
}

export function buildManagedSandboxContext(
  sync: Pick<TrevizeSync.TrevizeCloudSyncState, "managedEnvironments" | "sessionEnvironments">,
  settings: Pick<TrevizeSync.TrevizeClientSettings, "managedOrigins">,
): ManagedSandboxContext {
  const managedOrigins = new Set<string>();
  for (const rawOrigin of settings.managedOrigins) {
    const normalized = trevizeOrigin(rawOrigin);
    if (normalized !== null) managedOrigins.add(normalized);
  }
  return {
    managedEnvironmentIds: new Set(sync.managedEnvironments.keys()),
    sessionEnvironmentIds: new Set(sync.sessionEnvironments.keys()),
    managedOrigins,
  };
}

function bearerRouteHttpBaseUrls(entry: ConnectionCatalogEntry | undefined): ReadonlyArray<string> {
  if (!entry || entry.profile === undefined) return [];
  const urls: Array<string> = [];
  for (const route of connectionRoutes(entry)) {
    if (Option.isSome(route.profile) && route.profile.value._tag === "BearerConnectionProfile") {
      urls.push(route.profile.value.httpBaseUrl);
    }
  }
  return urls;
}

/**
 * True when an environment is an individual managed Trevize Cloud sandbox
 * (rather than the single virtual `trevize-cloud` connection or a user-managed
 * local/remote machine).
 */
export function isManagedSandboxEnvironment(
  environment: ManagedSandboxCandidate,
  context: ManagedSandboxContext,
): boolean {
  return TrevizeWorkspaceIsolation.isManagedTrevizeSandboxEnvironment({
    environmentId: environment.environmentId,
    cloudEnvironmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
    isPrimary: environment.entry?.target._tag === "PrimaryConnectionTarget",
    routeHttpBaseUrls: bearerRouteHttpBaseUrls(environment.entry),
    managedEnvironmentIds: context.managedEnvironmentIds,
    sessionEnvironmentIds: context.sessionEnvironmentIds,
    managedOrigins: context.managedOrigins,
  });
}

/**
 * Excludes individual managed Trevize Cloud sandboxes from connection, device,
 * and machine lists while keeping user-managed local and remote machines intact.
 */
export function filterOutManagedSandboxes<T extends ManagedSandboxCandidate>(
  environments: ReadonlyArray<T>,
  context: ManagedSandboxContext,
): ReadonlyArray<T> {
  return environments.filter((environment) => !isManagedSandboxEnvironment(environment, context));
}

/**
 * Keeps only user-managed local and remote machines for bulk machine settings
 * writes, machine provider setup, and bulk machine updates (excluding both
 * individual managed sandboxes and the virtual `trevize-cloud` connection).
 */
export function filterUserManagedMachines<T extends ManagedSandboxCandidate>(
  environments: ReadonlyArray<T>,
  context: ManagedSandboxContext,
): ReadonlyArray<T> {
  return environments.filter(
    (environment) =>
      environment.environmentId !== TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID &&
      !isManagedSandboxEnvironment(environment, context),
  );
}

export function useManagedSandboxContext(): ManagedSandboxContext {
  const sync = useAtomValue(syncStateValueAtom);
  const [settings] = useLocalStorage(
    TREVIZE_SETTINGS_STORAGE_KEY,
    DEFAULT_SETTINGS,
    TrevizeClientSettings,
  );
  return buildManagedSandboxContext(sync, settings);
}

export function useNonManagedSandboxEnvironments<T extends ManagedSandboxCandidate>(
  environments: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const context = useManagedSandboxContext();
  return filterOutManagedSandboxes(environments, context);
}

export function useUserManagedMachines<T extends ManagedSandboxCandidate>(
  environments: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const context = useManagedSandboxContext();
  return filterUserManagedMachines(environments, context);
}
