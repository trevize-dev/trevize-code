import { describe, expect, it, vi } from "@effect/vitest";
import {
  TrevizeCloudSession,
  TrevizeRefs,
  createTrevizeAccount,
  type TrevizeRelayTokenLookup,
} from "@t3tools/client-runtime/trevize";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import * as testAppExtensionModule from "../../test/fixtures/testAppExtension";
import { TEST_EXTENSION_PROJECT_ID } from "../../test/fixtures/testAppExtension";
import { cloudProjectWorkspacesRef, connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  createAppHostServices,
  createAuthenticatedUserIdAtom,
  hostAuthenticatedUserIdAtom,
  hostCloudProjectWorkspaces,
  hostCloudThreads,
  resolveAppExtensionModule,
} from "./activeExtension";
import * as defaultExtensionModule from "./defaultExtension";
import type { AppExtension, AppHostServices } from "./types";

function makeCloudProjectWorkspaceInfo(input: {
  readonly projectId: ProjectId;
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  readonly workspaceName: string;
  readonly projectName?: string;
}): TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo {
  const workspaceId = TrevizeRefs.TrevizeWorkspaceId.make(input.workspaceId);
  return {
    ref: {
      environmentId: EnvironmentId.make("trevize-cloud"),
      workspaceId,
      projectId: TrevizeRefs.TrevizeCloudProjectId.make("cloud-proj-1"),
      runtimeProjectId: input.projectId,
    },
    workspaceId,
    workspaceSlug: input.workspaceSlug,
    workspaceName: input.workspaceName,
    projectId: input.projectId,
    projectName: input.projectName ?? "Fixture Project",
  };
}

describe("resolveAppExtensionModule and AppHostServices", () => {
  it("keeps the public default extension empty and contributing nothing", () => {
    const extension = resolveAppExtensionModule(defaultExtensionModule, createAppHostServices());
    expect(extension).toEqual({});
    expect(extension.Shell).toBeUndefined();
    expect(extension.WorkspaceRoute).toBeUndefined();
    expect(extension.modeSwitchActions).toBeUndefined();
    expect(extension.resourceActions).toBeUndefined();
    expect(extension.settingsDestinations).toBeUndefined();
    expect(extension.servicesLayer).toBeUndefined();
  });

  it("supports static appExtension exports and prefers createAppExtension when both exist", () => {
    const host = createAppHostServices();
    const staticExtension: AppExtension = {
      modeSwitchActions: [{ id: "static", label: "Static", targetMode: "workspace" }],
    };
    const factoryExtension: AppExtension = {
      modeSwitchActions: [{ id: "factory", label: "Factory", targetMode: "workspace" }],
    };

    expect(resolveAppExtensionModule({ appExtension: staticExtension }, host)).toBe(
      staticExtension,
    );
    expect(
      resolveAppExtensionModule(
        {
          appExtension: staticExtension,
          createAppExtension: () => factoryExtension,
        },
        host,
      ),
    ).toBe(factoryExtension);
  });

  it("passes the shared connection runtime, atom registry, cloud settings, and workspace lookup to createAppExtension", () => {
    const host = createAppHostServices();
    expect(host.connectionAtomRuntime).toBe(connectionAtomRuntime);
    expect(host.atomRegistry).toBe(appAtomRegistry);
    expect(host.getCloudConnectionSettings()).toEqual({
      cloudServerUrl: TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
    });
    expect(host.getAuthenticatedUserId()).toBeNull();
    expect(host.authenticatedUserIdAtom).toBe(hostAuthenticatedUserIdAtom);
    expect(host.cloudProjectWorkspaces).toBe(hostCloudProjectWorkspaces);
    expect(host.cloudThreads).toBe(hostCloudThreads);

    const atomSpy = vi.spyOn(connectionAtomRuntime, "atom");
    let currentServerUrl: string | null = "https://cloud-initial.trevize.test";
    const observedHosts: Array<AppHostServices> = [];

    const customHost: AppHostServices = {
      ...host,
      getCloudConnectionSettings: () => ({ cloudServerUrl: currentServerUrl }),
    };

    try {
      const extension = resolveAppExtensionModule(
        {
          createAppExtension: (receivedHost) => {
            observedHosts.push(receivedHost);
            return testAppExtensionModule.createAppExtension(receivedHost);
          },
        },
        customHost,
      );

      expect(observedHosts).toEqual([customHost]);
      expect(atomSpy).toHaveBeenCalledTimes(1);
      expect(extension.Shell).toBeTypeOf("function");
      expect(extension.WorkspaceRoute).toBeTypeOf("function");
      expect(extension.servicesLayer).toBe(Layer.empty);

      // Settings accessor stays dynamic rather than frozen at extension creation time.
      expect(observedHosts[0]?.getCloudConnectionSettings().cloudServerUrl).toBe(
        "https://cloud-initial.trevize.test",
      );
      currentServerUrl = "https://cloud-updated.trevize.test";
      expect(observedHosts[0]?.getCloudConnectionSettings().cloudServerUrl).toBe(
        "https://cloud-updated.trevize.test",
      );
    } finally {
      atomSpy.mockRestore();
    }
  });

  it.live(
    "exposes live read-only cloud project workspace ownership via get() and reactive atom",
    () =>
      Effect.gen(function* () {
        const registry = AtomRegistry.make();
        const host = createAppHostServices();

        expect(host.cloudProjectWorkspaces.get(TEST_EXTENSION_PROJECT_ID)).toBeNull();
        expect(registry.get(host.cloudProjectWorkspaces.atom).size).toBe(0);

        const observedUpdates: Array<
          ReadonlyMap<ProjectId, { id: string; slug: string; name: string }>
        > = [];
        const unsubscribe = registry.subscribe(
          host.cloudProjectWorkspaces.atom,
          (value) => {
            observedUpdates.push(value);
          },
          { immediate: true },
        );

        return yield* Effect.gen(function* () {
          const workspaceInfo = makeCloudProjectWorkspaceInfo({
            projectId: TEST_EXTENSION_PROJECT_ID,
            workspaceId: "ws-acme",
            workspaceSlug: "acme",
            workspaceName: "Acme Corp",
          });
          yield* SubscriptionRef.set(
            cloudProjectWorkspacesRef,
            new Map([[TEST_EXTENSION_PROJECT_ID, workspaceInfo]]),
          );

          expect(host.cloudProjectWorkspaces.get(TEST_EXTENSION_PROJECT_ID)).toEqual({
            id: "ws-acme",
            slug: "acme",
            name: "Acme Corp",
          });

          yield* Effect.promise(() =>
            vi.waitFor(() => {
              expect(
                registry.get(host.cloudProjectWorkspaces.atom).get(TEST_EXTENSION_PROJECT_ID),
              ).toEqual({
                id: "ws-acme",
                slug: "acme",
                name: "Acme Corp",
              });
            }),
          );

          expect(observedUpdates.at(-1)?.get(TEST_EXTENSION_PROJECT_ID)).toEqual({
            id: "ws-acme",
            slug: "acme",
            name: "Acme Corp",
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              unsubscribe();
              registry.dispose();
            }),
          ),
        );
      }).pipe(Effect.ensuring(SubscriptionRef.set(cloudProjectWorkspacesRef, new Map()))),
  );

  it.live("allows an extension to derive atoms from host.cloudProjectWorkspaces.atom", () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const host = createAppHostServices();
      const projectOwnerSlugAtom = Atom.make(
        (get) => get(host.cloudProjectWorkspaces.atom).get(TEST_EXTENSION_PROJECT_ID)?.slug ?? null,
      );

      const unsubscribe = registry.subscribe(projectOwnerSlugAtom, () => {}, { immediate: true });
      return yield* Effect.gen(function* () {
        expect(registry.get(projectOwnerSlugAtom)).toBeNull();
        yield* SubscriptionRef.set(
          cloudProjectWorkspacesRef,
          new Map([
            [
              TEST_EXTENSION_PROJECT_ID,
              makeCloudProjectWorkspaceInfo({
                projectId: TEST_EXTENSION_PROJECT_ID,
                workspaceId: "ws-beacon",
                workspaceSlug: "beacon",
                workspaceName: "Beacon Labs",
              }),
            ],
          ]),
        );

        yield* Effect.promise(() =>
          vi.waitFor(() => {
            expect(registry.get(projectOwnerSlugAtom)).toBe("beacon");
          }),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            unsubscribe();
            registry.dispose();
          }),
        ),
      );
    }).pipe(Effect.ensuring(SubscriptionRef.set(cloudProjectWorkspacesRef, new Map()))),
  );

  it("exposes the authenticated user id as null when signed out and reacts to Trevize account changes", async () => {
    const relayJwt = (sub: string) =>
      [
        btoa(JSON.stringify({ alg: "EdDSA" })).replace(/=+$/, ""),
        btoa(JSON.stringify({ sub })).replace(/=+$/, ""),
        "c2lnbmF0dXJl",
      ].join(".");

    const lookups: Array<TrevizeRelayTokenLookup> = [
      { _tag: "Known", token: relayJwt("usr_alice") },
      { _tag: "Unknown" },
      { _tag: "Known", token: relayJwt("usr_bob") },
      { _tag: "Known", token: null },
    ];
    const account = createTrevizeAccount(async () => lookups.shift() ?? { _tag: "Unknown" });
    const authenticatedUserIdAtom = createAuthenticatedUserIdAtom(account);
    const derivedLabelAtom = Atom.make((get) => get(authenticatedUserIdAtom) ?? "signed-out");
    const registry = AtomRegistry.make();
    const observed: Array<string | null> = [];
    const unsubscribe = registry.subscribe(
      authenticatedUserIdAtom,
      (value) => {
        observed.push(value);
      },
      { immediate: true },
    );

    try {
      // Signed out / no account by default (public Code behavior).
      expect(account.getSnapshot().userId).toBeNull();
      expect(registry.get(authenticatedUserIdAtom)).toBeNull();
      expect(registry.get(derivedLabelAtom)).toBe("signed-out");

      // Sign in as usr_alice.
      await account.readRelayToken();
      expect(account.getSnapshot().userId).toBe("usr_alice");
      expect(registry.get(authenticatedUserIdAtom)).toBe("usr_alice");
      expect(registry.get(derivedLabelAtom)).toBe("usr_alice");

      // Transient network error preserves the current signed-in user id.
      await account.readRelayToken();
      expect(registry.get(authenticatedUserIdAtom)).toBe("usr_alice");

      // Account switch to usr_bob.
      await account.readRelayToken();
      expect(account.getSnapshot().userId).toBe("usr_bob");
      expect(registry.get(authenticatedUserIdAtom)).toBe("usr_bob");
      expect(registry.get(derivedLabelAtom)).toBe("usr_bob");

      // Sign out returns to null.
      await account.readRelayToken();
      expect(account.getSnapshot().userId).toBeNull();
      expect(registry.get(authenticatedUserIdAtom)).toBeNull();
      expect(registry.get(derivedLabelAtom)).toBe("signed-out");

      expect(observed).toEqual([null, "usr_alice", "usr_bob", null]);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });
});
