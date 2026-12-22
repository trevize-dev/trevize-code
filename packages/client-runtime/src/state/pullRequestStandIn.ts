import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { PullRequestStandIn } from "../platform/capabilities.ts";
import { connectionChanges, type EnvironmentConnection } from "./environmentSessions.ts";

export const pullRequestReadMethods: ReadonlySet<string> = new Set<string>([
  WS_METHODS.pullRequestsSummary,
  WS_METHODS.pullRequestsStack,
  WS_METHODS.pullRequestsDetail,
  WS_METHODS.pullRequestsPreview,
  WS_METHODS.pullRequestsChecks,
  WS_METHODS.pullRequestsActivity,
  WS_METHODS.pullRequestsArtifacts,
  WS_METHODS.pullRequestsThreadComments,
  WS_METHODS.pullRequestsDiffFileContents,
  WS_METHODS.pullRequestsFilesViewed,
  WS_METHODS.pullRequestsChangeBreakdown,
  WS_METHODS.pullRequestsReviewerCandidates,
  WS_METHODS.pullRequestsLabelCandidates,
]);
// Review guides are not routed: each server keeps its own, so another server answering would
// report none, or start a run nobody on the pull request's own server can see.
export const pullRequestWriteMethods: ReadonlySet<string> = new Set<string>([
  WS_METHODS.pullRequestsSetFilesViewed,
  WS_METHODS.pullRequestsRunAction,
  WS_METHODS.pullRequestsUpdate,
  WS_METHODS.pullRequestsComment,
  WS_METHODS.pullRequestsUpdateComment,
  WS_METHODS.pullRequestsSubmitReview,
  WS_METHODS.pullRequestsReplyToThread,
  WS_METHODS.pullRequestsSetReaction,
  WS_METHODS.pullRequestsSetThreadResolution,
  WS_METHODS.pullRequestsRequestReviewers,
  WS_METHODS.pullRequestsSetLabels,
]);

/** Whether another environment may answer this method for one that is not connected. */
export const allowsPullRequestStandIn = (method: string): boolean =>
  pullRequestReadMethods.has(method) ||
  pullRequestWriteMethods.has(method) ||
  method === WS_METHODS.pullRequestsInvalidate;

const connectionAtomsByRuntime = new WeakMap<
  object,
  (environmentId: EnvironmentId) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentConnection | null>>
>();

/**
 * One connection atom per environment for every query on a runtime, so a reader of the session
 * generation and a query it re-runs see the same connection change at once.
 */
export function environmentConnectionAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  const existing = connectionAtomsByRuntime.get(runtime);
  if (existing !== undefined) return existing;
  const family = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(connectionChanges(environmentId), { initialValue: null }),
  ) as (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentConnection | null>>;
  connectionAtomsByRuntime.set(runtime, family);
  return family;
}

const isConnected = (connection: EnvironmentConnection | null): boolean =>
  connection !== null && connection[0].phase === "connected" && Option.isSome(connection[1]);

type StandInAtomFamily = (
  environmentId: EnvironmentId,
) => Atom.Atom<EnvironmentId | "pending" | null>;

const standInAtomsByRuntime = new WeakMap<object, StandInAtomFamily>();

/**
 * The connected environment that answers pull request calls for one that is not connected.
 * "pending" while that is still being found out or connecting; null when the environment answers
 * for itself or nothing stands in.
 */
export function pullRequestStandInAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
): StandInAtomFamily {
  const existing = standInAtomsByRuntime.get(runtime);
  if (existing !== undefined) return existing;
  const connectionAtom = environmentConnectionAtoms(runtime);
  const candidateAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom((get) => {
      // Trevize can start managing an environment after this client saved it, so look again
      // whenever its connection changes.
      get(connectionAtom(environmentId));
      return Effect.flatMap(PullRequestStandIn, (standIn) => standIn.find(environmentId));
    }),
  );
  const family = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): EnvironmentId | "pending" | null => {
      const own = AsyncResult.getOrElse(get(connectionAtom(environmentId)), () => null);
      if (own === null || isConnected(own)) return null;
      const candidate = get(candidateAtom(environmentId));
      if (candidate._tag === "Initial") return "pending";
      const standInId = AsyncResult.getOrElse(candidate, () => null);
      if (standInId === null) return null;
      const standIn = AsyncResult.getOrElse(get(connectionAtom(standInId)), () => null);
      if (isConnected(standIn)) return standInId;
      return standIn === null ||
        (standIn[0].phase === "connecting" && standIn[0].lastFailure === null)
        ? "pending"
        : null;
    }).pipe(Atom.withLabel(`environment-pull-request-stand-in:${environmentId}`)),
  );
  standInAtomsByRuntime.set(runtime, family);
  return family;
}

/** Inside an environment: the connected one to ask for its pull requests, or null for itself. */
export const connectedPullRequestStandIn = Effect.fn("PullRequestStandIn.connected")(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  if (Option.isSome(yield* SubscriptionRef.get(supervisor.session))) return null;
  const standIn = yield* PullRequestStandIn;
  const standInId = yield* standIn.find(supervisor.target.environmentId);
  if (standInId === null) return null;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const session = yield* registry
    .run(
      standInId,
      Effect.flatMap(EnvironmentSupervisor.EnvironmentSupervisor, (environment) =>
        SubscriptionRef.get(environment.session),
      ),
    )
    .pipe(Effect.orElseSucceed(() => Option.none()));
  return Option.isSome(session) ? standInId : null;
});

/**
 * The stand-in has never heard of the environment's project ids and finds the repository by host
 * instead. Sandboxes are only ever set up from GitHub.
 */
export const withStandInHost = <T extends { readonly host?: string | undefined }>(
  reference: T,
) => ({
  ...reference,
  host: reference.host ?? "github.com",
});
