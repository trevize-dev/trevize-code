import { describe, expect, it, vi } from "@effect/vitest";
import {
  TrevizeCloudSession,
  createTrevizeAccount,
  type TrevizeRelayTokenLookup,
} from "@t3tools/client-runtime/trevize";
import * as Layer from "effect/Layer";
import { Atom, AtomRegistry } from "effect/reactivity";

import * as testAppExtensionModule from "../../test/fixtures/testAppExtension";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  createAppHostServices,
  createAuthenticatedUserIdAtom,
  hostAuthenticatedUserIdAtom,
  resolveAppExtensionModule,
} from "./activeExtension";
import * as defaultExtensionModule from "./defaultExtension";
import type { AppExtension, AppHostServices } from "./types";

describe("resolveAppExtensionModule and AppHostServices", () => {
  it("keeps the public default extension empty and contributing nothing", () => {
    const extension = resolveAppExtensionModule(defaultExtensionModule, createAppHostServices());
    expect(extension).toEqual({});
    expect(extension.WorkspaceRoute).toBeUndefined();
    expect(extension.servicesLayer).toBeUndefined();
  });

  it("supports static appExtension exports and prefers createAppExtension when both exist", () => {
    const host = createAppHostServices();
    const staticExtension: AppExtension = {
      settingsSection: { heading: "Static", pages: [] },
    };
    const factoryExtension: AppExtension = {
      settingsSection: { heading: "Factory", pages: [] },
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

  it("passes the shared connection runtime, atom registry and cloud settings to createAppExtension", () => {
    const host = createAppHostServices();
    expect(host.connectionAtomRuntime).toBe(connectionAtomRuntime);
    expect(host.atomRegistry).toBe(appAtomRegistry);
    expect(host.getCloudConnectionSettings()).toEqual({
      cloudServerUrl: TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
    });
    expect(host.getAuthenticatedUserId()).toBeNull();
    expect(host.authenticatedUserIdAtom).toBe(hostAuthenticatedUserIdAtom);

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

  it("exposes the authenticated user id as null when signed out and reacts to Trevize account changes", async () => {
    const relayJwt = (sub: string) =>
      [
        btoa(JSON.stringify({ alg: "EdDSA" })).replace(/=+$/, ""),
        btoa(JSON.stringify({ sub })).replace(/=+$/, ""),
        "c2lnbmF0dXJl",
      ].join(".");

    const lookups: Array<TrevizeRelayTokenLookup> = [
      // The atom loads the account when first read.
      { _tag: "Known", token: null },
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
      await Promise.resolve();
      await Promise.resolve();
      // Signed out / no account by default (public Code behavior).
      expect(account.getSnapshot()).toEqual({ isLoaded: true, userId: null });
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

  it("loads a signed-in account on first read, without the relay auth shell", async () => {
    const token = [
      btoa(JSON.stringify({ alg: "EdDSA" })).replace(/=+$/, ""),
      btoa(JSON.stringify({ sub: "usr_ada" })).replace(/=+$/, ""),
      "c2lnbmF0dXJl",
    ].join(".");
    let lookupCount = 0;
    const account = createTrevizeAccount(async () => {
      lookupCount += 1;
      return { _tag: "Known", token };
    });
    const authenticatedUserIdAtom = createAuthenticatedUserIdAtom(account);
    const registry = AtomRegistry.make();
    const unsubscribe = registry.subscribe(authenticatedUserIdAtom, () => {}, { immediate: true });

    try {
      expect(registry.get(authenticatedUserIdAtom)).toBeNull();
      await vi.waitFor(() => expect(registry.get(authenticatedUserIdAtom)).toBe("usr_ada"));
      expect(lookupCount).toBe(1);
    } finally {
      unsubscribe();
      registry.dispose();
    }
  });
});
