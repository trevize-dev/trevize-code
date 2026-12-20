import type { ComponentPropsWithoutRef, ComponentType, ReactNode } from "react";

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

export interface AppHostToast {
  readonly success: (title: string, description?: string) => void;
  readonly error: (title: string, description?: string) => void;
  readonly info: (title: string, description?: string) => void;
}

export interface AppSettingsBreadcrumbSubItem {
  readonly label: string;
  /** Called when the user clicks the parent page breadcrumb to leave this sub-view. */
  readonly onBack?: () => void;
}

export interface AppHostSettingsPageContainerProps {
  readonly children: ReactNode;
  readonly className?: string;
}

export interface AppHostSettingsSectionProps {
  readonly title: string;
  readonly description?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly variant?: "grouped" | "plain";
  readonly hideTitle?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

export interface AppHostSettingsRowProps {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly control?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
}

export type AppHostButtonVariant =
  | "default"
  | "outline"
  | "ghost"
  | "ghost-muted"
  | "destructive"
  | "destructive-outline"
  | "secondary";

export type AppHostButtonSize = "default" | "sm" | "xs" | "icon" | "icon-sm" | "icon-xs";

export interface AppHostButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "children"> {
  readonly variant?: AppHostButtonVariant;
  readonly size?: AppHostButtonSize;
  readonly children?: ReactNode;
}

export type AppHostBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "success"
  | "warning"
  | "error"
  | "info"
  | "destructive";

export interface AppHostBadgeProps {
  readonly variant?: AppHostBadgeVariant;
  readonly size?: "sm" | "default" | "lg";
  readonly className?: string;
  readonly children: ReactNode;
}

export interface AppHostSwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly size?: "default" | "sm";
}

export interface AppHostSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface AppHostSelectProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly options: ReadonlyArray<AppHostSelectOption>;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export interface AppHostDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
}

export interface AppHostMenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}

export interface AppHostMenuProps {
  readonly ariaLabel: string;
  readonly items: ReadonlyArray<AppHostMenuItem>;
  readonly trigger?: ReactNode;
}

/** Code's native settings layout and UI primitives supplied to extension settings pages. */
export interface AppHostSettingsUI {
  readonly SettingsPageContainer: ComponentType<AppHostSettingsPageContainerProps>;
  readonly SettingsSection: ComponentType<AppHostSettingsSectionProps>;
  readonly SettingsRow: ComponentType<AppHostSettingsRowProps>;
  readonly Button: ComponentType<AppHostButtonProps>;
  readonly Badge: ComponentType<AppHostBadgeProps>;
  readonly Input: ComponentType<ComponentPropsWithoutRef<"input">>;
  readonly Textarea: ComponentType<ComponentPropsWithoutRef<"textarea">>;
  readonly Switch: ComponentType<AppHostSwitchProps>;
  readonly Select: ComponentType<AppHostSelectProps>;
  readonly Dialog: ComponentType<AppHostDialogProps>;
  readonly Menu: ComponentType<AppHostMenuProps>;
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
  readonly toast?: AppHostToast;
  readonly openExternal?: (url: string) => void;
  readonly setBreadcrumbSubTrail?: (items: ReadonlyArray<AppSettingsBreadcrumbSubItem>) => void;
  readonly ui?: AppHostSettingsUI;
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
  readonly logo?: string | null | undefined;
  readonly role?: string | undefined;
  readonly isOwner?: boolean | undefined;
}

export interface AppSettingsPageProps {
  readonly host: AppHostContext;
  readonly workspace: AppSettingsWorkspace;
}

export type AppSettingsPageGroup = "account" | "workspace";

/** A page an extension renders inside Code's settings, at `/settings/workspace/$workspace/$id`. */
export interface AppSettingsPage {
  /** URL segment; letters, digits and dashes. */
  readonly id: string;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly Component: ComponentType<AppSettingsPageProps>;
  /**
   * Menu group under which Code lists this page for a workspace:
   * `"account"` renders first under "Your account"; `"workspace"` (default)
   * renders under the workspace's mark and name.
   */
  readonly group?: AppSettingsPageGroup;
  /** Optional predicate hiding the page (and redirecting direct visits) when the user lacks access. */
  readonly visible?: (workspace: AppSettingsWorkspace) => boolean;
  /** Optional reactive boolean atom rendering an attention indicator next to the nav item. */
  readonly attentionAtom?: (workspace: AppSettingsWorkspace) => Atom.Atom<boolean>;
  /** Additional keywords indexed by Code's settings search. */
  readonly searchTerms?: ReadonlyArray<string>;
}

export type AppInboxItemReason = "review" | "question" | "approval" | "failed" | "mention";

/** An item contributed to the host Inbox by an extension source (reviews, mentions, etc.). */
export interface AppInboxItem {
  readonly id: string;
  /** Identifies this specific need; a newer revision brings a done item back. */
  readonly revision: string;
  readonly reason: AppInboxItemReason;
  readonly title: string;
  readonly projectName?: string | null;
  readonly workspaceId: string | null;
  /** ISO-8601 timestamp when the need started, used for ordering and wait time. */
  readonly occurredAt: string;
  /** Underlying thread reference, when opening this item lands on a Code thread. */
  readonly threadRef?: ScopedThreadRef | null;
  readonly open: (host: AppHostContext) => void | Promise<void>;
  /** Optional source-owned mark-as-done handler; falls back to the host's local done store. */
  readonly markDone?: () => void | Promise<void>;
}

/** Reactive state of an extension's Inbox source. Loading or error never hides other items. */
export type AppInboxSourceSnapshot =
  | { readonly status: "loading"; readonly items?: ReadonlyArray<AppInboxItem> }
  | { readonly status: "ready"; readonly items: ReadonlyArray<AppInboxItem> }
  | { readonly status: "error"; readonly items?: ReadonlyArray<AppInboxItem> };

export interface AppInboxSource {
  readonly itemsAtom: Atom.Atom<AppInboxSourceSnapshot>;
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
  /** Optional platform Inbox source merged with items derived from local and cloud threads. */
  readonly inboxSource?: AppInboxSource;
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
