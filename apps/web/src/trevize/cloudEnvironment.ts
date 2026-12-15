import { useAtomValue } from "@effect/atom-react";
import { TrevizeCloudProjection, type TrevizeCloudSession } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import { cloudProjectWorkspacesRef, connectionAtomRuntime } from "../connection/runtime";

/**
 * Trevize Cloud threads run in sandboxes Trevize manages, reached through its
 * API rather than a T3 server: fork, rewind, queued-run edits and title
 * regeneration have no Trevize endpoint yet, so their controls stay hidden.
 */
export function isTrevizeCloudEnvironment(environmentId: EnvironmentId | null | undefined) {
  return environmentId === TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;
}

const EMPTY_PROJECT_WORKSPACES: ReadonlyMap<
  ProjectId,
  TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo
> = new Map();

const cloudProjectWorkspacesStreamAtom = connectionAtomRuntime.atom(
  SubscriptionRef.changes(cloudProjectWorkspacesRef),
  { initialValue: EMPTY_PROJECT_WORKSPACES },
);

const cloudProjectWorkspacesAtom = Atom.make((get) =>
  Option.getOrElse(
    AsyncResult.value(get(cloudProjectWorkspacesStreamAtom)),
    () => EMPTY_PROJECT_WORKSPACES,
  ),
).pipe(Atom.withLabel("trevize-cloud-project-workspaces"));

export function useCloudProjectWorkspaces(): ReadonlyMap<
  ProjectId,
  TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo
> {
  return useAtomValue(cloudProjectWorkspacesAtom);
}
