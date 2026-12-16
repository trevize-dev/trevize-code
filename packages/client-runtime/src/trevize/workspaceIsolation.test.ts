import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { TrevizeApiError } from "./api.ts";
import {
  TrevizeCloudEnvironmentId,
  TrevizeCloudProjectId,
  TrevizeCloudProjectRef,
  TrevizeCloudThreadId,
  TrevizeCloudThreadRef,
  TrevizePrincipalId,
  TrevizeWorkspaceId,
  makeCloudEnvironmentRef,
  makeCloudProjectRef,
  makeCloudThreadRef,
  principalIdForApiConfig,
} from "./refs.ts";
import {
  WORKSPACE_ACCESS_REMOVED_PREFIX,
  WorkspaceScopedCache,
  isAccessRemovedErrorMessage,
  isManagedTrevizeSandboxEnvironment,
  isWorkspaceAccessRevokedError,
  makeWorkspaceAccessRemovedError,
  makeWorkspaceSubscriptionRegistry,
} from "./workspaceIsolation.ts";

const decodeCloudProjectRef = Schema.decodeUnknownSync(TrevizeCloudProjectRef);
const decodeCloudThreadRef = Schema.decodeUnknownSync(TrevizeCloudThreadRef);

describe("trevize refs", () => {
  it("constructs branded references with distinct stable cloud thread id and runtime thread id", () => {
    const projectRef = makeCloudProjectRef({
      environmentId: EnvironmentId.make("trevize-cloud"),
      workspaceId: "ws_acme",
      projectId: "proj_acme",
    });
    expect(decodeCloudProjectRef(projectRef)).toEqual(projectRef);
    expect(projectRef.projectId).toBe(TrevizeCloudProjectId.make("proj_acme"));
    expect(projectRef.runtimeProjectId).toBe(ProjectId.make("proj_acme"));
    expect(projectRef.workspaceId).toBe(TrevizeWorkspaceId.make("ws_acme"));

    const threadRef = makeCloudThreadRef({
      environmentId: EnvironmentId.make("trevize-cloud"),
      workspaceId: "ws_acme",
      projectId: "proj_acme",
      trevizeThreadId: "tvz_thr_stable_1",
      runtimeThreadId: "rt_thr_ephemeral_1",
    });
    expect(decodeCloudThreadRef(threadRef)).toEqual(threadRef);
    expect(threadRef.trevizeThreadId).toBe(TrevizeCloudThreadId.make("tvz_thr_stable_1"));
    expect(threadRef.runtimeThreadId).toBe(ThreadId.make("rt_thr_ephemeral_1"));
    expect(String(threadRef.trevizeThreadId)).not.toBe(String(threadRef.runtimeThreadId));

    const envRef = makeCloudEnvironmentRef({
      environmentId: EnvironmentId.make("trevize-cloud"),
      workspaceId: "ws_acme",
      cloudEnvironmentId: "env_123",
    });
    expect(envRef.cloudEnvironmentId).toBe(TrevizeCloudEnvironmentId.make("env_123"));
  });

  it("derives deterministic principal ids that isolate different credentials and hosts", () => {
    const aliceA = principalIdForApiConfig({
      baseUrl: "https://cloud.trevize.dev/",
      apiKey: "tvz_alice_key",
    });
    const aliceB = principalIdForApiConfig({
      baseUrl: "https://cloud.trevize.dev",
      apiKey: "tvz_alice_key",
    });
    const bob = principalIdForApiConfig({
      baseUrl: "https://cloud.trevize.dev",
      apiKey: "tvz_bob_key",
    });
    const staging = principalIdForApiConfig({
      baseUrl: "https://staging.trevize.dev",
      apiKey: "tvz_alice_key",
    });

    expect(aliceA).toBe(aliceB);
    expect(aliceA).not.toBe(bob);
    expect(aliceA).not.toBe(staging);
  });
});

describe("WorkspaceScopedCache", () => {
  it("isolates entries by (principal, workspace, resource) and evicts a single workspace cleanly", () => {
    const cache = new WorkspaceScopedCache<string>();
    const alice = TrevizePrincipalId.make("principal:alice");
    const bob = TrevizePrincipalId.make("principal:bob");
    const acme = TrevizeWorkspaceId.make("ws_acme");
    const beacon = TrevizeWorkspaceId.make("ws_beacon");

    cache.set(alice, acme, "providers", "claude");
    cache.set(alice, acme, "projects", "acme-proj");
    cache.set(alice, beacon, "providers", "codex");
    cache.set(bob, beacon, "providers", "bob-codex");

    expect(cache.get(alice, acme, "providers")).toBe("claude");
    expect(cache.get(alice, beacon, "providers")).toBe("codex");
    expect(cache.get(bob, beacon, "providers")).toBe("bob-codex");

    const removed = cache.evictWorkspace(alice, beacon);
    expect(removed).toBe(1);
    expect(cache.get(alice, beacon, "providers")).toBeUndefined();
    expect(cache.get(alice, acme, "providers")).toBe("claude");
    expect(cache.get(alice, acme, "projects")).toBe("acme-proj");
    expect(cache.get(bob, beacon, "providers")).toBe("bob-codex");

    const removedAlice = cache.evictPrincipal(alice);
    expect(removedAlice).toBe(2);
    expect(cache.get(alice, acme, "providers")).toBeUndefined();
    expect(cache.get(bob, beacon, "providers")).toBe("bob-codex");
  });
});

describe("makeWorkspaceSubscriptionRegistry", () => {
  it.effect(
    "stops only the revoked workspace's subscriptions while leaving other workspaces live",
    () =>
      Effect.gen(function* () {
        const registry = yield* makeWorkspaceSubscriptionRegistry;
        const principal = TrevizePrincipalId.make("principal:alice");
        const acme = TrevizeWorkspaceId.make("ws_acme");
        const beacon = TrevizeWorkspaceId.make("ws_beacon");

        const acmeSub = yield* registry.register(principal, acme, "thread:rt_acme");
        const beaconSub = yield* registry.register(principal, beacon, "thread:rt_beacon");

        expect(yield* registry.activeCount(principal, acme)).toBe(1);
        expect(yield* registry.activeCount(principal, beacon)).toBe(1);

        const error = makeWorkspaceAccessRemovedError({
          workspaceId: beacon,
          workspaceName: "Beacon",
          detail: "membership_revoked",
        });
        const stopped = yield* registry.revokeWorkspace(principal, beacon, error);
        expect(stopped).toBe(1);

        expect(yield* registry.activeCount(principal, beacon)).toBe(0);
        expect(yield* registry.activeCount(principal, acme)).toBe(1);
        expect(yield* Deferred.isDone(acmeSub.revoked)).toBe(false);
        expect(yield* Deferred.isDone(beaconSub.revoked)).toBe(true);

        const beaconExit = yield* Effect.exit(Deferred.await(beaconSub.revoked));
        expect(Exit.isFailure(beaconExit)).toBe(true);
        if (Exit.isFailure(beaconExit)) {
          expect(Cause.squash(beaconExit.cause)).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
          });
        }

        yield* acmeSub.unregister;
        expect(yield* registry.activeCount(principal, acme)).toBe(0);
      }),
  );
});

describe("revocation & managed sandbox classification", () => {
  it("recognizes 401, 403, and membership-revoked API errors", () => {
    expect(
      isWorkspaceAccessRevokedError(
        new TrevizeApiError({ reason: "request", status: 403, message: "Forbidden" }),
      ),
    ).toBe(true);
    expect(
      isWorkspaceAccessRevokedError(
        new TrevizeApiError({ reason: "request", status: 401, message: "Unauthorized" }),
      ),
    ).toBe(true);
    expect(
      isWorkspaceAccessRevokedError(
        new TrevizeApiError({ reason: "request", status: 404, message: "membership_revoked" }),
      ),
    ).toBe(true);
    expect(
      isWorkspaceAccessRevokedError(
        new TrevizeApiError({ reason: "request", status: 500, message: "Internal error" }),
      ),
    ).toBe(false);

    expect(
      isAccessRemovedErrorMessage(`${WORKSPACE_ACCESS_REMOVED_PREFIX} You no longer have access.`),
    ).toBe(true);
    expect(isAccessRemovedErrorMessage("membership_revoked: no longer a member")).toBe(true);
    expect(isAccessRemovedErrorMessage("Connection timed out")).toBe(false);
  });

  it("identifies managed Trevize Cloud sandboxes without matching user-managed machines", () => {
    const cloudEnvId = EnvironmentId.make("trevize-cloud");
    const managedIds = new Set([EnvironmentId.make("sbx-managed")]);
    const sessionIds = new Set([EnvironmentId.make("sbx-session")]);
    const managedOrigins = new Set(["https://sbx.trevize.dev"]);

    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: EnvironmentId.make("sbx-managed"),
        cloudEnvironmentId: cloudEnvId,
        isPrimary: false,
        routeHttpBaseUrls: [],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(true);
    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: EnvironmentId.make("sbx-session"),
        cloudEnvironmentId: cloudEnvId,
        isPrimary: false,
        routeHttpBaseUrls: [],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(true);
    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: EnvironmentId.make("sbx-origin"),
        cloudEnvironmentId: cloudEnvId,
        isPrimary: false,
        routeHttpBaseUrls: ["https://sbx.trevize.dev/env/42"],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(true);
    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: cloudEnvId,
        cloudEnvironmentId: cloudEnvId,
        isPrimary: false,
        routeHttpBaseUrls: ["https://sbx.trevize.dev"],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(false);
    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: EnvironmentId.make("local"),
        cloudEnvironmentId: cloudEnvId,
        isPrimary: true,
        routeHttpBaseUrls: ["http://127.0.0.1:3773"],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(false);
    expect(
      isManagedTrevizeSandboxEnvironment({
        environmentId: EnvironmentId.make("remote-ssh"),
        cloudEnvironmentId: cloudEnvId,
        isPrimary: false,
        routeHttpBaseUrls: ["https://devbox.example.com"],
        managedEnvironmentIds: managedIds,
        sessionEnvironmentIds: sessionIds,
        managedOrigins,
      }),
    ).toBe(false);
  });
});
