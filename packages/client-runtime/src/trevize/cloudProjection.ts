import { EnvironmentId } from "@t3tools/contracts";

export const TREVIZE_CLOUD_ENVIRONMENT_ID = EnvironmentId.make("trevize-cloud");
export const TREVIZE_CLOUD_CONNECTION_ID = "trevize:cloud";
export const TREVIZE_CLOUD_LABEL = "Trevize Cloud";
const TREVIZE_CLOUD_ROOT = "/trevize";

export function cloudProjectWorkspaceRoot(projectId: string): string {
  return `${TREVIZE_CLOUD_ROOT}/${projectId}`;
}

/** A started cloud thread's own sandbox checkout; the bare project root is for drafts only. */
export function cloudThreadWorkspaceRoot(projectId: string, threadId: string): string {
  return `${cloudProjectWorkspaceRoot(projectId)}/threads/${threadId}`;
}

/**
 * The worktree a thread works in, if any. A Trevize Cloud thread's path names its own sandbox:
 * calls for the thread still run there, but it is never a worktree to show, reuse or remove.
 */
export function threadWorktreePath(thread: {
  readonly environmentId: EnvironmentId;
  readonly worktreePath: string | null;
}): string | null {
  return thread.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID ? null : thread.worktreePath;
}

/**
 * `path` as a started Trevize Cloud thread reaches it. A project path, such as a tracked
 * repository's `/trevize/<projectId>/repos/<repoId>`, names the draft simulation; the thread's
 * own sandbox has it below `/trevize/<projectId>/threads/<threadId>`. Paths of other machines,
 * and paths that already name a thread, are returned as they are.
 */
export function threadScopedPath(
  thread: { readonly environmentId: EnvironmentId; readonly threadId: string },
  path: string,
): string {
  if (thread.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) return path;
  const projectId = parseCloudProjectIdFromWorkspaceRoot(path);
  if (projectId === null) return path;
  const trimmed = path.trim();
  const projectRoot = cloudProjectWorkspaceRoot(projectId);
  if (!trimmed.startsWith(projectRoot)) return path;
  const rest = trimmed.slice(projectRoot.length);
  if (rest.length > 0 && !rest.startsWith("/")) return path;
  if (rest === "/threads" || rest.startsWith("/threads/")) return path;
  return `${cloudThreadWorkspaceRoot(projectId, thread.threadId)}${rest === "/" ? "" : rest}`;
}

export function parseCloudProjectIdFromWorkspaceRoot(cwd: string): string | null {
  const trimmed = cwd.trim();
  const prefix = `${TREVIZE_CLOUD_ROOT}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const rest = trimmed.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  const candidate = (slashIndex === -1 ? rest : rest.slice(0, slashIndex)).trim();
  if (candidate.length === 0 || candidate === "." || candidate === "..") {
    return null;
  }
  return candidate;
}
