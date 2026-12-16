import type { AppExtension, AppSettingsPage } from "./types";

const WORKSPACE_SETTINGS_PATH = /^\/settings\/workspace\/([^/]+)\/([^/]+)\/*$/;

export function workspaceSettingsPath(
  workspaceSlug: string,
  pageId: string,
): `/settings/workspace/${string}` {
  return `/settings/workspace/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(pageId)}`;
}

/** The workspace and page a settings path names, or null for Code's own pages. */
export function parseWorkspaceSettingsPath(
  pathname: string,
): { readonly workspaceSlug: string; readonly pageId: string } | null {
  const [, workspaceSlug, pageId] = WORKSPACE_SETTINGS_PATH.exec(pathname) ?? [];
  if (workspaceSlug === undefined || pageId === undefined) return null;
  try {
    return {
      workspaceSlug: decodeURIComponent(workspaceSlug),
      pageId: decodeURIComponent(pageId),
    };
  } catch {
    return null;
  }
}

/** The extension page with this id, or null (always in the public build). */
export function findWorkspaceSettingsPage(
  extension: Pick<AppExtension, "workspaceSettings">,
  pageId: string,
): AppSettingsPage | null {
  return extension.workspaceSettings?.find((page) => page.id === pageId) ?? null;
}
