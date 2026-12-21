import { TrevizeCloudProjection } from "@t3tools/client-runtime/trevize";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";

import type { Project, ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadRef: Pick<ScopedThreadRef, "environmentId" | "threadId">,
  projects: ReadonlyArray<Pick<Project, "workspaceRoot">> = [],
): string | null {
  const { threadId } = threadRef;
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  // A Trevize Cloud thread's path names its sandbox, which Trevize Cloud owns.
  const targetWorktreePath = TrevizeCloudProjection.threadWorktreePath({
    environmentId: threadRef.environmentId,
    worktreePath: targetThread.worktreePath,
  })?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Confirming deletion force-removes the folder, including any project or
  // other thread's checkout inside it.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        isSameOrInsideProjectPath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) =>
      isSameOrInsideProjectPath(targetWorktreePath, project.workspaceRoot),
    );

  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}
