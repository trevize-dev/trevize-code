import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type * as Layer from "effect/Layer";
import type { ComponentType, ReactNode } from "react";

import type { ConnectionRuntimeServices } from "../connection/runtime";

/** Top-level application presentation modes. */
export type AppMode = "code" | "workspace";

/**
 * Target for a settings destination contributed by an extension.
 * - `workspace`: opens a route inside the reserved `/workspace` subtree (optionally targeting a specific workspace slug).
 * - `code`: opens a Code settings route under `/settings`.
 */
export type AppSettingsTarget =
  | { readonly kind: "workspace"; readonly workspace?: string; readonly path: string }
  | { readonly kind: "code"; readonly path: `/settings${string}` };

/**
 * Where Code surfaces an extension-contributed settings destination:
 * - `global` (default): Code's settings sidebar navigation.
 * - `cloud-project`: cloud project settings and menus, bound to that project's owning workspace.
 */
export type AppSettingsDestinationScope = "global" | "cloud-project";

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
  /** Optional settings destinations surfaced in settings navigation. */
  readonly settingsDestinations?: ReadonlyArray<AppSettingsDestination>;
  /** Optional Effect service layer merged into the host connection runtime. */
  readonly servicesLayer?: Layer.Layer<never, never, ConnectionRuntimeServices>;
}
