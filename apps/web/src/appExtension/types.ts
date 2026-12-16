import type { ComponentType } from "react";

import type { ScopedThreadRef } from "@t3tools/contracts";
import type * as Layer from "effect/Layer";
import type { Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionAtomRuntime, ConnectionRuntimeServices } from "../connection/runtime";

/** Typed navigation an extension uses to move around Code. */
export interface AppHostNavigation {
  /** Opens Code's start page. */
  readonly openHome: (options?: { readonly replace?: boolean }) => Promise<void>;
  /** Opens the start page with the sidebar on this workspace's view. */
  readonly openWorkspace: (
    workspaceId: string,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
  readonly openThread: (
    ref: ScopedThreadRef,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
  readonly openSettings: (
    path: `/settings${string}`,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
}

/** Read-only snapshot of Trevize Cloud connection settings provided by the host. */
export interface AppHostCloudConnectionSettings {
  /** Effective Trevize Cloud server URL (stored setting falling back to build default), or `null` when unconfigured. */
  readonly cloudServerUrl: string | null;
}

/**
 * Host-owned runtime services supplied to an extension factory (`createAppExtension`).
 * Lets extensions share the host's Effect atom runtime, atom registry, Trevize Cloud
 * connection settings and signed-in user without importing web app internals.
 */
export interface AppHostServices {
  /** Shared Effect atom runtime backed by the host connection layer. */
  readonly connectionAtomRuntime: ConnectionAtomRuntime;
  /** Shared Effect atom registry mounted at the app root. */
  readonly atomRegistry: AtomRegistry.AtomRegistry;
  /** Read-only accessor for the current Trevize Cloud connection settings. */
  readonly getCloudConnectionSettings: () => AppHostCloudConnectionSettings;
  /** Read-only accessor for the signed-in Trevize Cloud user's stable id, or `null` when signed out. */
  readonly getAuthenticatedUserId: () => string | null;
  /** Reactive read-only atom of the signed-in Trevize Cloud user's stable id, or `null` when signed out. */
  readonly authenticatedUserIdAtom: Atom.Atom<string | null>;
}

/** Host context passed to every component an extension contributes. */
export interface AppHostContext {
  readonly navigation: AppHostNavigation;
}

export interface AppExtensionWorkspaceRouteProps {
  readonly host: AppHostContext;
  /** Workspace slug from `/workspace/$workspace/$`, or `null` on bare `/workspace`. */
  readonly workspace: string | null;
  /** Subpath beneath `/workspace/$workspace/` (empty string for `/workspace` or `/workspace/$workspace`). */
  readonly splat: string;
}

/** The workspace a settings page belongs to. Every write from that page goes to this one. */
export interface AppSettingsWorkspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface AppSettingsPageProps {
  readonly host: AppHostContext;
  readonly workspace: AppSettingsWorkspace;
}

/** A page an extension renders inside Code's settings, at `/settings/workspace/$workspace/$id`. */
export interface AppSettingsPage {
  /** URL segment; letters, digits and dashes. */
  readonly id: string;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly Component: ComponentType<AppSettingsPageProps>;
}

/**
 * Narrow build-time application extension interface resolved from `#app-extension`.
 * The public build binds an empty object `{}` that contributes no UI or services.
 */
export interface AppExtension {
  /** Optional handler for `/workspace` links, rendered inside Code's layout. */
  readonly WorkspaceRoute?: ComponentType<AppExtensionWorkspaceRouteProps>;
  /** Optional settings pages every workspace has, rendered inside Code's settings. */
  readonly workspaceSettings?: ReadonlyArray<AppSettingsPage>;
  /** Optional Effect service layer merged into the host connection runtime. */
  readonly servicesLayer?: Layer.Layer<never, never, ConnectionRuntimeServices>;
}

/** Optional factory export for `#app-extension` modules that need host services. */
export type AppExtensionFactory = (host: AppHostServices) => AppExtension;

/**
 * Module contract exported by `#app-extension`.
 * Extensions may export `createAppExtension(host)` to receive host services, or a static
 * `appExtension` object when no host services are needed. When both are exported,
 * `createAppExtension` takes precedence.
 */
export interface AppExtensionModule {
  readonly createAppExtension?: AppExtensionFactory | undefined;
  readonly appExtension?: AppExtension | undefined;
}
