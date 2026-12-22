import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  type PullRequestDiffInput,
  type PullRequestRefreshSignal,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { PullRequestStandIn } from "../platform/capabilities.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import * as PullRequestRefreshes from "./pullRequestRefreshes.ts";
import { createPullRequestEnvironmentAtoms } from "./pullRequests.ts";

const SANDBOX = EnvironmentId.make("sandbox");
const CLOUD = EnvironmentId.make("cloud");
const asleep = new ConnectionTransientError({ reason: "transport", detail: "Asleep." });
const reference = {
  projectId: ProjectId.make("sandbox-project"),
  repository: "acme/web",
  number: 1517,
};
const connectedState: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "connected",
  attempt: 1,
  generation: 1,
};
const retryingState = (attempt: number): SupervisorConnectionState => ({
  ...connectedState,
  phase: "backoff",
  attempt,
  lastFailure: asleep,
});

const makeEnvironment = Effect.fn("TestStandIn.makeEnvironment")(function* (
  environmentId: EnvironmentId,
  connected: boolean,
) {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  const refreshes = yield* Queue.unbounded<PullRequestRefreshSignal>();
  const answer = (method: string, reply: unknown) => (input: unknown) =>
    Effect.sync(() => {
      calls.push({ method, input });
      return reply;
    });
  const session = {
    client: {
      [WS_METHODS.pullRequestsArtifacts]: answer("artifacts", { items: [], hasNextPage: false }),
      [WS_METHODS.pullRequestsPreview]: answer("preview", {
        projectId: `${environmentId}-project-id`,
        repository: "acme/web",
        number: 1517,
        title: `From ${environmentId}`,
      }),
      [WS_METHODS.pullRequestsComment]: answer("comment", undefined),
      [WS_METHODS.pullRequestsInvalidate]: answer("invalidate", undefined),
      [WS_METHODS.pullRequestsReviewGuide]: answer("reviewGuide", undefined),
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromQueue(refreshes),
    },
  } as unknown as RpcSession;
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: environmentId,
    httpBaseUrl: `https://${environmentId}.example.test`,
    wsBaseUrl: `wss://${environmentId}.example.test`,
  });
  const prepared = {
    environmentId,
    label: environmentId,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: target.wsBaseUrl,
    httpAuthorization: null,
    target,
  } as PreparedConnection;
  const state = yield* SubscriptionRef.make(connected ? connectedState : retryingState(1));
  const sessionRef = yield* SubscriptionRef.make(
    connected ? Option.some(session) : Option.none<RpcSession>(),
  );
  const preparedRef = yield* SubscriptionRef.make(
    connected ? Option.some(prepared) : Option.none<PreparedConnection>(),
  );
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state,
    session: sessionRef,
    prepared: preparedRef,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const wake = Effect.gen(function* () {
    yield* SubscriptionRef.set(preparedRef, Option.some(prepared));
    yield* SubscriptionRef.set(sessionRef, Option.some(session));
    yield* SubscriptionRef.set(state, connectedState);
  });
  return { calls, refreshes, supervisor, state, wake };
});

const makeHarness = Effect.fn("TestStandIn.makeHarness")(function* (
  standsIn = true,
  cloudConnected = true,
) {
  const sandbox = yield* makeEnvironment(SANDBOX, false);
  const cloud = yield* makeEnvironment(CLOUD, cloudConnected);
  const supervisorOf = (id: EnvironmentId) => (id === CLOUD ? cloud : sandbox).supervisor;
  const entries = yield* SubscriptionRef.make(new Map());
  const environmentRegistry = {
    entries,
    run: (id: EnvironmentId, effect: Effect.Effect<unknown>) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisorOf(id)),
    followStream: (id: EnvironmentId, stream: Stream.Stream<unknown>) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisorOf(id)),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
  const diffs: Array<{ readonly from: string; readonly input: PullRequestDiffInput }> = [];
  const layerRegistry = Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      PullRequestRefreshes.layer.pipe(Layer.provide(layerRegistry)),
      layerRegistry,
      Layer.succeed(PullRequestStandIn, {
        find: (id) => Effect.succeed(standsIn && id === SANDBOX ? CLOUD : null),
      }),
      Layer.succeed(PullRequestDiffLoader.PullRequestDiffLoader, {
        load: (prepared, input) =>
          Effect.sync(() => {
            diffs.push({ from: prepared.httpBaseUrl, input });
            return { diff: "", truncated: false } as never;
          }),
      }),
      // Every environment that is reached grants what the hosted server grants.
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                authenticated: true,
                auth: {
                  policy: "remote-reachable",
                  bootstrapMethods: [],
                  sessionMethods: ["bearer-access-token"],
                  sessionCookieName: "session",
                },
                scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
              }),
            ),
          ),
        ),
      ),
    ),
  );
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  return {
    sandbox,
    cloud,
    diffs,
    registry,
    atoms: createPullRequestEnvironmentAtoms(runtime),
  };
});

const settled = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) => AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true });

// Atom updates hop through a few microtasks and scheduler turns before they settle.
const settle = TestClock.adjust("20 millis").pipe(
  Effect.andThen(Effect.yieldNow),
  Effect.repeat({ times: 20 }),
);

const mounted = <A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<A>) =>
  Effect.acquireRelease(
    Effect.sync(() => registry.mount(atom)),
    (unmount) => Effect.sync(unmount),
  );

it.effect("reads a sleeping sandbox's pull request from the hosted server", () =>
  Effect.gen(function* () {
    const { atoms, cloud, registry, sandbox } = yield* makeHarness();
    const preview = atoms.preview({ environmentId: SANDBOX, input: reference });
    yield* mounted(registry, preview);

    // The hosted server knows the repository, not the sandbox's project.
    expect(yield* settled(registry, preview)).toMatchObject({
      title: "From cloud",
      projectId: "sandbox-project",
    });
    expect(cloud.calls).toEqual([
      { method: "preview", input: { ...reference, host: "github.com" } },
    ]);

    // Each reconnect attempt of the sleeping sandbox leaves the answer alone.
    for (const attempt of [2, 3, 4]) {
      yield* SubscriptionRef.set(sandbox.state, retryingState(attempt));
      yield* settle;
    }
    expect(cloud.calls).toHaveLength(1);

    // Once awake, the sandbox answers for itself again.
    yield* sandbox.wake;
    yield* settle;
    expect(yield* settled(registry, preview)).toMatchObject({ title: "From sandbox" });
    expect(cloud.calls).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("loads the diff from the hosted server", () =>
  Effect.gen(function* () {
    const { atoms, diffs, registry } = yield* makeHarness();
    const diff = atoms.diff({ environmentId: SANDBOX, input: reference });
    yield* mounted(registry, diff);
    yield* settled(registry, diff);
    expect(diffs).toEqual([
      { from: "https://cloud.example.test", input: { ...reference, host: "github.com" } },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("comments through the hosted server and shows what changed", () =>
  Effect.gen(function* () {
    const { atoms, cloud, registry, sandbox } = yield* makeHarness();
    const preview = atoms.preview({ environmentId: SANDBOX, input: reference });
    const permission = atoms.comment.permissionAtom(SANDBOX);
    yield* mounted(registry, preview);
    yield* mounted(registry, permission);
    yield* settled(registry, preview);
    yield* settle;
    expect(registry.get(permission)).toBe(true);

    yield* atoms.comment.run(registry, {
      environmentId: SANDBOX,
      input: { ...reference, body: "Looks good" },
    });
    expect(cloud.calls.filter(({ method }) => method === "comment")).toEqual([
      { method: "comment", input: { ...reference, host: "github.com", body: "Looks good" } },
    ]);
    expect(sandbox.calls).toEqual([]);

    const reads = () => cloud.calls.filter(({ method }) => method === "preview").length;
    const before = reads();
    yield* Queue.offer(cloud.refreshes, {
      revision: 1,
      scope: { reference: { ...reference, host: "github.com" } },
      reason: "mutation",
    });
    yield* settle;
    expect(reads()).toBe(before + 1);
  }).pipe(Effect.scoped),
);

it.effect("starts answering when the hosted server connects", () =>
  Effect.gen(function* () {
    const { atoms, cloud, registry } = yield* makeHarness(true, false);
    const preview = atoms.preview({ environmentId: SANDBOX, input: reference });
    yield* mounted(registry, preview);
    yield* settle;
    expect(AsyncResult.isFailure(registry.get(preview))).toBe(true);

    yield* cloud.wake;
    yield* settle;
    expect(yield* settled(registry, preview)).toMatchObject({ title: "From cloud" });
  }).pipe(Effect.scoped),
);

it.effect("keeps reporting the connection failure where nothing stands in", () =>
  Effect.gen(function* () {
    const { atoms, cloud, registry } = yield* makeHarness(false);
    const preview = atoms.preview({ environmentId: SANDBOX, input: reference });
    const guide = atoms.reviewGuide({ environmentId: SANDBOX, input: reference });
    yield* mounted(registry, preview);
    yield* mounted(registry, guide);
    yield* settle;
    const result = registry.get(preview);
    expect(AsyncResult.isFailure(result) && Cause.squash(result.cause)).toBe(asleep);
    expect(cloud.calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("leaves review guides to the sandbox that keeps them", () =>
  Effect.gen(function* () {
    const { atoms, cloud, registry } = yield* makeHarness();
    const guide = atoms.reviewGuide({ environmentId: SANDBOX, input: reference });
    yield* mounted(registry, guide);
    yield* settle;
    expect(AsyncResult.isFailure(registry.get(guide))).toBe(true);
    expect(cloud.calls).toEqual([]);
  }).pipe(Effect.scoped),
);
