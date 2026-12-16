import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { ProjectId, ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { ExternalLinkIcon, LayoutGridIcon, SlidersHorizontalIcon } from "lucide-react";
import { createContext, Suspense, useContext, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { getClientSettings } from "../hooks/useSettings";
import { cn } from "../lib/utils";
import { readProject } from "../state/entities";
import { openThreadHandoffDialog } from "../state/threadHandoff";
import { isTrevizeCloudEnvironment, useCloudProjectWorkspaces } from "../trevize/cloudEnvironment";
import { getActiveAppExtension, toCloudProjectWorkspaceOwner } from "./activeExtension";
import {
  classifyAppMode,
  hostModeLocationMemory,
  isWorkspacePathname,
  parseWorkspaceRouteLocation,
  type ModeLocationMemory,
} from "./modeLocation";
import {
  createAppHostNavigation,
  executeResourceAction,
  extensionSettingsPagePath,
  resolveCloudProjectSettingsDestinations,
  resolvePersonalSettingsDestinations,
  resolveResourceActions,
} from "./navigation";
import type {
  AppExtension,
  AppHostContext,
  AppResourceRef,
  CloudProjectSettingsLinkContext,
  CloudProjectWorkspaceOwner,
} from "./types";

const AppHostReactContext = createContext<AppHostContext | null>(null);

function resolveHostProjectKey(ref: ScopedProjectRef): string {
  const project = readProject(ref);
  if (!project) {
    return scopedProjectKey(ref);
  }
  return (
    deriveLogicalProjectKeyFromSettings(
      project,
      selectProjectGroupingSettings(getClientSettings()),
    ) ?? scopedProjectKey(ref)
  );
}

function openCloudContinuationDialog(ref: ScopedThreadRef) {
  openThreadHandoffDialog(ref, { preferCloud: true });
}

export function useOptionalAppHost(): AppHostContext | null {
  return useContext(AppHostReactContext);
}

export function useAppHost(): AppHostContext {
  const host = useContext(AppHostReactContext);
  if (host === null) {
    throw new Error("useAppHost must be called inside AppHostProvider.");
  }
  return host;
}

export function AppHostProvider({
  pathname,
  isHostedStatic,
  primaryEnvironmentAuthenticated,
  memory = hostModeLocationMemory,
  resolveProjectKey = resolveHostProjectKey,
  openCloudContinuation = openCloudContinuationDialog,
  cloudProjectWorkspaces,
  children,
}: {
  readonly pathname: string;
  readonly isHostedStatic: boolean;
  readonly primaryEnvironmentAuthenticated: boolean;
  readonly memory?: ModeLocationMemory;
  readonly resolveProjectKey?: (ref: ScopedProjectRef) => string;
  readonly openCloudContinuation?: (ref: ScopedThreadRef) => void;
  readonly cloudProjectWorkspaces?: ReadonlyMap<ProjectId, CloudProjectWorkspaceOwner>;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const liveCloudProjectWorkspaces = useCloudProjectWorkspaces();
  const navigation = createAppHostNavigation({
    navigate: async ({ href, replace }) => {
      await navigate({ href, ...(replace ? { replace: true } : {}) });
    },
    memory,
    resolveProjectKey,
    openCloudContinuation,
  });

  const getCloudProjectWorkspace = (projectId: ProjectId): CloudProjectWorkspaceOwner | null => {
    if (cloudProjectWorkspaces !== undefined) {
      return cloudProjectWorkspaces.get(projectId) ?? null;
    }
    const info = liveCloudProjectWorkspaces.get(projectId);
    return info ? toCloudProjectWorkspaceOwner(info) : null;
  };

  const value: AppHostContext = {
    mode: classifyAppMode(pathname),
    pathname,
    workspace: parseWorkspaceRouteLocation(pathname).workspace,
    isElectron,
    isHostedStatic,
    primaryEnvironmentAuthenticated,
    navigation,
    getCloudProjectWorkspace,
  };

  return <AppHostReactContext.Provider value={value}>{children}</AppHostReactContext.Provider>;
}

/**
 * Selects between the extension's independent shell (for `/workspace` routes when provided)
 * and Code's layout, after shared auth bootstrap has completed.
 */
export function AppExtensionShellSwitch({
  extension = getActiveAppExtension(),
  pathname,
  workspaceOutlet,
  renderCodeShell,
}: {
  readonly extension?: AppExtension;
  readonly pathname: string;
  readonly workspaceOutlet: ReactNode;
  readonly renderCodeShell: () => ReactNode;
}) {
  const host = useAppHost();
  const ExtensionShell = extension.Shell;

  if (isWorkspacePathname(pathname) && ExtensionShell !== undefined) {
    return (
      <Suspense fallback={null}>
        <ExtensionShell host={host}>{workspaceOutlet}</ExtensionShell>
      </Suspense>
    );
  }

  return renderCodeShell();
}

/**
 * Renders the extension's `/workspace` and `/workspace/$workspace/$` route subtree when present,
 * or a lightweight public fallback.
 */
export function AppExtensionWorkspaceRouteView({
  extension = getActiveAppExtension(),
  workspace,
  splat,
}: {
  readonly extension?: AppExtension;
  readonly workspace: string | null;
  readonly splat: string;
}) {
  const host = useOptionalAppHost();
  const WorkspaceRoute = extension.WorkspaceRoute;

  if (WorkspaceRoute !== undefined && host !== null) {
    return (
      <Suspense fallback={null}>
        <WorkspaceRoute host={host} workspace={workspace} splat={splat} />
      </Suspense>
    );
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Not available in this build</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>Workspace mode is not included in this build. Return to Code to continue working.</T>
        </p>
        {host !== null ? (
          <Button onClick={() => void host.navigation.switchMode("code", { replace: true })}>
            <T>Back to Code</T>
          </Button>
        ) : (
          <Button render={<Link to="/" replace />}>
            <T>Back to Code</T>
          </Button>
        )}
      </div>
    </main>
  );
}

/**
 * Renders extension-contributed mode-switch actions inside Code's sidebar footer.
 * Returns null in the public build when no actions are contributed.
 */
export function ExtensionModeSwitchItems({
  extension = getActiveAppExtension(),
  onSelect,
}: {
  readonly extension?: AppExtension;
  readonly onSelect?: () => void;
}) {
  const host = useOptionalAppHost();
  const actions = extension.modeSwitchActions;
  if (!host || !actions || actions.length === 0) {
    return null;
  }

  const visibleActions = actions.filter((action) => action.targetMode !== host.mode);
  if (visibleActions.length === 0) {
    return null;
  }

  return (
    <>
      {visibleActions.map((action) => (
        <SidebarMenuItem key={action.id} className="shrink-0">
          <SharedTooltipTrigger
            render={
              <SidebarMenuButton
                aria-label={action.label}
                onClick={() => {
                  onSelect?.();
                  void host.navigation.switchMode(action.targetMode, {
                    ...(action.workspace !== undefined ? { workspace: action.workspace } : {}),
                    ...(action.path !== undefined ? { path: action.path } : {}),
                  });
                }}
                size="icon"
              >
                <LayoutGridIcon />
              </SidebarMenuButton>
            }
            label={action.label}
          />
        </SidebarMenuItem>
      ))}
    </>
  );
}

/**
 * Renders the extension's settings section and settings destinations in Code's settings sidebar.
 * Returns null in the public build, which contributes neither.
 */
export function ExtensionSettingsLinks({
  extension = getActiveAppExtension(),
  activePath,
  compactSearchOpen,
}: {
  readonly extension?: AppExtension;
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  return (
    <>
      <ExtensionSettingsSectionLinks
        extension={extension}
        activePath={activePath}
        compactSearchOpen={compactSearchOpen}
      />
      <ExtensionSettingsDestinationLinks
        extension={extension}
        compactSearchOpen={compactSearchOpen}
      />
    </>
  );
}

function ExtensionSettingsSectionLinks({
  extension,
  activePath,
  compactSearchOpen,
}: {
  readonly extension: AppExtension;
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const navigate = useNavigate();
  const section = extension.settingsSection;
  if (!section || section.pages.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4">
      <h3
        id="settings-nav-group-extension-section"
        className={cn(
          "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
          !compactSearchOpen && "max-md:sr-only",
        )}
      >
        {section.heading}
      </h3>
      <div role="group" aria-labelledby="settings-nav-group-extension-section">
        <SidebarMenu>
          {section.pages.map((page) => {
            const path = extensionSettingsPagePath(page.id);
            const isActive = activePath === path;
            const Icon = page.icon;
            return (
              <SidebarMenuItem key={page.id}>
                <SidebarMenuButton
                  data-settings-section={path}
                  aria-current={isActive ? "page" : undefined}
                  isActive={isActive}
                  onClick={() =>
                    void navigate({
                      to: "/settings/extension/$pageId",
                      params: { pageId: page.id },
                      hash: "",
                      replace: true,
                      hashScrollIntoView: false,
                    })
                  }
                >
                  <Icon />
                  <span className={cn("truncate", !compactSearchOpen && "max-md:sr-only")}>
                    {page.label}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </div>
    </div>
  );
}

function ExtensionSettingsDestinationLinks({
  extension,
  compactSearchOpen,
}: {
  readonly extension: AppExtension;
  readonly compactSearchOpen: boolean;
}) {
  const host = useOptionalAppHost();
  const destinations = extension.settingsDestinations?.filter(
    (destination) => destination.scope !== "cloud-project" && destination.scope !== "personal",
  );
  if (!host || !destinations || destinations.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4">
      <h3
        id="settings-nav-group-extension"
        className={cn(
          "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
          !compactSearchOpen && "max-md:sr-only",
        )}
      >
        <T>Workspace</T>
      </h3>
      <div role="group" aria-labelledby="settings-nav-group-extension">
        <SidebarMenu>
          {destinations.map((destination) => (
            <SidebarMenuItem key={destination.id}>
              <SidebarMenuButton
                data-extension-settings-destination={destination.id}
                onClick={() => void host.navigation.openSettings(destination.target)}
              >
                <SlidersHorizontalIcon />
                <span className={cn("truncate", !compactSearchOpen && "max-md:sr-only")}>
                  {destination.label}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </div>
    </div>
  );
}

/** Builds a typed thread `AppResourceRef` distinguishing Trevize Cloud threads from local threads. */
export function buildThreadResourceRef(input: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly title?: string;
  readonly getCloudProjectWorkspace: (projectId: ProjectId) => CloudProjectWorkspaceOwner | null;
}): AppResourceRef {
  if (isTrevizeCloudEnvironment(input.threadRef.environmentId)) {
    return {
      kind: "cloud-thread",
      threadRef: input.threadRef,
      projectId: input.projectId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      workspace: input.getCloudProjectWorkspace(input.projectId),
    };
  }
  return {
    kind: "local-thread",
    threadRef: input.threadRef,
    projectId: input.projectId,
    ...(input.title !== undefined ? { title: input.title } : {}),
  };
}

/**
 * Renders extension-contributed header actions (such as "Open in Trevize") for the active thread.
 * Returns null in the public build or when no header-placed actions apply.
 */
export function ExtensionThreadHeaderActions({
  extension = getActiveAppExtension(),
  threadRef,
  projectId,
  title,
}: {
  readonly extension?: AppExtension;
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly title?: string;
}) {
  const host = useOptionalAppHost();
  if (!host) {
    return null;
  }
  const resource = buildThreadResourceRef({
    threadRef,
    projectId,
    ...(title !== undefined ? { title } : {}),
    getCloudProjectWorkspace: host.getCloudProjectWorkspace,
  });
  const actions = resolveResourceActions(extension, resource, "header");
  if (actions.length === 0) {
    return null;
  }

  return (
    <div
      className="flex shrink-0 items-center gap-1"
      data-extension-thread-header-actions={resource.kind}
    >
      {actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          size="xs"
          variant="outline"
          data-extension-resource-action={action.id}
          onClick={() => void executeResourceAction(host.navigation, action)}
        >
          <ExternalLinkIcon className="size-3.5" />
          <span>{action.label}</span>
        </Button>
      ))}
    </div>
  );
}

/**
 * Renders extension-contributed personal settings destinations in Code's account menu.
 * Returns null in the public build or when no personal settings destinations are contributed.
 */
export function ExtensionPersonalSettingsLinks({
  extension = getActiveAppExtension(),
  onSelect,
}: {
  readonly extension?: AppExtension;
  readonly onSelect?: () => void;
}) {
  const host = useOptionalAppHost();
  const destinations = resolvePersonalSettingsDestinations(extension);
  if (!host || destinations.length === 0) {
    return null;
  }

  return (
    <SidebarMenu>
      {destinations.map((destination) => (
        <SidebarMenuItem key={destination.id}>
          <SidebarMenuButton
            data-extension-personal-settings-destination={destination.id}
            onClick={() => {
              onSelect?.();
              void host.navigation.openSettings(destination.target);
            }}
          >
            <SlidersHorizontalIcon />
            <span className="truncate">{destination.label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

/**
 * Renders extension-contributed workspace/project settings links for a specific
 * Trevize Cloud project. Returns null in the public build or when no links apply.
 */
export function CloudProjectExtensionSettingsLinks({
  extension = getActiveAppExtension(),
  project,
}: {
  readonly extension?: AppExtension;
  readonly project: CloudProjectSettingsLinkContext;
}) {
  const host = useOptionalAppHost();
  const destinations = resolveCloudProjectSettingsDestinations(extension, project);
  if (!host || destinations.length === 0) {
    return null;
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2.5 sm:px-4"
      data-cloud-project-extension-links={project.workspaceSlug}
    >
      {destinations.map((destination) => (
        <Button
          key={destination.id}
          size="xs"
          variant="outline"
          data-cloud-project-settings-destination={destination.id}
          onClick={() => void host.navigation.openSettings(destination.target)}
        >
          <SlidersHorizontalIcon className="size-3.5" />
          <span>{destination.label}</span>
        </Button>
      ))}
    </div>
  );
}
