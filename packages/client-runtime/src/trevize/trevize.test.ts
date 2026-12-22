import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, EventId, OrchestrationV2ThreadStreamItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { BearerConnectionTarget, RelayConnectionTarget } from "../connection/model.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { v2Now, v2Projection, v2ThreadId } from "../state/orchestrationV2TestFixtures.ts";
import * as TrevizeApi from "./api.ts";
import {
  cloudProjectChoices,
  cloudProjectName,
  connectedRepositoryNames,
  cloudRepositoryKey,
  findCloudProject,
  localProjectCloudOffer,
  ownCloudProjectOfRepository,
} from "./cloudProjects.ts";
import { connectTrevizeEnvironment, findSavedTrevizeEnvironment } from "./connect.ts";
import * as TrevizeSync from "./sync.ts";
import * as TrevizePullRequestStandIn from "./pullRequestStandIn.ts";
import * as TrevizeThreadMirror from "./threadMirror.ts";

const config: TrevizeApi.TrevizeApiConfig = {
  baseUrl: "https://trevize.example.test/",
  apiKey: " tvz_test ",
};

const encodeStreamItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));

interface Call {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly lastEventId?: string;
  readonly body: string | null;
  readonly headerNames: ReadonlyArray<string>;
}

function layerTrevizeHttp(calls: Array<Call>, responses: Array<() => Response>) {
  return layerRemoteHttpClient((input, init = {}) => {
    const headers = new Headers(init.headers);
    const lastEventId = headers.get("last-event-id");
    calls.push({
      method: init.method ?? "GET",
      url: String(input),
      authorization: headers.get("authorization"),
      ...(lastEventId !== null ? { lastEventId } : {}),
      headerNames: [...headers.keys()],
      body:
        init.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : init.body == null
            ? null
            : String(init.body),
    });
    const next = responses.shift();
    return next === undefined
      ? Promise.reject(new Error(`Unexpected request: ${String(input)}`))
      : Promise.resolve(next());
  });
}

const environmentJson = {
  id: "env_1",
  workspaceId: "ws_1",
  title: "Checkout revamp",
  status: "running",
  runtime: "trevize-code",
  repositoryIds: ["acme/web"],
  httpBaseUrl: "https://env-env_1.gw.example.test",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  lastActivityAt: null,
  error: null,
};

const readyJson = {
  status: "ready",
  httpBaseUrl: "https://env-env_1.gw.example.test",
  wsBaseUrl: "wss://env-env_1.gw.example.test",
  pairingToken: "pairing-token",
  pairingUrl: "https://app.t3.codes/pair?host=x#token=pairing-token",
  expiresAt: "2026-10-01T00:10:00.000Z",
  label: "Checkout revamp",
};

describe("Trevize API client", () => {
  it.effect("sends the API key as a bearer token, no trace headers, and decodes environments", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const environments = yield* TrevizeApi.listEnvironments(config, "ws 1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ environments: [environmentJson], extra: true }),
          ]),
        ),
      );

      expect(environments).toEqual([environmentJson]);
      expect(calls).toEqual([
        {
          method: "GET",
          url: "https://trevize.example.test/api/v1/environments?workspaceId=ws+1",
          authorization: "Bearer tvz_test",
          body: null,
          // No `traceparent`/`b3`: Trevize's CORS preflight rejects them.
          headerNames: ["accept", "authorization"],
        },
      ]);
    }),
  );

  it.effect("lists workspace threads and decodes them tolerantly", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      // The shape Trevize answers today, plus a row from a newer Trevize.
      const current = {
        id: "thr_1",
        environmentId: "env_1",
        environmentTitle: "Checkout revamp",
        environmentStatus: "stopped",
        workspaceId: "ws_1",
        runtimeThreadId: "t3-thread-1",
        runtimeProjectId: "t3-project-1",
        title: null,
        sourceKind: "linear",
        sourceRef: "LIN-123",
        sourceUrl: "https://linear.app/acme/issue/LIN-123",
        assigneeUserId: "user_1",
        createdByUserId: null,
        branch: "trevize/lin-123-abc",
        deepLinkUrl: "https://env-env_1.gw.example.test/env/t3-thread-1",
        createdAt: "2026-10-01T00:00:00.000Z",
      };
      const newer = {
        id: "thr_2",
        environmentId: "env_1",
        runtimeThreadId: "t3-thread-2",
        sourceKind: "manual",
        createdAt: "2026-10-02T00:00:00.000Z",
        updatedAt: "2026-10-03T00:00:00.000Z",
        status: "running",
        pendingRuntimeRequest: { kind: "approval" },
        pullRequests: [
          { url: "https://github.com/acme/web/pull/1", state: "merged" },
          { url: "https://github.com/acme/web/pull/2", state: "future_unknown_state" },
        ],
      };
      const threads = yield* TrevizeApi.listWorkspaceThreads(config, "ws_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [() => Response.json({ threads: [current, newer] })]),
        ),
      );

      expect(threads.map((thread) => [thread.id, thread.sourceRef, thread.status])).toEqual([
        ["thr_1", "LIN-123", undefined],
        ["thr_2", undefined, "running"],
      ]);
      expect(threads[0]?.pullRequests).toBeUndefined();
      expect(threads[1]?.pullRequests).toEqual([
        { url: "https://github.com/acme/web/pull/1", state: "merged" },
        { url: "https://github.com/acme/web/pull/2", state: "future_unknown_state" },
      ]);
      expect(threads[1]?.pendingRuntimeRequest).toEqual({ kind: "approval" });
      expect(calls[0]?.url).toBe("https://trevize.example.test/api/v1/threads?workspaceId=ws_1");
    }),
  );

  it.effect("fails to decode a thread without its T3 thread id", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.listWorkspaceThreads(config, "ws_1").pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json({
                  threads: [{ id: "thr_1", environmentId: "env_1", sourceKind: "api" }],
                }),
            ],
          ),
        ),
      );
      expect(error.reason).toBe("decode");
    }),
  );

  it.effect("posts the create body and omits an empty title or projectId", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const created = yield* TrevizeApi.createEnvironment(config, {
        workspaceId: "ws_1",
        repositoryIds: ["acme/web"],
        title: "  ",
        projectId: "   ",
      }).pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [() => Response.json({ ...environmentJson, title: null })]),
        ),
      );

      expect(calls[0]?.method).toBe("POST");
      expect(JSON.parse(calls[0]?.body ?? "null")).toEqual({
        workspaceId: "ws_1",
        repositoryIds: ["acme/web"],
      });
      // Backward compatible with older servers that omit projectId and cloudEnvironmentVersionId.
      expect(created.projectId).toBeUndefined();
      expect(created.cloudEnvironmentVersionId).toBeUndefined();
    }),
  );

  it.effect(
    "sends trimmed projectId on createEnvironment and decodes projectId and cloudEnvironmentVersionId",
    () =>
      Effect.gen(function* () {
        const calls: Array<Call> = [];
        const created = yield* TrevizeApi.createEnvironment(config, {
          workspaceId: "ws_1",
          repositoryIds: ["acme/web"],
          title: "  Fix checkout  ",
          projectId: "  proj_checkout  ",
        }).pipe(
          Effect.provide(
            layerTrevizeHttp(calls, [
              () =>
                Response.json({
                  ...environmentJson,
                  title: "Fix checkout",
                  projectId: "proj_checkout",
                  cloudEnvironmentVersionId: "cev_42",
                }),
            ]),
          ),
        );

        expect(JSON.parse(calls[0]?.body ?? "null")).toEqual({
          workspaceId: "ws_1",
          repositoryIds: ["acme/web"],
          title: "Fix checkout",
          projectId: "proj_checkout",
        });
        expect(created.projectId).toBe("proj_checkout");
        expect(created.cloudEnvironmentVersionId).toBe("cev_42");
      }),
  );

  it.effect(
    "preserves error code and status for 400 project_repository_mismatch and 403 rejections",
    () =>
      Effect.gen(function* () {
        const mismatch = yield* TrevizeApi.createEnvironment(config, {
          workspaceId: "ws_1",
          repositoryIds: ["acme/other"],
          projectId: "proj_checkout",
        }).pipe(
          Effect.flip,
          Effect.provide(
            layerTrevizeHttp(
              [],
              [
                () =>
                  Response.json(
                    {
                      error: {
                        code: "project_repository_mismatch",
                        message: "Repository acme/other does not belong to project proj_checkout.",
                      },
                    },
                    { status: 400 },
                  ),
              ],
            ),
          ),
        );

        expect(mismatch).toMatchObject({
          _tag: "TrevizeApiError",
          reason: "request",
          status: 400,
          code: "project_repository_mismatch",
          message: "Repository acme/other does not belong to project proj_checkout.",
        });

        const forbidden = yield* TrevizeApi.createEnvironment(config, {
          workspaceId: "ws_1",
          repositoryIds: ["acme/web"],
          projectId: "proj_private",
        }).pipe(
          Effect.flip,
          Effect.provide(
            layerTrevizeHttp(
              [],
              [
                () =>
                  Response.json(
                    {
                      error: {
                        code: "forbidden",
                        message: "You are not a member of this project.",
                      },
                    },
                    { status: 403 },
                  ),
              ],
            ),
          ),
        );

        expect(forbidden).toMatchObject({
          _tag: "TrevizeApiError",
          reason: "unauthorized",
          status: 403,
          code: "forbidden",
          message: "You are not a member of this project.",
        });
      }),
  );

  it.effect("maps an auth rejection to an unauthorized error with the server message", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.listWorkspaces(config).pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json(
                  {
                    error: {
                      code: "invalid_api_key",
                      message: "Invalid API key.",
                    },
                  },
                  { status: 401 },
                ),
            ],
          ),
        ),
      );

      expect(error).toMatchObject({
        _tag: "TrevizeApiError",
        reason: "unauthorized",
        status: 401,
        message: "Invalid API key.",
      });
    }),
  );

  it.effect("rejects a response that does not match the contract", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.listEnvironments(config, "ws_1").pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json({
                  environments: [{ ...environmentJson, status: "melting" }],
                }),
            ],
          ),
        ),
      );

      expect(error.reason).toBe("decode");
    }),
  );

  it.effect("polls connect while the environment is starting and reports progress", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const seen: Array<TrevizeApi.TrevizeWakeProgress> = [];
      const fiber = yield* TrevizeApi.connectWhenReady(config, "env_1", {
        onProgress: (progress) => Effect.sync(() => void seen.push(progress)),
      }).pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () =>
              Response.json({
                status: "starting",
                retryAfterSeconds: 5,
                phase: "network",
                recovering: false,
              }),
            () =>
              Response.json({
                status: "starting",
                retryAfterSeconds: 0,
                phase: "runtime",
                recovering: false,
              }),
            () => Response.json(readyJson),
          ]),
        ),
        Effect.forkChild,
      );
      // Progressive ramp starts at 250ms even when the server hints 5s.
      yield* TestClock.adjust("250 millis");
      // A zero retry hint is clamped to 250ms rather than spinning.
      yield* TestClock.adjust("250 millis");
      const result = yield* Fiber.join(fiber);

      expect(result.pairingToken).toBe("pairing-token");
      expect(seen).toEqual([
        { status: "starting", phase: "network", recovering: false, error: null },
        { status: "starting", phase: "runtime", recovering: false, error: null },
        { status: "ready", phase: null, recovering: false, error: null },
      ]);
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(
        Array.from(
          { length: 3 },
          () => "POST https://trevize.example.test/api/v1/environments/env_1/connect",
        ),
      );
    }),
  );

  it.effect("gives up once the bounded wait would be exceeded", () =>
    Effect.gen(function* () {
      const fiber = yield* TrevizeApi.connectWhenReady(config, "env_1", {
        maxWaitMs: 2_000,
      }).pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            Array.from(
              { length: 4 },
              () => () => Response.json({ status: "starting", retryAfterSeconds: 10 }),
            ),
          ),
        ),
        Effect.forkChild,
      );
      // 250 + 400 + 600 = 1250ms elapsed; next 1000ms wait exceeds maxWaitMs (2000ms).
      yield* TestClock.adjust("2 seconds");
      const error = yield* Fiber.join(fiber);

      expect(error.reason).toBe("timeout");
    }),
  );

  it.effect("stops with the server's error when the environment failed to start", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.connectWhenReady(config, "env_1").pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json({
                  status: "failed",
                  error: "Repository not found",
                  retryAfterSeconds: 42,
                }),
            ],
          ),
        ),
      );

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("Repository not found");
    }),
  );
});

describe("dispatchThread", () => {
  const dispatchedJson = {
    id: "thr_1",
    threadId: "11111111-1111-4111-8111-111111111111",
    projectId: "project-1",
    deepLinkUrl: "https://env-env_1.gw.example.test/x",
    existing: false,
  };

  it.effect("retries while the environment is not running yet, with the same dispatch key", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const fiber = yield* TrevizeApi.dispatchThread(config, "env_1", {
        repositoryId: "acme/web",
        prompt: "Fix the build",
        providerInstanceId: "codex",
        model: "gpt-5.5",
        dispatchKey: "cloud-session:env_1",
      }).pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ message: "Environment is not running" }, { status: 409 }),
            () => Response.json(dispatchedJson),
          ]),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      const result = yield* Fiber.join(fiber);

      expect(result.threadId).toBe(dispatchedJson.threadId);
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(
        Array.from(
          { length: 2 },
          () => "POST https://trevize.example.test/api/v1/environments/env_1/threads",
        ),
      );
      expect(calls.map((call) => JSON.parse(call.body ?? "null"))).toEqual(
        Array.from({ length: 2 }, () => ({
          repositoryId: "acme/web",
          prompt: "Fix the build",
          providerInstanceId: "codex",
          model: "gpt-5.5",
          dispatchKey: "cloud-session:env_1",
        })),
      );
    }),
  );

  it.effect("fails on other errors without retrying", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const error = yield* TrevizeApi.dispatchThread(config, "env_1", {
        repositoryId: "acme/other",
        prompt: "Fix the build",
      }).pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ message: "Unknown repository" }, { status: 400 }),
          ]),
        ),
      );

      expect(error.message).toBe("Unknown repository");
      expect(calls).toHaveLength(1);
    }),
  );
});

describe("wakeWhenReady", () => {
  const wakeUrl = "POST https://trevize.example.test/api/v1/environments/env_1/wake";
  const connectUrl = "POST https://trevize.example.test/api/v1/environments/env_1/connect";

  it.effect("polls wake until the environment runs, without minting a pairing token", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const fiber = yield* TrevizeApi.wakeWhenReady(config, "env_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ status: "starting", retryAfterSeconds: 3 }),
            () => Response.json({ status: "provisioning" }),
            () => Response.json({ status: "running" }),
          ]),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("250 millis");
      // Second poll uses the next progressive step (400ms).
      yield* TestClock.adjust("400 millis");
      yield* Fiber.join(fiber);

      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
        wakeUrl,
        wakeUrl,
        wakeUrl,
      ]);
    }),
  );

  it.effect("stops with the server's error when the environment failed to start", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.wakeWhenReady(config, "env_1").pipe(
        Effect.flip,
        Effect.provide(
          layerTrevizeHttp(
            [],
            [() => Response.json({ status: "failed", error: "Out of capacity" })],
          ),
        ),
      );

      expect(error.reason).toBe("failed");
      expect(error.message).toContain("Out of capacity");
    }),
  );

  it.effect("falls back to connect on a Trevize without wake", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      yield* TrevizeApi.wakeWhenReady(config, "env_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ message: "Not found" }, { status: 404 }),
            () => Response.json(readyJson),
          ]),
        ),
      );

      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([wakeUrl, connectUrl]);
    }),
  );
});

describe("restartEnvironment", () => {
  const restartUrl = "POST https://trevize.example.test/api/v1/environments/env_1/restart";

  it.effect("asks Trevize to restart the start", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const restarted = yield* TrevizeApi.restartEnvironment(config, "env_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () => Response.json({ status: "starting", retryAfterSeconds: 5 }),
          ]),
        ),
      );

      expect(restarted).toBe(true);
      expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([restartUrl]);
    }),
  );

  it.effect("answers false on a Trevize without restart", () =>
    Effect.gen(function* () {
      const restarted = yield* TrevizeApi.restartEnvironment(config, "env_1").pipe(
        Effect.provide(
          layerTrevizeHttp([], [() => Response.json({ message: "Not found" }, { status: 404 })]),
        ),
      );

      expect(restarted).toBe(false);
    }),
  );
});

describe("connectTrevizeEnvironment", () => {
  it.effect("redeems the pairing token through the pairing flow with the Trevize title", () =>
    Effect.gen(function* () {
      const pairings: Array<ConnectionOnboarding.PairingConnectionInput> = [];
      const onboarding = Layer.succeed(
        ConnectionOnboarding.ConnectionOnboarding,
        ConnectionOnboarding.ConnectionOnboarding.of({
          registerPairing: (input) =>
            Effect.sync(() => {
              pairings.push(input);
              return EnvironmentId.make("t3-environment");
            }),
        } satisfies Partial<
          ConnectionOnboarding.ConnectionOnboarding["Service"]
        > as unknown as ConnectionOnboarding.ConnectionOnboarding["Service"]),
      );

      const environmentId = yield* connectTrevizeEnvironment({
        config,
        environment: { id: "env_1", title: "Checkout revamp" },
      }).pipe(
        Effect.provide(
          Layer.merge(onboarding, layerTrevizeHttp([], [() => Response.json(readyJson)])),
        ),
      );

      expect(environmentId).toBe("t3-environment");
      expect(pairings).toEqual([
        {
          host: "https://env-env_1.gw.example.test",
          pairingCode: "pairing-token",
          label: "Checkout revamp",
          // Only the gateway reaches the sandbox, never its container addresses.
          learnRoutes: false,
        },
      ]);
    }),
  );
});

describe("findSavedTrevizeEnvironment", () => {
  const environmentId = EnvironmentId.make("t3-environment");
  const bearerEntry = {
    target: new RelayConnectionTarget({
      environmentId,
      label: "Checkout revamp",
    }),
    profile: Option.none(),
    alternateRoutes: [
      {
        target: new BearerConnectionTarget({
          environmentId,
          label: "Checkout revamp",
          connectionId: "bearer:t3-environment:https://env-env_1.gw.example.test",
        }),
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: "bearer:t3-environment:https://env-env_1.gw.example.test",
            environmentId,
            label: "Checkout revamp",
            httpBaseUrl: "https://env-env_1.gw.example.test/",
            wsBaseUrl: "wss://env-env_1.gw.example.test/",
          }),
        ),
      },
    ],
    enabled: true,
  };

  it("matches a saved route by gateway origin", () => {
    expect(findSavedTrevizeEnvironment([bearerEntry], "https://env-env_1.gw.example.test")).toBe(
      environmentId,
    );
    expect(findSavedTrevizeEnvironment([bearerEntry], "https://env-env_2.gw.example.test")).toBe(
      null,
    );
  });

  it.effect("lets Trevize Cloud answer pull requests for managed environments only", () =>
    Effect.gen(function* () {
      const cloudId = EnvironmentId.make("trevize-cloud");
      const find = (id: EnvironmentId, saved: ReadonlyArray<[EnvironmentId, boolean]>) =>
        Effect.gen(function* () {
          const entries = yield* SubscriptionRef.make<
            ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
          >(
            new Map([
              [environmentId, bearerEntry],
              ...saved.map(([key, enabled]) => [key, { ...bearerEntry, enabled }] as const),
            ]),
          );
          const layerServices = Layer.mergeAll(
            Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
              entries,
            } satisfies Partial<
              EnvironmentRegistry.EnvironmentRegistry["Service"]
            > as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
            Layer.succeed(
              TrevizeSync.TrevizeSettingsStore,
              TrevizeSync.TrevizeSettingsStore.of({
                get: Effect.succeed({
                  ...TrevizeSync.defaultTrevizeClientSettings(config.baseUrl),
                  managedOrigins: ["https://env-env_1.gw.example.test"],
                }),
                update: () => Effect.void,
              }),
            ),
          );
          return yield* Effect.flatMap(ClientCapabilities.PullRequestStandIn, (standIn) =>
            standIn.find(id),
          ).pipe(
            Effect.provide(TrevizePullRequestStandIn.layer.pipe(Layer.provide(layerServices))),
          );
        });

      expect(yield* find(environmentId, [[cloudId, true]])).toBe(cloudId);
      expect(yield* find(EnvironmentId.make("own-machine"), [[cloudId, true]])).toBe(null);
      expect(yield* find(environmentId, [[cloudId, false]])).toBe(null);
      expect(yield* find(environmentId, [])).toBe(null);
    }),
  );

  it.effect("reads the mirrored events of a managed environment only", () =>
    Effect.gen(function* () {
      const event: OrchestrationV2ThreadStreamItem = {
        kind: "event",
        sequence: 9,
        event: {
          id: EventId.make("event-title"),
          type: "thread.metadata-updated",
          threadId: v2ThreadId,
          occurredAt: v2Now,
          payload: v2Projection.thread,
        },
      };
      const item = yield* encodeStreamItem(event);
      const calls: Array<Call> = [];
      const settings = {
        ...TrevizeSync.defaultTrevizeClientSettings(config.baseUrl),
        managedOrigins: ["https://env-env_1.gw.example.test"],
      };
      const entries = yield* SubscriptionRef.make<
        ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
      >(new Map([[environmentId, bearerEntry]]));
      const layerServices = Layer.mergeAll(
        layerTrevizeHttp(calls, [
          () =>
            Response.json({ protocolVersion: 2, items: [{ sequence: 9, kind: "event", item }] }),
        ]),
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
          entries,
        } satisfies Partial<
          EnvironmentRegistry.EnvironmentRegistry["Service"]
        > as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
        Layer.succeed(
          ConnectionCredentialStore.ConnectionCredentialStore,
          ConnectionCredentialStore.make({
            get: () => Effect.succeedSome(new BearerConnectionCredential({ token: "tvz_test" })),
            put: () => Effect.void,
            remove: () => Effect.void,
          }),
        ),
        Layer.succeed(
          TrevizeSync.TrevizeSettingsStore,
          TrevizeSync.TrevizeSettingsStore.of({
            get: Effect.succeed(settings),
            update: () => Effect.void,
          }),
        ),
      );
      const [managed, other] = yield* Effect.gen(function* () {
        const mirror = yield* ClientCapabilities.ThreadEventMirror;
        const input = { environmentId, threadId: v2ThreadId, afterSequence: 7 };
        return [
          yield* mirror.load(input),
          yield* mirror.load({ ...input, environmentId: EnvironmentId.make("own-machine") }),
        ];
      }).pipe(Effect.provide(TrevizeThreadMirror.layer.pipe(Layer.provide(layerServices))));

      expect(managed).toEqual([event]);
      expect(other).toEqual([]);
      expect(calls.map((call) => call.url)).toEqual([
        `https://trevize.example.test/api/v1/threads/${encodeURIComponent(v2ThreadId)}/history?after=7`,
      ]);
    }),
  );
});

const spaceJson = {
  id: "spc_1",
  workspaceId: "ws_1",
  name: "Billing revamp",
  description: null,
  instructions: null,
  repositoryIds: ["acme/billing"],
  sharedVolumeId: null,
  orchestratorThreadId: null,
  createdByUserId: "usr_1",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  archivedAt: null,
};

describe("spaces", () => {
  it.effect("lists a workspace's spaces and treats 404 as unavailable", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const listed = yield* TrevizeApi.listSpaces(config, "ws_1").pipe(
        Effect.provide(layerTrevizeHttp(calls, [() => Response.json({ spaces: [spaceJson] })])),
      );
      const unavailable = yield* TrevizeApi.listSpaces(config, "ws_1").pipe(
        Effect.provide(
          layerTrevizeHttp([], [() => Response.json({ message: "Not found" }, { status: 404 })]),
        ),
      );

      // Older servers send no `maxEnvironments`, `role` or `visibility`.
      expect(
        Option.map(listed, (spaces) =>
          spaces.map(({ maxEnvironments, role, visibility }) => ({
            maxEnvironments,
            role,
            visibility,
          })),
        ),
      ).toEqual(
        Option.some([{ maxEnvironments: undefined, role: undefined, visibility: undefined }]),
      );
      expect(calls[0]?.url).toBe("https://trevize.example.test/api/v1/spaces?workspaceId=ws_1");
      expect(unavailable).toEqual(Option.none());
    }),
  );

  it.effect(
    "creates a space with trimmed fields, omits empty instructions and passes the orchestrator model",
    () =>
      Effect.gen(function* () {
        const calls: Array<Call> = [];
        yield* TrevizeApi.createSpace(config, {
          workspaceId: "ws_1",
          name: " Billing revamp ",
          instructions: "  ",
          repositoryIds: ["acme/billing"],
          maxEnvironments: 4,
          orchestratorModel: { provider: "codex", model: "gpt-5.5" },
          visibility: "private",
        }).pipe(
          Effect.provide(
            layerTrevizeHttp(calls, [() => Response.json({ ...spaceJson, maxEnvironments: 4 })]),
          ),
        );

        expect(
          calls.map((call) => [call.method, call.url, JSON.parse(call.body ?? "null")]),
        ).toEqual([
          [
            "POST",
            "https://trevize.example.test/api/v1/spaces",
            {
              workspaceId: "ws_1",
              name: "Billing revamp",
              repositoryIds: ["acme/billing"],
              maxEnvironments: 4,
              visibility: "private",
              orchestrator: { provider: "codex", model: "gpt-5.5" },
            },
          ],
        ]);
      }),
  );

  it.effect("decodes the caller's role and the space's visibility", () =>
    Effect.gen(function* () {
      const listed = yield* TrevizeApi.listSpaces(config, "ws_1").pipe(
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json({
                  spaces: [{ ...spaceJson, role: "viewer", visibility: "private" }],
                }),
            ],
          ),
        ),
      );
      expect(
        Option.map(listed, (spaces) =>
          spaces.map(({ role, visibility }) => ({ role, visibility })),
        ),
      ).toEqual(Option.some([{ role: "viewer", visibility: "private" }]));
    }),
  );
});

const memberJson = {
  userId: "usr_2",
  name: "Ada",
  email: "ada@example.test",
  image: null,
  role: "member",
  addedByUserId: "usr_1",
  createdAt: "2026-10-01T00:00:00.000Z",
};

describe("space members", () => {
  it.effect("lists, sets and removes space members, and lists workspace members", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const layer = layerTrevizeHttp(calls, [
        () =>
          Response.json({ members: [memberJson, { ...memberJson, userId: "usr_1", self: true }] }),
        () => Response.json({ ...memberJson, role: "viewer", self: false }),
        () => Response.json({ removed: true }),
        () =>
          Response.json({
            members: [
              { userId: "usr_3", name: null, email: "bo@example.test", image: null, role: "admin" },
            ],
          }),
      ]);
      const members = yield* TrevizeApi.listSpaceMembers(config, "spc 1").pipe(
        Effect.provide(layer),
      );
      const changed = yield* TrevizeApi.setSpaceMember(config, "spc 1", "usr_2", "viewer").pipe(
        Effect.provide(layer),
      );
      const removed = yield* TrevizeApi.removeSpaceMember(config, "spc 1", "usr_2").pipe(
        Effect.provide(layer),
      );
      const workspace = yield* TrevizeApi.listWorkspaceMembers(config, "ws_1").pipe(
        Effect.provide(layer),
      );

      // Older servers send no `self`; it stays absent so the client can fall back.
      expect(members.map(({ userId, self }) => ({ userId, self }))).toEqual([
        { userId: "usr_2", self: undefined },
        { userId: "usr_1", self: true },
      ]);
      expect([changed.role, changed.self]).toEqual(["viewer", false]);
      expect(removed).toBe(true);
      expect(workspace.map((member) => member.email)).toEqual(["bo@example.test"]);
      expect(
        calls.map((call) => [call.method, call.url, call.body && JSON.parse(call.body)]),
      ).toEqual([
        ["GET", "https://trevize.example.test/api/v1/spaces/spc%201/members", null],
        [
          "PUT",
          "https://trevize.example.test/api/v1/spaces/spc%201/members/usr_2",
          { role: "viewer" },
        ],
        ["DELETE", "https://trevize.example.test/api/v1/spaces/spc%201/members/usr_2", null],
        ["GET", "https://trevize.example.test/api/v1/workspaces/ws_1/members", null],
      ]);
    }),
  );

  it.effect("fails with the server's message when a change would leave no owner", () =>
    Effect.gen(function* () {
      const message = "A space needs at least one owner. Make someone else an owner first.";
      const error = yield* TrevizeApi.removeSpaceMember(config, "spc_1", "usr_1").pipe(
        Effect.provide(layerTrevizeHttp([], [() => Response.json({ message }, { status: 409 })])),
        Effect.flip,
      );
      expect(error).toMatchObject({ reason: "request", status: 409, message });
    }),
  );
});

describe("Trevize cloud adapter API", () => {
  it.effect("lists workspace projects", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const projects = yield* TrevizeApi.listProjects(config, "ws_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () =>
              Response.json({
                projects: [
                  {
                    id: "proj_1",
                    workspaceId: "ws_1",
                    name: "Web",
                    description: null,
                    icon: null,
                    repositories: [{ repositoryId: "repo_1", folder: null }],
                    visibility: "workspace",
                    cloudEnvironmentId: "cenv_1",
                    createdByUserId: "usr_1",
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                    archivedAt: null,
                  },
                ],
              }),
          ]),
        ),
      );

      expect(projects).toHaveLength(1);
      expect(projects[0]?.id).toBe("proj_1");
      expect(calls[0]?.url).toBe("https://trevize.example.test/api/v1/projects?workspaceId=ws_1");
      expect(calls[0]?.authorization).toBe("Bearer tvz_test");
    }),
  );

  it.effect("creates a project from repositories and matches repositories to their project", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const project = {
        id: "proj_2",
        workspaceId: "ws_1",
        name: "acme/web",
        repositories: [{ repositoryId: "repo_1", folder: null, fullName: "acme/web" }],
        visibility: "workspace",
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      };
      const created = yield* TrevizeApi.createProject(config, {
        workspaceId: "ws_1",
        name: "acme/web",
        repositories: ["acme/web"],
        visibility: "workspace",
      }).pipe(Effect.provide(layerTrevizeHttp(calls, [() => Response.json(project)])));

      expect(created.id).toBe("proj_2");
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url).toBe("https://trevize.example.test/api/v1/projects");
      expect(JSON.parse(calls[0]?.body ?? "null")).toEqual({
        workspaceId: "ws_1",
        name: "acme/web",
        repositories: [{ repositoryId: "acme/web", folder: null }],
        visibility: "workspace",
      });

      const workspace = { id: "ws_1", name: "Acme", slug: "acme" };
      const other = { id: "ws_2", name: "Other", slug: "other" };
      const named = (
        id: string,
        names: ReadonlyArray<string>,
        archivedAt: string | null = null,
      ) => ({
        ...project,
        id,
        repositories: names.map((fullName) => ({ repositoryId: fullName, fullName })),
        archivedAt,
      });
      const projects = [
        named("archived", ["acme/web"], "2026-10-02T00:00:00.000Z"),
        named("pair", ["acme/web", "acme/api"]),
        // An older Trevize names no repositories, so its projects are never taken for a match.
        { ...project, id: "unnamed", repositories: [{ repositoryId: "repo_1" }] },
        named("proj_2", ["acme/web"]),
      ];
      expect(
        cloudProjectChoices([
          {
            workspace,
            repositories: [
              { id: 2, name: "web", fullName: "Acme/Web", private: true },
              { id: 1, name: "api", fullName: "acme/api", private: false },
            ],
            projects,
          },
          { workspace: other, repositories: null, projects: [] },
        ]),
      ).toEqual([
        {
          workspace,
          repositories: [
            { fullName: "acme/api", private: false, projectId: null },
            { fullName: "Acme/Web", private: true, projectId: "proj_2" },
          ],
        },
        { workspace: other, repositories: null },
      ]);
      // Several repositories make one project, whatever their order or case.
      expect(findCloudProject(projects, ["Acme/API", "acme/web"])?.id).toBe("pair");
      expect(findCloudProject(projects, ["acme/api"])).toBeNull();
      expect(cloudProjectName(["acme/web", " acme/api "])).toBe("acme/api, acme/web");
      // A Git remote names a repository in lower case; the project is named as GitHub spells it.
      expect(
        connectedRepositoryNames(["acme/web", "acme/gone"], [{ fullName: "Acme/Web" }]),
      ).toEqual(["Acme/Web", "acme/gone"]);
    }),
  );

  it("offers a project on a machine to the workspace that has its repository", () => {
    const acme = { id: "ws_1", name: "Acme", slug: "acme" };
    const other = { id: "ws_2", name: "Other", slug: "other" };
    const offer = (
      overrides: Partial<Parameters<typeof localProjectCloudOffer>[0]["sync"]> = {},
      cloudRepositoryKeys: ReadonlyArray<string> = [],
      canonicalKey = "github.com/acme/web",
    ) =>
      localProjectCloudOffer({
        sync: {
          signedIn: true,
          workspaces: [acme, other],
          spaceWorkspaceIds: ["ws_1", "ws_2"],
          connectedRepositories: new Map([
            ["ws_1", new Set<string>()],
            ["ws_2", new Set(["acme/web"])],
          ]),
          ...overrides,
        },
        settings: { baseUrl: "https://trevize.example.test", workspaceId: "ws_1" },
        repositoryIdentity: {
          canonicalKey,
          locator: { source: "git-remote", remoteName: "origin", remoteUrl: "x" },
        },
        cloudRepositoryKeys: new Set(cloudRepositoryKeys),
      });

    expect(offer()).toEqual({
      _tag: "Add",
      repository: "acme/web",
      workspaceId: "ws_2",
      workspaceName: "Other",
    });
    expect(offer({ spaceWorkspaceIds: ["ws_2"] })).toMatchObject({ workspaceName: null });
    // A workspace whose repositories could not be listed may be the one that has it.
    expect(offer({ connectedRepositories: new Map([["ws_1", new Set<string>()]]) })).toBeNull();
    expect(
      offer({
        connectedRepositories: new Map([
          ["ws_1", new Set<string>()],
          ["ws_2", new Set<string>()],
        ]),
      }),
    ).toEqual({
      _tag: "Connect",
      repository: "acme/web",
      connectUrl: "https://trevize.example.test/acme/settings/integrations/github",
    });
    // Nothing to offer: signed out, already a cloud project, or not on GitHub.
    expect(offer({ signedIn: false })).toBeNull();
    expect(offer({}, [cloudRepositoryKey("Acme/Web")])).toBeNull();
    expect(offer({}, [], "gitlab.com/acme/web")).toBeNull();
  });

  it.effect("starts a cloud thread, reads history, sends message, responds, and stops", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const layer = layerTrevizeHttp(calls, [
        () =>
          Response.json({
            id: "tvz_thr_1",
            environmentId: "env_1",
            workspaceId: "ws_1",
            projectId: "proj_1",
            runtimeThreadId: "rt_thr_1",
            title: "Ship feature",
            sourceKind: "api",
            status: "dispatching",
            createdAt: "2026-10-01T00:00:00.000Z",
          }),
        () =>
          Response.json({
            protocolVersion: 2,
            items: [{ sequence: 1, kind: "snapshot", item: { kind: "snapshot" } }],
          }),
        () =>
          Response.json({
            threadId: "rt_thr_1",
            messageId: "msg_1",
            commandId: "cmd_1",
          }),
        () =>
          Response.json({
            threadId: "rt_thr_1",
            requestId: "req_1",
            outcome: "resolved",
            requestKind: "approval",
          }),
        () =>
          Response.json({
            threadId: "rt_thr_1",
            interrupted: true,
            runId: "run_1",
          }),
      ]);

      const started = yield* TrevizeApi.startCloudThread(config, {
        workspaceId: "ws_1",
        projectId: "proj_1",
        prompt: "Build it",
        providerInstanceId: "claudeAgent",
        model: "claude-sonnet-4-6",
        title: "Ship feature",
      }).pipe(Effect.provide(layer));
      const history = yield* TrevizeApi.getThreadHistory(config, "tvz_thr_1", { after: 0 }).pipe(
        Effect.provide(layer),
      );
      const sent = yield* TrevizeApi.sendThreadMessageOnce(config, "tvz_thr_1", {
        prompt: "Follow up",
        mode: "steer",
        commandId: "cmd_1",
      }).pipe(Effect.provide(layer));
      const responded = yield* TrevizeApi.respondToThreadOnce(config, "tvz_thr_1", {
        interruptId: "req_1",
        status: "resolved",
        payload: { decision: "accept" },
        commandId: "cmd_2",
      }).pipe(Effect.provide(layer));
      const stopped = yield* TrevizeApi.stopThread(config, "tvz_thr_1").pipe(Effect.provide(layer));

      expect(started.runtimeThreadId).toBe("rt_thr_1");
      expect(history.protocolVersion).toBe(2);
      expect(history.items).toHaveLength(1);
      expect(sent.messageId).toBe("msg_1");
      expect(responded.outcome).toBe("resolved");
      expect(stopped.interrupted).toBe(true);
      expect(calls.map((c) => [c.method, c.url, c.body && JSON.parse(c.body)])).toEqual([
        [
          "POST",
          "https://trevize.example.test/api/v1/threads",
          {
            workspaceId: "ws_1",
            projectId: "proj_1",
            prompt: "Build it",
            providerInstanceId: "claudeAgent",
            model: "claude-sonnet-4-6",
            title: "Ship feature",
          },
        ],
        ["GET", "https://trevize.example.test/api/v1/threads/tvz_thr_1/history?after=0", null],
        [
          "POST",
          "https://trevize.example.test/api/v1/threads/tvz_thr_1/messages",
          { prompt: "Follow up", mode: "steer", commandId: "cmd_1" },
        ],
        [
          "POST",
          "https://trevize.example.test/api/v1/threads/tvz_thr_1/respond",
          {
            interruptId: "req_1",
            status: "resolved",
            payload: { decision: "accept" },
            commandId: "cmd_2",
          },
        ],
        ["POST", "https://trevize.example.test/api/v1/threads/tvz_thr_1/stop", null],
      ]);
    }),
  );

  it.effect("preserves retryAfterSeconds and wake phase on 409 conflict errors", () =>
    Effect.gen(function* () {
      const error = yield* TrevizeApi.sendThreadMessageOnce(config, "tvz_thr_1", {
        prompt: "Wake up",
        commandId: "cmd_1",
      }).pipe(
        Effect.provide(
          layerTrevizeHttp(
            [],
            [
              () =>
                Response.json(
                  {
                    message: "Environment is starting",
                    data: { retryAfterSeconds: 4, phase: "repositories", recovering: true },
                  },
                  { status: 409 },
                ),
            ],
          ),
        ),
        Effect.flip,
      );

      expect(error).toMatchObject({
        reason: "request",
        status: 409,
        retryAfterSeconds: 4,
        phase: "repositories",
        recovering: true,
      });
    }),
  );

  it.effect("lists cloud providers and falls back to empty list on 404", () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      const providers = yield* TrevizeApi.listCloudProviders(config, "ws_1").pipe(
        Effect.provide(
          layerTrevizeHttp(calls, [
            () =>
              Response.json({
                providers: [
                  {
                    providerInstanceId: "claudeAgent",
                    driver: "claudeAgent",
                    displayName: "Claude",
                    available: true,
                    reason: null,
                    defaultModel: "claude-sonnet-4-6",
                    models: null,
                  },
                ],
              }),
          ]),
        ),
      );
      expect(providers).toHaveLength(1);
      expect(calls[0]?.url).toBe(
        "https://trevize.example.test/api/v1/workspaces/ws_1/cloud-providers",
      );

      const fallback = yield* TrevizeApi.listCloudProviders(config, "ws_old").pipe(
        Effect.provide(layerTrevizeHttp([], [() => Response.json({}, { status: 404 })])),
      );
      expect(fallback).toEqual([]);
    }),
  );

  it.effect(
    "streams thread SSE events with bearer auth, Last-Event-ID, and heartbeat comments",
    () =>
      Effect.gen(function* () {
        const calls: Array<Call> = [];
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": ping\n\n"));
            controller.enqueue(
              encoder.encode(
                'id: 1\ndata: {"protocolVersion":2,"sequence":1,"kind":"snapshot","item":{"kind":"synchronized"}}\n\n',
              ),
            );
            controller.enqueue(encoder.encode('id: 2\ndata: {"protocolVersion":2,"sequence":2,'));
            controller.enqueue(
              encoder.encode('"kind":"event","item":{"kind":"synchronized"}}\n\n'),
            );
            controller.close();
          },
        });
        const frames = yield* TrevizeApi.streamThreadEvents(config, "tvz_thr_1", {
          lastEventId: 0,
        }).pipe(
          Stream.runCollect,
          Effect.provide(
            layerTrevizeHttp(calls, [
              () =>
                new Response(body, {
                  status: 200,
                  headers: { "content-type": "text/event-stream" },
                }),
            ]),
          ),
        );

        expect(calls[0]?.url).toBe("https://trevize.example.test/api/v1/threads/tvz_thr_1/events");
        expect(calls[0]?.authorization).toBe("Bearer tvz_test");
        expect(calls[0]?.lastEventId).toBe("0");
        expect(calls[0]?.headerNames).not.toContain("traceparent");
        expect(frames).toEqual([
          {
            protocolVersion: 2,
            sequence: 1,
            kind: "snapshot",
            item: { kind: "synchronized" },
          },
          {
            protocolVersion: 2,
            sequence: 2,
            kind: "event",
            item: { kind: "synchronized" },
          },
        ]);
      }),
  );
});

describe("ownCloudProjectOfRepository", () => {
  const identity = (canonicalKey: string) => ({
    canonicalKey,
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "x" },
  });
  const cloud = EnvironmentId.make("trevize-cloud");
  const laptop = EnvironmentId.make("env-laptop");

  it("finds the listed cloud project made of the repository alone", () => {
    const own = {
      id: "own",
      environmentId: cloud,
      repositoryIdentity: identity("github.com/acme/web"),
    };
    const projects = [
      { id: "local", environmentId: laptop, repositoryIdentity: identity("github.com/acme/web") },
      {
        id: "multi",
        environmentId: cloud,
        repositoryIdentity: identity("github.com/acme/web"),
        trackedFolders: [{}],
      },
      {
        id: "archived",
        environmentId: cloud,
        archivedAt: "2026-01-01T00:00:00.000Z",
        repositoryIdentity: identity("github.com/acme/web"),
      },
      {
        id: "session",
        environmentId: cloud,
        repositoryIdentity: identity("github.com/acme/web"),
        linkedProject: {},
      },
      own,
    ];
    expect(ownCloudProjectOfRepository(identity("github.com/Acme/Web"), projects)).toBe(own);
    expect(ownCloudProjectOfRepository(identity("github.com/acme/api"), projects)).toBeNull();
    expect(ownCloudProjectOfRepository(null, projects)).toBeNull();
    expect(
      ownCloudProjectOfRepository(identity("github.com/acme/web"), projects.slice(0, 4)),
    ).toBeNull();
  });
});
