import { useAtomValue } from "@effect/atom-react";
import { pullRequestStandInAtoms } from "@t3tools/client-runtime/state/pull-requests";
import type { EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const standInAtom = pullRequestStandInAtoms(connectionAtomRuntime);

const answering = (environmentId: EnvironmentId, standIn: EnvironmentId | "pending" | null) =>
  standIn === null || standIn === "pending" ? environmentId : standIn;

/**
 * The environment that answers this one's pull request calls right now, so the one whose scopes
 * count: Trevize Cloud for a sandbox that is asleep, otherwise the environment itself.
 */
export function usePullRequestAnsweringEnvironment(environmentId: EnvironmentId): EnvironmentId {
  return useAtomValue(standInAtom(environmentId), (standIn) => answering(environmentId, standIn));
}

export function readPullRequestAnsweringEnvironment(environmentId: EnvironmentId): EnvironmentId {
  return answering(environmentId, appAtomRegistry.get(standInAtom(environmentId)));
}
