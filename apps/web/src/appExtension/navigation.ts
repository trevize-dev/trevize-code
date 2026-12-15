import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";

import {
  buildWorkspaceRouteHref,
  normalizeWorkspacePath,
  type ModeLocationMemory,
} from "./modeLocation";
import type { AppHostNavigation, AppSettingsTarget } from "./types";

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
