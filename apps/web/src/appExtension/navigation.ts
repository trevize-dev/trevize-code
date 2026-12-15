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
  AppSettingsDestination,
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

export function createAppHostNavigation(deps: {
  readonly navigate: NavigateHref;
  readonly memory: ModeLocationMemory;
  readonly resolveProjectKey?: (ref: ScopedProjectRef) => string;
}): AppHostNavigation {
  const resolveProjectKey = deps.resolveProjectKey ?? scopedProjectKey;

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
  };
}
