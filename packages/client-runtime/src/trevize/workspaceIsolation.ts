import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { TrevizeApiError } from "./api.ts";
import { trevizeOrigin } from "./connect.ts";
import type { TrevizePrincipalId, TrevizeWorkspaceId } from "./refs.ts";

/** Composite key isolating cloud adapter caches, subscriptions, and notifications. */
export interface WorkspaceScopedKey {
  readonly principal: TrevizePrincipalId;
  readonly workspaceId: TrevizeWorkspaceId;
  readonly resource: string;
}

/** Deterministic collision-free string form for `(principal, workspace, resource)`. */
function workspaceScopedKeyString(key: WorkspaceScopedKey): string {
  return JSON.stringify([key.principal, key.workspaceId, key.resource]);
}

interface ScopedCacheEntry<V> {
  readonly principal: TrevizePrincipalId;
  readonly workspaceId: TrevizeWorkspaceId;
  readonly resource: string;
  readonly value: V;
}

/**
 * In-memory query cache keyed strictly by `(principal, workspace, resource)`.
 * Evicting one workspace removes all of its resources without affecting any
 * other workspace or principal sharing the same Trevize Cloud connection.
 */
export class WorkspaceScopedCache<V> {
  private readonly entries = new Map<string, ScopedCacheEntry<V>>();

  get(
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
    resource: string,
  ): V | undefined {
    return this.entries.get(workspaceScopedKeyString({ principal, workspaceId, resource }))?.value;
  }

  has(principal: TrevizePrincipalId, workspaceId: TrevizeWorkspaceId, resource: string): boolean {
    return this.entries.has(workspaceScopedKeyString({ principal, workspaceId, resource }));
  }

  set(
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
    resource: string,
    value: V,
  ): void {
    this.entries.set(workspaceScopedKeyString({ principal, workspaceId, resource }), {
      principal,
      workspaceId,
      resource,
      value,
    });
  }

  delete(
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
    resource: string,
  ): boolean {
    return this.entries.delete(workspaceScopedKeyString({ principal, workspaceId, resource }));
  }

  entriesForWorkspace(
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
  ): ReadonlyArray<{ readonly resource: string; readonly value: V }> {
    const out: Array<{ readonly resource: string; readonly value: V }> = [];
    for (const entry of this.entries.values()) {
      if (entry.principal === principal && entry.workspaceId === workspaceId) {
        out.push({ resource: entry.resource, value: entry.value });
      }
    }
    return out;
  }

  entriesForPrincipal(
    principal: TrevizePrincipalId,
    resource?: string,
  ): ReadonlyArray<{
    readonly workspaceId: TrevizeWorkspaceId;
    readonly resource: string;
    readonly value: V;
  }> {
    const out: Array<{
      readonly workspaceId: TrevizeWorkspaceId;
      readonly resource: string;
      readonly value: V;
    }> = [];
    for (const entry of this.entries.values()) {
      if (entry.principal !== principal) continue;
      if (resource !== undefined && entry.resource !== resource) continue;
      out.push({
        workspaceId: entry.workspaceId,
        resource: entry.resource,
        value: entry.value,
      });
    }
    return out;
  }

  evictWorkspace(principal: TrevizePrincipalId, workspaceId: TrevizeWorkspaceId): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.principal === principal && entry.workspaceId === workspaceId) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  evictPrincipal(principal: TrevizePrincipalId): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.principal === principal) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}

interface ActiveSubscriptionEntry {
  readonly id: symbol;
  readonly principal: TrevizePrincipalId;
  readonly workspaceId: TrevizeWorkspaceId;
  readonly resource: string;
  readonly revoked: Deferred.Deferred<never, EnvironmentAuthorizationError>;
}

export interface WorkspaceSubscriptionHandle {
  /** Composite key `(principal, workspace, resource)` for this subscription. */
  readonly key: string;
  /** Completes with `EnvironmentAuthorizationError` when the owning workspace is revoked. */
  readonly revoked: Deferred.Deferred<never, EnvironmentAuthorizationError>;
  /** Removes this subscription when its stream finishes or is interrupted. */
  readonly unregister: Effect.Effect<void>;
}

export interface WorkspaceSubscriptionRegistry {
  readonly register: (
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
    resource: string,
  ) => Effect.Effect<WorkspaceSubscriptionHandle>;
  readonly revokeWorkspace: (
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
    error: EnvironmentAuthorizationError,
  ) => Effect.Effect<number>;
  readonly activeCount: (
    principal: TrevizePrincipalId,
    workspaceId: TrevizeWorkspaceId,
  ) => Effect.Effect<number>;
}

export const makeWorkspaceSubscriptionRegistry: Effect.Effect<WorkspaceSubscriptionRegistry> =
  Effect.gen(function* () {
    const activeRef = yield* Ref.make<ReadonlyMap<symbol, ActiveSubscriptionEntry>>(new Map());

    const register = Effect.fn("clientRuntime.trevize.workspaceSubscriptions.register")(function* (
      principal: TrevizePrincipalId,
      workspaceId: TrevizeWorkspaceId,
      resource: string,
    ) {
      const id = Symbol(workspaceScopedKeyString({ principal, workspaceId, resource }));
      const revoked = yield* Deferred.make<never, EnvironmentAuthorizationError>();
      const entry: ActiveSubscriptionEntry = {
        id,
        principal,
        workspaceId,
        resource,
        revoked,
      };
      yield* Ref.update(activeRef, (current) => new Map(current).set(id, entry));
      const unregister = Ref.update(activeRef, (current) => {
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      return {
        key: workspaceScopedKeyString({ principal, workspaceId, resource }),
        revoked,
        unregister,
      } satisfies WorkspaceSubscriptionHandle;
    });

    const revokeWorkspace = Effect.fn("clientRuntime.trevize.workspaceSubscriptions.revoke")(
      function* (
        principal: TrevizePrincipalId,
        workspaceId: TrevizeWorkspaceId,
        error: EnvironmentAuthorizationError,
      ) {
        const stopped = yield* Ref.modify(activeRef, (current) => {
          const matching: Array<ActiveSubscriptionEntry> = [];
          const remaining = new Map<symbol, ActiveSubscriptionEntry>();
          for (const [id, entry] of current) {
            if (entry.principal === principal && entry.workspaceId === workspaceId) {
              matching.push(entry);
            } else {
              remaining.set(id, entry);
            }
          }
          return [matching, remaining] as const;
        });
        for (const entry of stopped) {
          yield* Deferred.fail(entry.revoked, error).pipe(Effect.ignore);
        }
        return stopped.length;
      },
    );

    const activeCount = (principal: TrevizePrincipalId, workspaceId: TrevizeWorkspaceId) =>
      Ref.get(activeRef).pipe(
        Effect.map((current) => {
          let count = 0;
          for (const entry of current.values()) {
            if (entry.principal === principal && entry.workspaceId === workspaceId) {
              count += 1;
            }
          }
          return count;
        }),
      );

    return {
      register,
      revokeWorkspace,
      activeCount,
    } satisfies WorkspaceSubscriptionRegistry;
  });

const isTrevizeApiError = Schema.is(TrevizeApiError);
const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);

const MEMBERSHIP_REVOKED_PATTERN =
  /\b(?:membership[_\s-]?revoked|access[_\s-]?removed|(?:workspace|project|thread|principal)[_\s-]?access[_\s-]?revoked|principal[_\s-]?revoked|access[_\s-]?denied|not an active member|not a member|removed from (?:this |the )?workspace)\b/i;

/**
 * True when an error indicates the caller lost authorization or workspace
 * membership (HTTP 401/403, `EnvironmentAuthorizationError`, `unauthorized`,
 * or a membership-revoked denial code/body).
 */
export function isWorkspaceAccessRevokedError(error: unknown): boolean {
  if (isEnvironmentAuthorizationError(error)) {
    return true;
  }
  if (isTrevizeApiError(error)) {
    if (error.status === 401 || error.status === 403 || error.reason === "unauthorized") {
      return true;
    }
    return MEMBERSHIP_REVOKED_PATTERN.test(error.message);
  }
  if (error instanceof Error) {
    return MEMBERSHIP_REVOKED_PATTERN.test(error.message);
  }
  return false;
}

export const WORKSPACE_ACCESS_REMOVED_PREFIX = "Access removed:";

/**
 * Builds a non-retryable `EnvironmentAuthorizationError` for a revoked
 * workspace so open thread subscriptions stop and evict stale data.
 */
export function makeWorkspaceAccessRemovedError(input: {
  readonly workspaceId: TrevizeWorkspaceId;
  readonly workspaceName?: string;
  readonly detail?: string;
}): EnvironmentAuthorizationError {
  const target = input.workspaceName?.trim()
    ? `workspace "${input.workspaceName.trim()}"`
    : `workspace ${input.workspaceId}`;
  const suffix = input.detail?.trim() ? ` ${input.detail.trim()}` : "";
  return new EnvironmentAuthorizationError({
    message: `${WORKSPACE_ACCESS_REMOVED_PREFIX} You no longer have access to ${target}.${suffix}`,
    requiredScope: AuthOrchestrationReadScope,
  });
}

/** Recognizes access-removed errors in UI views to show a clear state instead of crashing. */
export function isAccessRemovedErrorMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return (
    message.startsWith(WORKSPACE_ACCESS_REMOVED_PREFIX) || MEMBERSHIP_REVOKED_PATTERN.test(message)
  );
}

/**
 * Pure check for whether a saved environment is an individual managed Trevize
 * Cloud sandbox (as opposed to the virtual `trevize-cloud` target or a
 * user-managed local/remote machine). Managed sandboxes stay in diagnostics
 * and are excluded from machine/connection/devices settings and bulk writes.
 */
export function isManagedTrevizeSandboxEnvironment(input: {
  readonly environmentId: EnvironmentId;
  readonly cloudEnvironmentId: EnvironmentId;
  readonly isPrimary: boolean;
  readonly routeHttpBaseUrls: ReadonlyArray<string>;
  readonly managedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly sessionEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly managedOrigins: ReadonlySet<string>;
}): boolean {
  if (input.isPrimary || input.environmentId === input.cloudEnvironmentId) {
    return false;
  }
  if (
    input.managedEnvironmentIds.has(input.environmentId) ||
    input.sessionEnvironmentIds.has(input.environmentId)
  ) {
    return true;
  }
  if (input.managedOrigins.size === 0) return false;
  return input.routeHttpBaseUrls.some((url) => {
    const origin = trevizeOrigin(url);
    return origin !== null && input.managedOrigins.has(origin);
  });
}
