import type { AnyRouter } from "@tanstack/react-router";

import { GUEST_PAGE_PATH } from "../guestPage";
import type { AppMode } from "./types";

/** Single source of truth for the reserved extension route prefix. */
export const WORKSPACE_ROUTE_PREFIX = "/workspace";
export const WORKSPACE_ROUTE_SEGMENT = WORKSPACE_ROUTE_PREFIX.slice(1);

const DEFAULT_CODE_HREF = "/";

const NON_REMEMBERED_CODE_PATHS = new Set([
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
  "/welcome",
  GUEST_PAGE_PATH,
]);

function splitHref(href: string): { readonly pathname: string; readonly suffix: string } {
  const queryIndex = href.indexOf("?");
  const hashIndex = href.indexOf("#");
  const splitIndex =
    queryIndex === -1 ? hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
  const rawPathname = splitIndex === -1 ? href : href.slice(0, splitIndex);
  const suffix = splitIndex === -1 ? "" : href.slice(splitIndex);
  const withLeadingSlash = rawPathname.startsWith("/") ? rawPathname : `/${rawPathname}`;
  const pathname =
    withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")
      ? withLeadingSlash.slice(0, -1)
      : withLeadingSlash;
  return { pathname, suffix };
}

function decodeRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function isWorkspacePathname(pathname: string): boolean {
  const normalized = splitHref(pathname).pathname;
  return (
    normalized === WORKSPACE_ROUTE_PREFIX || normalized.startsWith(`${WORKSPACE_ROUTE_PREFIX}/`)
  );
}

export function classifyAppMode(pathname: string): AppMode {
  return isWorkspacePathname(pathname) ? "workspace" : "code";
}

export function parseWorkspaceRouteLocation(pathname: string): {
  readonly workspace: string | null;
  readonly splat: string;
} {
  const normalized = splitHref(pathname).pathname;
  if (!normalized.startsWith(`${WORKSPACE_ROUTE_PREFIX}/`)) {
    return { workspace: null, splat: "" };
  }
  const rest = normalized.slice(WORKSPACE_ROUTE_PREFIX.length + 1);
  if (rest.length === 0) {
    return { workspace: null, splat: "" };
  }
  const slashIndex = rest.indexOf("/");
  if (slashIndex === -1) {
    return { workspace: decodeRouteSegment(rest), splat: "" };
  }
  return {
    workspace: decodeRouteSegment(rest.slice(0, slashIndex)),
    splat: rest.slice(slashIndex + 1),
  };
}

export function buildWorkspaceRouteHref(workspace: string, path?: string): string {
  const encodedWorkspace = encodeURIComponent(workspace.trim());
  const basePath = `${WORKSPACE_ROUTE_PREFIX}/${encodedWorkspace}`;
  const trimmed = path?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "/") {
    return basePath;
  }
  const { pathname, suffix } = splitHref(trimmed);
  if (pathname === "/") {
    return `${basePath}${suffix}`;
  }
  return `${basePath}${pathname}${suffix}`;
}

export function normalizeWorkspacePath(path?: string, workspace?: string): string {
  if (workspace !== undefined && workspace.trim().length > 0) {
    return buildWorkspaceRouteHref(workspace, path);
  }
  const trimmed = path?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "/") {
    return WORKSPACE_ROUTE_PREFIX;
  }
  const { pathname, suffix } = splitHref(trimmed);
  if (pathname === WORKSPACE_ROUTE_PREFIX || pathname.startsWith(`${WORKSPACE_ROUTE_PREFIX}/`)) {
    return `${pathname}${suffix}`;
  }
  if (pathname === "/") {
    return `${WORKSPACE_ROUTE_PREFIX}${suffix}`;
  }
  return `${WORKSPACE_ROUTE_PREFIX}${pathname}${suffix}`;
}

export function isRememberedCodePathname(pathname: string): boolean {
  const normalized = splitHref(pathname).pathname;
  if (isWorkspacePathname(normalized)) {
    return false;
  }
  return !NON_REMEMBERED_CODE_PATHS.has(normalized);
}

export interface ModeLocationMemory {
  readonly record: (href: string) => void;
  readonly getLastLocation: (mode: AppMode) => string;
  readonly resolveModeTarget: (
    mode: AppMode,
    options?: { readonly workspace?: string; readonly path?: string },
  ) => string;
  readonly reset: () => void;
}

export function createModeLocationMemory(initial?: {
  readonly codeHref?: string;
  readonly workspaceHref?: string;
}): ModeLocationMemory {
  let lastCodeHref: string | null = initial?.codeHref ?? null;
  let lastWorkspaceHref: string | null = initial?.workspaceHref ?? null;

  const record = (href: string): void => {
    const trimmed = href.trim();
    if (trimmed.length === 0) {
      return;
    }
    const { pathname } = splitHref(trimmed);
    if (isWorkspacePathname(pathname)) {
      lastWorkspaceHref = trimmed;
      return;
    }
    if (isRememberedCodePathname(pathname)) {
      lastCodeHref = trimmed;
    }
  };

  const getLastLocation = (mode: AppMode): string => {
    if (mode === "workspace") {
      return lastWorkspaceHref ?? WORKSPACE_ROUTE_PREFIX;
    }
    return lastCodeHref ?? DEFAULT_CODE_HREF;
  };

  const resolveModeTarget = (
    mode: AppMode,
    options?: { readonly workspace?: string; readonly path?: string },
  ): string => {
    if (mode === "workspace") {
      if (options?.workspace !== undefined || options?.path !== undefined) {
        return normalizeWorkspacePath(options.path, options.workspace);
      }
      return getLastLocation("workspace");
    }
    if (options?.path !== undefined) {
      const trimmed = options.path.trim();
      if (trimmed.length === 0) {
        return DEFAULT_CODE_HREF;
      }
      return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    }
    return getLastLocation("code");
  };

  const reset = (): void => {
    lastCodeHref = null;
    lastWorkspaceHref = null;
  };

  return {
    record,
    getLastLocation,
    resolveModeTarget,
    reset,
  };
}

export const hostModeLocationMemory = createModeLocationMemory();

/** Tracks the most recent Code and workspace extension locations across router navigations. */
export function startModeLocationTracking(
  router: AnyRouter,
  memory: ModeLocationMemory = hostModeLocationMemory,
): () => void {
  const recordCurrent = () => {
    memory.record(router.state.location.href);
  };
  recordCurrent();
  return router.subscribe("onResolved", recordCurrent);
}
