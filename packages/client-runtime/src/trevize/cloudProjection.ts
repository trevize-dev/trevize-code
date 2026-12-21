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
