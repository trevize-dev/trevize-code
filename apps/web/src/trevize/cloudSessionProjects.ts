import type { LinkedProject } from "@t3tools/client-runtime/state/models";
import type { MirroredThreads } from "@t3tools/client-runtime/state/threads";
import { TrevizeCloudProjection } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, OrchestrationProjectShell } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentSnapshotAtom } from "../state/shell";
import { syncStateValueAtom } from "./commands";

const CLOUD = TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;

/** What `LinkedProject` keeps of a Trevize Cloud project. */
function linkedCloudProject(
  project: Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "repositoryIdentity">,
): LinkedProject {
  return {
    environmentId: CLOUD,
    id: project.id,
    workspaceRoot: project.workspaceRoot,
    repositoryIdentity: project.repositoryIdentity,
  };
}

const sessionCloudProjectIdAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) => get(syncStateValueAtom).sessionEnvironments.get(environmentId)?.projectId ?? null,
  ).pipe(Atom.withLabel(`trevize-cloud-session-project-id:${environmentId}`)),
);

/**
 * The Trevize Cloud project a cloud session's sandbox is a checkout of, as Trevize recorded it.
 * Null for every other environment, until Trevize Cloud lists that project, and once it is
 * archived.
 */
export const cloudSessionLinkedProjectAtom = Atom.family((environmentId: EnvironmentId) => {
  let previous: LinkedProject | null = null;
  return Atom.make((get): LinkedProject | null => {
    const projectId = get(sessionCloudProjectIdAtom(environmentId));
    const project =
      projectId === null
        ? undefined
        : get(environmentSnapshotAtom(CLOUD))?.projects.find(
            (candidate) => candidate.id === projectId,
          );
    // An archived project is not listed; its sessions stay visible as projects of their own.
    if (project === undefined || project.archivedAt != null) {
      previous = null;
      return null;
    }
    // The snapshot is replaced on every shell event; projects keep their link object.
    if (
      previous === null ||
      previous.id !== project.id ||
      previous.workspaceRoot !== project.workspaceRoot ||
      previous.repositoryIdentity !== project.repositoryIdentity
    ) {
      previous = linkedCloudProject(project);
    }
    return previous;
  }).pipe(Atom.withLabel(`trevize-cloud-session-linked-project:${environmentId}`));
});

const sameIds = (a: ReadonlySet<EnvironmentId>, b: ReadonlySet<EnvironmentId>) =>
  a.size === b.size && [...a].every((environmentId) => b.has(environmentId));

/** Saved environments of one-off cloud sessions; changes only when the set does, not on every sync. */
export const cloudSessionEnvironmentIdsAtom = Atom.map(
  syncStateValueAtom,
  (sync): ReadonlySet<EnvironmentId> => new Set(sync.sessionEnvironments.keys()),
).pipe(Atom.withEquality(sameIds));

/**
 * Trevize Cloud lists every cloud thread, including those of the session sandboxes this device
 * reaches directly. Such a thread is listed once, in its sandbox.
 */
export const cloudMirroredThreadsAtom = Atom.make((get): MirroredThreads | null => {
  const sources = get(cloudSessionEnvironmentIdsAtom);
  return sources.size === 0 ? null : { mirror: CLOUD, sources };
}).pipe(Atom.withLabel("trevize-cloud-mirrored-threads"));
