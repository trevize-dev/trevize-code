import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";

import {
  buildWorkspaceRouteHref,
  normalizeWorkspacePath,
  type ModeLocationMemory,
} from "./modeLocation";
import type {
  AppExtension,
  AppHostNavigation,
  AppResourceAction,
  AppResourceActionPlacement,
  AppResourceRef,
  AppSettingsDestination,
  AppSettingsPage,
  AppSettingsTarget,
  CloudProjectSettingsLinkContext,
} from "./types";

export type NavigateHref = (options: {
  readonly href: string;
  readonly replace?: boolean;
}) => Promise<void>;

export function buildThreadRouteHref(ref: ScopedThreadRef): string {
  return `/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export function buildProjectRouteHref(
  ref: ScopedProjectRef,
  resolveProjectKey: (ref: ScopedProjectRef) => string = scopedProjectKey,
): string {
  return `/projects/${encodeURIComponent(resolveProjectKey(ref))}`;
}

const EXTENSION_SETTINGS_PATH_PREFIX = "/settings/extension/";

export function extensionSettingsPagePath(pageId: string): string {
  return `${EXTENSION_SETTINGS_PATH_PREFIX}${encodeURIComponent(pageId)}`;
}

export function isExtensionSettingsPath(pathname: string): boolean {
  return pathname.startsWith(EXTENSION_SETTINGS_PATH_PREFIX);
}

/** The extension page a `/settings/extension/$pageId` path shows, or `null` (always in the public build). */
export function resolveExtensionSettingsPage(
  extension: Pick<AppExtension, "settingsSection">,
  pathname: string,
): AppSettingsPage | null {
  if (!isExtensionSettingsPath(pathname)) return null;
  const segment = pathname.slice(EXTENSION_SETTINGS_PATH_PREFIX.length).replace(/\/+$/, "");
  let pageId: string;
  try {
    pageId = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return extension.settingsSection?.pages.find((page) => page.id === pageId) ?? null;
}

export function resolveSettingsTargetHref(target: AppSettingsTarget): string {
  if (target.kind === "workspace") {
    return normalizeWorkspacePath(target.path, target.workspace);
  }
  return target.path;
}

function interpolateCloudProjectTemplate(
  template: string,
  context: CloudProjectSettingsLinkContext,
  encodeSegment: boolean,
): string {
  const value = (raw: string) => (encodeSegment ? encodeURIComponent(raw) : raw);
  return template
    .replaceAll("{workspace}", value(context.workspaceSlug))
    .replaceAll("{workspaceSlug}", value(context.workspaceSlug))
    .replaceAll("{workspaceId}", value(context.workspaceId))
    .replaceAll("{workspaceName}", value(context.workspaceName))
    .replaceAll("{projectId}", value(context.projectId))
    .replaceAll("{projectName}", value(context.projectName ?? context.projectId));
}

/**
 * Resolves workspace/project settings destinations for a specific Trevize Cloud
 * project. Always binds the target workspace from `context.workspaceSlug`
 * (never from "last visited" UI state). Returns `[]` in the public build.
 */
export function resolveCloudProjectSettingsDestinations(
  extension: Pick<AppExtension, "settingsDestinations">,
  context: CloudProjectSettingsLinkContext,
): ReadonlyArray<AppSettingsDestination> {
  const destinations = extension.settingsDestinations;
  if (!destinations || destinations.length === 0) {
    return [];
  }
  const resolved: Array<AppSettingsDestination> = [];
  for (const destination of destinations) {
    if (destination.target.kind !== "workspace") continue;
    if (destination.scope === "personal") continue;
    if (destination.scope !== "cloud-project" && destination.target.workspace !== undefined) {
      continue;
    }
    const label = interpolateCloudProjectTemplate(destination.label, context, false);
    const path = interpolateCloudProjectTemplate(destination.target.path, context, true);
    resolved.push({
      ...destination,
      label,
      target: {
        kind: "workspace",
        workspace: context.workspaceSlug,
        path,
      },
    });
  }
  return resolved;
}

/**
 * Resolves personal settings destinations contributed by an extension for account menus.
 * Returns `[]` in the public build.
 */
export function resolvePersonalSettingsDestinations(
  extension: Pick<AppExtension, "settingsDestinations">,
): ReadonlyArray<AppSettingsDestination> {
  const destinations = extension.settingsDestinations;
  if (!destinations || destinations.length === 0) {
    return [];
  }
  return destinations.filter((destination) => destination.scope === "personal");
}

function defaultPlacementsForResource(
  resource: AppResourceRef,
): ReadonlyArray<AppResourceActionPlacement> {
  return resource.kind === "cloud-project" ? ["menu"] : ["menu", "header"];
}

/**
 * Resolves extension-contributed actions for a Code thread or project resource, optionally
 * filtered to a specific surface (`"menu"` or `"header"`). Returns `[]` in the public build.
 */
export function resolveResourceActions(
  extension: Pick<AppExtension, "resourceActions">,
  resource: AppResourceRef,
  placement?: AppResourceActionPlacement,
): ReadonlyArray<AppResourceAction> {
  const resolver = extension.resourceActions;
  if (!resolver) {
    return [];
  }
  const actions = resolver(resource);
  if (actions.length === 0) {
    return [];
  }
  if (placement === undefined) {
    return actions;
  }
  const defaults = defaultPlacementsForResource(resource);
  return actions.filter((action) => (action.placement ?? defaults).includes(placement));
}

/** Executes a resolved extension resource action through the host navigation API. */
export async function executeResourceAction(
  navigation: AppHostNavigation,
  action: AppResourceAction,
): Promise<void> {
  if (action.target.kind === "cloud-continuation") {
    navigation.openCloudContinuation(action.target.threadRef);
    return;
  }
  if (action.target.workspace !== undefined) {
    await navigation.openWorkspace(
      action.target.workspace,
      action.target.path !== undefined ? { path: action.target.path } : undefined,
    );
    return;
  }
  await navigation.switchMode(
    "workspace",
    action.target.path !== undefined ? { path: action.target.path } : undefined,
  );
}

export function createAppHostNavigation(deps: {
  readonly navigate: NavigateHref;
  readonly memory: ModeLocationMemory;
  readonly resolveProjectKey?: (ref: ScopedProjectRef) => string;
  readonly openCloudContinuation?: (ref: ScopedThreadRef) => void;
}): AppHostNavigation {
  const resolveProjectKey = deps.resolveProjectKey ?? scopedProjectKey;
  const openCloudContinuation = deps.openCloudContinuation ?? (() => {});

  return {
    switchMode: async (mode, options) => {
      const href = deps.memory.resolveModeTarget(mode, options);
      await deps.navigate({
        href,
        ...(options?.replace ? { replace: true } : {}),
      });
    },
    openWorkspace: async (workspace, options) => {
      await deps.navigate({
        href: buildWorkspaceRouteHref(workspace, options?.path),
        ...(options?.replace ? { replace: true } : {}),
      });
    },
    openThread: async (ref, options) => {
      await deps.navigate({
        href: buildThreadRouteHref(ref),
        ...(options?.replace ? { replace: true } : {}),
      });
    },
    openProject: async (ref, options) => {
      await deps.navigate({
        href: buildProjectRouteHref(ref, resolveProjectKey),
        ...(options?.replace ? { replace: true } : {}),
      });
    },
    openSettings: async (target, options) => {
      await deps.navigate({
        href: resolveSettingsTargetHref(target),
        ...(options?.replace ? { replace: true } : {}),
      });
    },
    openCloudContinuation,
  };
}
