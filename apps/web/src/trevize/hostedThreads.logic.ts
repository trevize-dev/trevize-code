import { TrevizeMyTasks, type TrevizeApi } from "@t3tools/client-runtime/trevize";

/**
 * The hosted sidebar's threads, from Trevize's listing so listing never connects a sandbox.
 * Active threads outside spaces (Spaces shows those) on listed, unarchived environments;
 * threads waiting on the user first, then by activity.
 */
export function hostedSidebarThreads(
  threads: ReadonlyArray<TrevizeApi.TrevizeThread>,
  environments: ReadonlyArray<TrevizeApi.TrevizeEnvironment>,
): ReadonlyArray<TrevizeApi.TrevizeThread> {
  const listed = new Map(environments.map((environment) => [environment.id, environment]));
  const active = threads.filter((thread) => {
    if (thread.archived === true) return false;
    const environment = listed.get(thread.environmentId);
    if (environment === undefined || environment.status === "archived") return false;
    if (environment.spaceId) return false;
    return TrevizeMyTasks.deriveMyTaskStatus(thread) !== "done";
  });
  const waiting = (thread: TrevizeApi.TrevizeThread) =>
    TrevizeMyTasks.deriveMyTaskStatus(thread) === "waiting" ? 0 : 1;
  return active.toSorted(
    (a, b) =>
      waiting(a) - waiting(b) ||
      TrevizeMyTasks.myTaskActivityAt(b).localeCompare(TrevizeMyTasks.myTaskActivityAt(a)),
  );
}
