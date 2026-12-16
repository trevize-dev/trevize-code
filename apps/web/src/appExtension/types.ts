import type { ComponentType, ReactNode } from "react";

import type { ProjectId, ScopedProjectRef, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type * as Layer from "effect/Layer";
import type { Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionAtomRuntime, ConnectionRuntimeServices } from "../connection/runtime";

/** Top-level application presentation modes. */
export type AppMode = "code" | "workspace";

/**
 * Target for a settings destination contributed by an extension.
 * - `workspace`: opens a route inside the reserved `/workspace` subtree (optionally targeting a specific workspace slug).
 * - `code`: opens a Code settings route under `/settings`.
 */
export type AppSettingsTarget =
  | {
      readonly kind: "workspace";
      readonly workspace?: string;
      readonly path: string;
    }
  | { readonly kind: "code"; readonly path: `/settings${string}` };

/**
 * Where Code surfaces an extension-contributed settings destination:
 * - `global` (default): Code's settings sidebar navigation.
 * - `cloud-project`: cloud project settings and menus, bound to that project's owning workspace.
 * - `personal`: account menu and personal settings entry points in both modes.
 */
export type AppSettingsDestinationScope = "global" | "cloud-project" | "personal";

/** Settings link contributed by an extension to Code and extension chrome. */
export interface AppSettingsDestination {
  readonly id: string;
  readonly label: string;
  readonly target: AppSettingsTarget;
  readonly scope?: AppSettingsDestinationScope;
}

/** Owning workspace and project metadata supplied when resolving cloud-project settings links. */
export interface CloudProjectSettingsLinkContext {
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  readonly workspaceName: string;
  readonly projectId: string;
  readonly projectName?: string;
}

/** Mode-switch action contributed by an extension. */
export interface AppModeSwitchAction {
  readonly id: string;
  readonly label: string;
  readonly targetMode: AppMode;
  readonly workspace?: string;
  readonly path?: string;
}

/** Typed resource reference supplied by Code when resolving extension resource actions. */
export type AppResourceRef =
  | {
      readonly kind: "cloud-thread";
      readonly threadRef: ScopedThreadRef;
      readonly projectId: ProjectId;
      readonly title?: string;
      readonly workspace: CloudProjectWorkspaceOwner | null;
    }
  | {
      readonly kind: "local-thread";
      readonly threadRef: ScopedThreadRef;
      readonly projectId: ProjectId;
      readonly title?: string;
    }
  | {
      readonly kind: "cloud-project";
      readonly projectRef: ScopedProjectRef;
      readonly projectName?: string;
      readonly workspace: CloudProjectWorkspaceOwner;
    };

/** Surfaces in Code where an extension resource action can appear. */
export type AppResourceActionPlacement = "menu" | "header";

/** Declarative navigation/continuation target executed by the host for a resource action. */
export type AppResourceActionTarget =
  | {
      readonly kind: "workspace";
      readonly workspace?: string;
      readonly path?: string;
    }
  | {
      readonly kind: "cloud-continuation";
      readonly threadRef: ScopedThreadRef;
    };

/** Explicit cross-mode action contributed by an extension for a Code thread or project. */
export interface AppResourceAction {
  readonly id: string;
  readonly label: string;
  readonly target: AppResourceActionTarget;
  /** Where Code surfaces this action. Defaults to `["menu", "header"]` for threads and `["menu"]` for projects. */
  readonly placement?: ReadonlyArray<AppResourceActionPlacement>;
}

/** Pure resolver returning extension actions for a given Code thread or project resource. */
export type AppResourceActionsResolver = (
  resource: AppResourceRef,
) => ReadonlyArray<AppResourceAction>;

/**
 * Host-provided typed navigation API.
 * Preserves the shared runtime and environment connections while remembering each mode's last location.
 */
export interface AppHostNavigation {
  readonly switchMode: (
    mode: AppMode,
    options?: {
      readonly workspace?: string;
      readonly path?: string;
      readonly replace?: boolean;
    },
  ) => Promise<void>;
  readonly openWorkspace: (
    workspace: string,
    options?: { readonly path?: string; readonly replace?: boolean },
  ) => Promise<void>;
  readonly openThread: (
    ref: ScopedThreadRef,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
  readonly openProject: (
    ref: ScopedProjectRef,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
  readonly openSettings: (
    target: AppSettingsTarget,
    options?: { readonly replace?: boolean },
  ) => Promise<void>;
  /** Opens the host's cloud-continuation dialog for a local thread (never silently transfers). */
  readonly openCloudContinuation: (ref: ScopedThreadRef) => void;
}

/** Read-only owning workspace metadata for a Trevize Cloud project. */
export interface CloudProjectWorkspaceOwner {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

/** Read-only snapshot of Trevize Cloud connection settings provided by the host. */
export interface AppHostCloudConnectionSettings {
  /** Effective Trevize Cloud server URL (stored setting falling back to build default), or `null` when unconfigured. */
  readonly cloudServerUrl: string | null;
}

/**
 * Read-only lookup from a Trevize Cloud project (`ProjectId`) to its owning workspace.
 * Backed by the host's live cloud project workspace state.
 */
export interface CloudProjectWorkspaceLookup {
  /** Reactive read-only map of cloud project id to owning workspace metadata. */
  readonly atom: Atom.Atom<ReadonlyMap<ProjectId, CloudProjectWorkspaceOwner>>;
  /** Synchronously reads the current owning workspace for a cloud project, or `null` if unknown. */
  readonly get: (projectId: ProjectId) => CloudProjectWorkspaceOwner | null;
}

/** Read-only summary of a Trevize Cloud thread from the host's T3 environment subscriptions. */
export interface AppHostThreadSummary {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly status: string;
  readonly projectId: ProjectId;
  readonly projectName: string | null;
  readonly branch: string | null;
  readonly updatedAt: string;
}

/**
 * Read-only reactive lookup over the host runtime's existing T3 environment subscriptions
 * for the Trevize Cloud environment (no new transport).
 */
export interface CloudThreadSubscriptionLookup {
  /** Reactive read-only summary for a single cloud thread by runtime thread id, or `null` if not loaded. */
  readonly threadAtom: (threadId: ThreadId) => Atom.Atom<AppHostThreadSummary | null>;
  /** Reactive read-only list of all currently loaded Trevize Cloud threads. */
  readonly listAtom: Atom.Atom<ReadonlyArray<AppHostThreadSummary>>;
}

/**
 * Host-owned runtime services supplied to an extension factory (`createAppExtension`).
 * Lets extensions share the host's Effect atom runtime, atom registry, Trevize Cloud
 * connection settings, authenticated user identity, cloud project workspace lookup,
 * and existing cloud thread subscriptions without importing web app internals.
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
  /** Read-only lookup from a Trevize Cloud project to its owning workspace. */
  readonly cloudProjectWorkspaces: CloudProjectWorkspaceLookup;
  /** Read-only lookup over existing host T3 environment subscriptions for Trevize Cloud threads. */
  readonly cloudThreads: CloudThreadSubscriptionLookup;
}

/** Read-only host context supplied to the extension shell and workspace route subtree. */
export interface AppHostContext {
  readonly mode: AppMode;
  readonly pathname: string;
  /** Active workspace slug from `/workspace/$workspace/$`, or `null` when outside a workspace slug route. */
  readonly workspace: string | null;
  readonly isElectron: boolean;
  readonly isHostedStatic: boolean;
  readonly primaryEnvironmentAuthenticated: boolean;
  readonly navigation: AppHostNavigation;
  /** Read-only lookup from a Trevize Cloud project to its owning workspace (`id`, `slug`, `name`). */
  readonly getCloudProjectWorkspace: (projectId: ProjectId) => CloudProjectWorkspaceOwner | null;
}

export interface AppExtensionShellProps {
  readonly host: AppHostContext;
  readonly children: ReactNode;
}

export interface AppExtensionWorkspaceRouteProps {
  readonly host: AppHostContext;
  /** Active workspace slug from `/workspace/$workspace/$`, or `null` on bare `/workspace`. */
  readonly workspace: string | null;
  /** Subpath beneath `/workspace/$workspace/` (empty string for `/workspace` or `/workspace/$workspace`). */
  readonly splat: string;
}

export interface AppSettingsPageProps {
  readonly host: AppHostContext;
}

/** A page an extension renders inside Code's settings, at `/settings/extension/$id`. */
export interface AppSettingsPage {
  /** URL segment; letters, digits and dashes. */
  readonly id: string;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly Component: ComponentType<AppSettingsPageProps>;
}

/** A titled group of extension pages, listed after Code's own groups in the settings sidebar. */
export interface AppSettingsSection {
  readonly heading: string;
  readonly pages: ReadonlyArray<AppSettingsPage>;
}

/**
 * Narrow build-time application extension interface resolved from `#app-extension`.
 * The public build binds an empty object `{}` that contributes no UI or services.
 */
export interface AppExtension {
  /** Optional shell mounted instead of Code's sidebar and command palette for `/workspace` routes. */
  readonly Shell?: ComponentType<AppExtensionShellProps>;
  /** Optional route subtree rendered under `/workspace` and `/workspace/$workspace/$`. */
  readonly WorkspaceRoute?: ComponentType<AppExtensionWorkspaceRouteProps>;
  /** Optional mode-switch actions surfaced by Code chrome. */
  readonly modeSwitchActions?: ReadonlyArray<AppModeSwitchAction>;
  /** Optional resource-specific actions surfaced in Code's thread/project menus and thread header. */
  readonly resourceActions?: AppResourceActionsResolver;
  /** Optional settings destinations surfaced in settings navigation. */
  readonly settingsDestinations?: ReadonlyArray<AppSettingsDestination>;
  /** Optional section of pages rendered inside Code's settings. */
  readonly settingsSection?: AppSettingsSection;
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
