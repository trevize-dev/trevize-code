import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_MODEL,
  DEFAULT_RUNTIME_MODE,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as ConnectionDriver from "../connection/driver.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  type PreparedConnection,
} from "../connection/model.ts";
import { connectionRoutes } from "../connection/routes.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import * as PullRequestDiffLoader from "../state/pullRequestDiffHttp.ts";
import * as ShellSnapshotLoader from "../state/shellSnapshotHttp.ts";
import * as ThreadSnapshotLoader from "../state/threadSnapshotHttp.ts";
import type { TrevizeApiConfig } from "./api.ts";
import {
  decorateBoundedThreadSnapshotLoaderForTrevizeCloud,
  decorateConnectionDriverForTrevizeCloud,
  decoratePullRequestDiffLoaderForTrevizeCloud,
  decorateShellSnapshotLoaderForTrevizeCloud,
} from "./cloudDriver.ts";
import {
  TREVIZE_CLOUD_CONNECTION_ID,
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
  cloudProjectWorkspaceRoot,
} from "./cloudProjection.ts";
import { TrevizeWorkspaceId } from "./refs.ts";
import {
  PULL_REQUEST_WS_METHODS,
  isRetryablePullRequestTransportError,
  makeTrevizeCloudSession,
  trevizeProjectName,
} from "./cloudSession.ts";
import { messageIdForCommand } from "./messageIds.ts";

const config: TrevizeApiConfig = {
  baseUrl: "https://trevize.example.test",
  apiKey: "tvz_test_key",
};

interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly lastEventId: string | null;
  readonly body: unknown;
}

function layerFakeHttp(calls: Array<RecordedCall>, handler: (req: RecordedCall) => Response) {
  return layerRemoteHttpClient((input, init = {}) => {
    const headers = new Headers(init.headers);
    const rawBody =
      init.body instanceof Uint8Array
        ? new TextDecoder().decode(init.body)
        : init.body == null
          ? null
          : String(init.body);
    let parsedBody: unknown = rawBody;
    if (typeof rawBody === "string" && rawBody.length > 0) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    const call: RecordedCall = {
      method: init.method ?? "GET",
      url: String(input),
      authorization: headers.get("authorization"),
      lastEventId: headers.get("last-event-id"),
      body: parsedBody,
    };
    calls.push(call);
    return Promise.resolve(handler(call));
  });
}

function readBodyRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    out[key] = value;
  }
  return out;
}

function sampleSnapshotJson(sandboxProjectId: string) {
  const now = "2026-10-01T00:00:00.000Z";
  return {
    kind: "snapshot",
    snapshotSequence: 3,
    projection: {
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: "rt_thr_1",
        projectId: sandboxProjectId,
        title: "Cloud thread",
        providerInstanceId: "codex",
        modelSelection: { instanceId: "codex", model: DEFAULT_MODEL },
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: "rt_thr_1",
        },
        forkedFrom: null,
        activeProviderThreadId: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
        lastVisitedAt: null,
      },
      runs: [],
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      providerThreads: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      plans: [],
      turnItems: [],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      contextTransfers: [],
      visibleTurnItems: [],
      updatedAt: now,
    },
  };
}

describe("makeTrevizeCloudSession", () => {
  it.effect(
    "keeps connection-wide providers empty and resolves per-project providers on demand via server.refreshProviders",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const calls: Array<RecordedCall> = [];
          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({
                items: [
                  { id: "ws_1", name: "Acme", slug: "acme" },
                  { id: "ws_2", name: "Beta", slug: "beta" },
                ],
              });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_1")) {
              return Response.json({
                projects: [
                  {
                    id: "proj_1",
                    workspaceId: "ws_1",
                    name: "Acme App",
                    repositories: [],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_2")) {
              return Response.json({
                projects: [
                  {
                    id: "proj_2",
                    workspaceId: "ws_2",
                    name: "Beta App",
                    repositories: [],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.endsWith("/workspaces/ws_1/cloud-providers")) {
              return Response.json({
                providers: [
                  {
                    providerInstanceId: "claudeAgent",
                    driver: "claudeAgent",
                    displayName: "Claude",
                    available: true,
                    reason: null,
                    defaultModel: "claude-sonnet-4-6",
                    models: [{ id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" }],
                  },
                ],
              });
            }
            if (req.url.endsWith("/workspaces/ws_2/cloud-providers")) {
              return Response.json({}, { status: 404 });
            }
            return Response.json({}, { status: 404 });
          });

          const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
          const initial = yield* session.initialConfig;

          expect(initial.environment.environmentId).toBe(TREVIZE_CLOUD_ENVIRONMENT_ID);
          expect(initial.environment.platform.machine).toBe("cloud");
          expect(initial.environment.capabilities.providerWorkspaceSnapshotsOnDemand).toBe(true);
          expect(initial.threadSnapshotPagination).toBe(true);
          // Connection-wide config never merges providers across workspaces.
          expect(initial.providers).toEqual([]);

          const connectionWide = yield* session.client[WS_METHODS.serverRefreshProviders]({});
          expect(connectionWide.providers).toEqual([]);

          const acmeProviders = yield* session.client[WS_METHODS.serverRefreshProviders]({
            cwd: cloudProjectWorkspaceRoot("proj_1"),
          });
          expect(acmeProviders.providers).toHaveLength(1);
          expect(acmeProviders.providers[0]?.instanceId).toBe("claudeAgent");
          expect(acmeProviders.providers[0]?.auth.workspaceId).toBe("ws_1");

          const betaProviders = yield* session.client[WS_METHODS.serverRefreshProviders]({
            cwd: cloudProjectWorkspaceRoot("proj_2"),
          });
          expect(betaProviders.providers).toEqual([]);

          const firstConfigEvent = yield* session
            .subscribeServerConfig()
            .pipe(Stream.take(1), Stream.runCollect);
          expect(firstConfigEvent[0]?.type).toBe("snapshot");
        }),
      ),
  );

  it.effect(
    "polls all workspaces for shell snapshot and streams thread SSE with projectId rewrite",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const calls: Array<RecordedCall> = [];
          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({
                items: [{ id: "ws_1", name: "Acme", slug: "acme" }],
              });
            }
            if (req.url.includes("/cloud-providers")) {
              return Response.json({ providers: [] });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_1")) {
              return Response.json({
                projects: [
                  {
                    id: "proj_1",
                    workspaceId: "ws_1",
                    name: "Trevize",
                    repositories: [{ repositoryId: "101", folder: null }],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.includes("/workspaces/ws_1/repositories")) {
              return Response.json({
                items: [
                  { id: 101, name: "trevize", fullName: "trevize-dev/trevize", private: true },
                ],
              });
            }
            if (req.url.includes("/api/v1/threads?workspaceId=ws_1&spaceId=none")) {
              return Response.json({
                threads: [
                  {
                    id: "tvz_thr_1",
                    environmentId: "env_1",
                    workspaceId: "ws_1",
                    projectId: "proj_1",
                    runtimeThreadId: "rt_thr_1",
                    title: "Cloud task",
                    sourceKind: "manual",
                    status: "idle",
                    createdAt: "2026-10-01T00:00:00.000Z",
                  },
                  {
                    id: "tvz_thr_legacy",
                    environmentId: "env_1",
                    workspaceId: "ws_1",
                    projectId: null,
                    runtimeThreadId: "rt_thr_legacy",
                    title: "Legacy",
                    sourceKind: "manual",
                    createdAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.endsWith("/api/v1/threads/tvz_thr_1/events")) {
              const payload = JSON.stringify({
                protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
                sequence: 3,
                kind: "snapshot",
                item: sampleSnapshotJson("sandbox_internal_proj"),
              });
              return new Response(`id: 3\ndata: ${payload}\n\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            return Response.json({}, { status: 404 });
          });

          const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));

          const shellItems = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell](
            {},
          ).pipe(Stream.take(2), Stream.runCollect);
          expect(shellItems[0]?.kind).toBe("snapshot");
          expect(shellItems[1]?.kind).toBe("synchronized");
          if (shellItems[0]?.kind === "snapshot") {
            expect(shellItems[0].snapshot.projects).toHaveLength(1);
            expect(shellItems[0].snapshot.projects[0]?.repositoryIdentity?.canonicalKey).toBe(
              "github.com/trevize-dev/trevize",
            );
            expect(shellItems[0].snapshot.threads).toHaveLength(1);
            expect(shellItems[0].snapshot.threads[0]?.id).toBe("rt_thr_1");
          }

          const threadItems = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
            threadId: ThreadId.make("rt_thr_1"),
            afterSequence: 2,
          }).pipe(Stream.take(1), Stream.runCollect);

          expect(threadItems).toHaveLength(1);
          expect(threadItems[0]?.kind).toBe("snapshot");
          if (threadItems[0]?.kind === "snapshot") {
            expect(threadItems[0].projection.thread.projectId).toBe("proj_1");
          }

          const sseCall = calls.find((c) => c.url.endsWith("/threads/tvz_thr_1/events"));
          expect(sseCall?.lastEventId).toBe("2");
          expect(calls.some((c) => c.url.includes("/wake"))).toBe(false);
        }),
      ),
  );

  it.effect(
    "reopens the thread event stream after the server ends it, resuming after the last sequence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const calls: Array<RecordedCall> = [];
          let opened = 0;
          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [{ id: "ws_1", name: "Acme", slug: "acme" }] });
            }
            if (req.url.includes("/cloud-providers")) {
              return Response.json({ providers: [] });
            }
            if (req.url.endsWith("/api/v1/threads/rt_thr_1/events")) {
              opened += 1;
              const sequence = 2 + opened;
              const payload = JSON.stringify({
                protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
                sequence,
                kind: "snapshot",
                item: sampleSnapshotJson("sandbox_internal_proj"),
              });
              // Each response carries one frame and then ends, like an SSE
              // connection the server closes.
              return new Response(`id: ${sequence}\ndata: ${payload}\n\n`, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            return Response.json({}, { status: 404 });
          });

          const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
          const fiber = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
            threadId: ThreadId.make("rt_thr_1"),
            afterSequence: 2,
          }).pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
          yield* TestClock.adjust("0 millis");
          yield* TestClock.adjust("1 second");
          const items = yield* Fiber.join(fiber);

          expect(items).toHaveLength(2);
          const sseCalls = calls.filter((c) => c.url.endsWith("/threads/rt_thr_1/events"));
          expect(sseCalls.map((c) => c.lastEventId)).toEqual(["2", "3"]);
        }),
      ),
  );

  it.effect("retries message.dispatch on 409 with same commandId and exposes wake progress", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        let messageAttempts = 0;
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) {
            return Response.json({ items: [{ id: "ws_1", name: "Acme", slug: "acme" }] });
          }
          if (req.url.includes("/cloud-providers")) {
            return Response.json({ providers: [] });
          }
          if (req.url.endsWith("/api/v1/threads/rt_thr_1/messages")) {
            messageAttempts += 1;
            if (messageAttempts < 3) {
              return Response.json(
                {
                  message: "Sandbox is waking",
                  data: {
                    retryAfterSeconds: 5,
                    phase: messageAttempts === 1 ? "sandbox" : "runtime",
                    recovering: false,
                  },
                },
                { status: 409 },
              );
            }
            return Response.json({
              threadId: "rt_thr_1",
              messageId: "msg_1",
              commandId: "cmd_same",
            });
          }
          return Response.json({}, { status: 404 });
        });

        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");
        const commandId = CommandId.make("cmd_same");

        const fiber = yield* session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId,
          threadId,
          messageId: MessageId.make("msg_1"),
          text: "Hello cloud",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: RunId.make("run_1") },
        }).pipe(Effect.forkChild);

        yield* TestClock.adjust("0 millis");
        const progress1 = (yield* SubscriptionRef.get(session.wakeProgress)).get(threadId);
        expect(progress1).toMatchObject({
          threadId,
          status: "starting",
          phase: "sandbox",
          retryAfterSeconds: 5,
        });

        // A 5s retry hint is capped at 2s so waking threads deliver promptly once ready.
        yield* TestClock.adjust("2 seconds");
        const progress2 = (yield* SubscriptionRef.get(session.wakeProgress)).get(threadId);
        expect(progress2?.phase).toBe("runtime");

        yield* TestClock.adjust("2 seconds");
        const result = yield* Fiber.join(fiber);
        expect(result.sequence).toBeGreaterThan(0);

        // Wake progress clears after the command succeeds.
        expect((yield* SubscriptionRef.get(session.wakeProgress)).get(threadId)).toBeUndefined();

        const messageCalls = calls.filter((c) => c.url.endsWith("/threads/rt_thr_1/messages"));
        expect(messageCalls).toHaveLength(3);
        for (const call of messageCalls) {
          expect(call.body).toEqual({
            prompt: "Hello cloud",
            mode: "steer",
            commandId: "cmd_same",
          });
        }
      }),
    ),
  );

  it.effect(
    "rejects attachments, handles respond/stop, and creates threads via POST /threads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const calls: Array<RecordedCall> = [];
          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [{ id: "ws_1", name: "Acme", slug: "acme" }] });
            }
            if (req.url.includes("/cloud-providers")) {
              return Response.json({ providers: [] });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_1")) {
              return Response.json({
                projects: [
                  {
                    id: "proj_1",
                    workspaceId: "ws_1",
                    name: "Trevize",
                    repositories: [],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.endsWith("/api/v1/threads") && req.method === "POST") {
              return Response.json({
                id: "tvz_thr_new",
                environmentId: "env_new",
                workspaceId: "ws_1",
                projectId: "proj_1",
                runtimeThreadId: "rt_thr_new",
                title: "New cloud task",
                sourceKind: "api",
                status: "dispatching",
                createdAt: "2026-10-01T00:00:00.000Z",
              });
            }
            if (req.url.endsWith("/api/v1/threads/tvz_thr_new/respond")) {
              return Response.json({
                threadId: "rt_thr_new",
                requestId: "req_1",
                outcome: "resolved",
              });
            }
            if (req.url.endsWith("/api/v1/threads/tvz_thr_new/stop")) {
              return Response.json({
                threadId: "rt_thr_new",
                interrupted: true,
              });
            }
            return Response.json({}, { status: 404 });
          });

          const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));

          // Rejects attachments cleanly.
          const attachmentExit = yield* Effect.exit(
            session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("cmd_att"),
              threadId: ThreadId.make("rt_thr_1"),
              messageId: MessageId.make("msg_att"),
              text: "See image",
              attachments: [
                {
                  type: "image",
                  id: "att_1",
                  name: "shot.png",
                  mimeType: "image/png",
                  sizeBytes: 123,
                },
              ],
              dispatchMode: { type: "start_immediately" },
            }),
          );
          expect(Exit.isFailure(attachmentExit)).toBe(true);

          // launchThread calls POST /api/v1/threads and indexes the returned runtimeThreadId.
          const launched = yield* session.client[ORCHESTRATION_V2_WS_METHODS.launchThread]({
            commandId: CommandId.make("cmd_launch"),
            projectId: ProjectId.make("proj_1"),
            title: TrimmedNonEmptyString.make("New cloud task"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: TrimmedNonEmptyString.make(DEFAULT_MODEL),
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: {
              text: "Ship it",
              attachments: [],
            },
          });
          expect(launched.threadId).toBe("rt_thr_new");
          expect(launched.projection.thread.projectId).toBe("proj_1");

          // runtime-request.respond uses the indexed trevizeThreadId.
          yield* session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "runtime-request.respond",
            commandId: CommandId.make("cmd_resp"),
            threadId: ThreadId.make("rt_thr_new"),
            requestId: RuntimeRequestId.make("req_1"),
            decision: "accept",
          });

          // run.interrupt calls POST /threads/{id}/stop.
          yield* session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: "run.interrupt",
            commandId: CommandId.make("cmd_stop"),
            threadId: ThreadId.make("rt_thr_new"),
            runId: RunId.make("run_1"),
          });

          expect(calls.some((c) => c.url.endsWith("/threads/tvz_thr_new/respond"))).toBe(true);
          expect(calls.some((c) => c.url.endsWith("/threads/tvz_thr_new/stop"))).toBe(true);
        }),
      ),
  );

  it.effect("renames a Trevize project through projects.mutate and refuses other changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) return Response.json({ items: [] });
          if (req.method === "PATCH" && req.url.endsWith("/api/v1/projects/prj_1")) {
            return Response.json({
              id: "prj_1",
              workspaceId: "ws_1",
              name: "Renamed",
              repositories: [{ repositoryId: "repo_1", folder: null, fullName: "acme/web" }],
              createdAt: "2026-10-01T00:00:00.000Z",
              updatedAt: "2026-10-02T00:00:00.000Z",
            });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));

        const project = yield* session.client[WS_METHODS.projectsMutate]({
          type: "project.update",
          commandId: CommandId.make("cmd_rename"),
          projectId: ProjectId.make("prj_1"),
          title: TrimmedNonEmptyString.make("Renamed"),
        });
        expect(project.title).toBe("Renamed");
        expect(project.deletedAt).toBeNull();
        const patch = calls.find((call) => call.method === "PATCH");
        expect(patch?.body).toEqual({ name: "Renamed" });

        const iconExit = yield* Effect.exit(
          session.client[WS_METHODS.projectsMutate]({
            type: "project.update",
            commandId: CommandId.make("cmd_icon"),
            projectId: ProjectId.make("prj_1"),
            faviconPath: TrimmedNonEmptyString.make("icon.png"),
          }),
        );
        expect(Exit.isFailure(iconExit)).toBe(true);
        expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
      }),
    ),
  );

  it.effect("stores thread triage in Trevize as this user's state", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) return Response.json({ items: [] });
          if (req.method === "PATCH" && req.url.endsWith("/threads/rt_thr_1/user-state")) {
            return Response.json({
              pinnedAt: null,
              settledOverride: null,
              settledAt: null,
              unsettledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              lastVisitedAt: null,
              ...(typeof req.body === "object" ? req.body : {}),
            });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");
        const dispatch = session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];

        yield* dispatch({ type: "thread.pin", commandId: CommandId.make("c1"), threadId });
        yield* dispatch({ type: "thread.unpin", commandId: CommandId.make("c2"), threadId });
        yield* dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("c3"),
          threadId,
          snoozedUntil: "2026-12-11T09:00:00.000Z",
        });
        yield* dispatch({
          type: "thread.visit",
          commandId: CommandId.make("c4"),
          threadId,
          visitedAt: "2026-12-10T10:00:00.000Z",
        });
        yield* dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make("c5"),
          threadId,
          reason: "user",
          restoreUnsettledAt: "2026-12-01T00:00:00.000Z",
        });

        const bodies = calls.filter((call) => call.method === "PATCH").map((call) => call.body);
        expect(bodies).toHaveLength(5);
        expect(bodies[0]).toMatchObject({ pinnedAt: expect.any(String) });
        expect(bodies[1]).toEqual({ pinnedAt: null });
        expect(bodies[2]).toMatchObject({ snoozedUntil: "2026-12-11T09:00:00.000Z" });
        expect(bodies[3]).toEqual({ lastVisitedAt: "2026-12-10T10:00:00.000Z" });
        expect(bodies[4]).toEqual({
          settledOverride: "active",
          settledAt: null,
          unsettledAt: "2026-12-01T00:00:00.000Z",
        });
      }),
    ),
  );

  it.effect("keeps a triage change when a shell poll returns the older state", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) {
            return Response.json({ items: [{ id: "ws_1", name: "Acme", slug: "acme" }] });
          }
          if (req.url.includes("/cloud-providers")) return Response.json({ providers: [] });
          if (req.url.includes("/api/v1/projects?workspaceId=ws_1")) {
            return Response.json({
              projects: [
                {
                  id: "proj_1",
                  workspaceId: "ws_1",
                  name: "Trevize",
                  repositories: [],
                  createdAt: "2026-10-01T00:00:00.000Z",
                  updatedAt: "2026-10-01T00:00:00.000Z",
                },
              ],
            });
          }
          if (req.url.includes("/workspaces/ws_1/repositories")) {
            return Response.json({ items: [] });
          }
          if (req.url.includes("/api/v1/threads?workspaceId=ws_1&spaceId=none")) {
            // The server has not caught up with the settle yet.
            return Response.json({
              threads: [
                {
                  id: "tvz_thr_1",
                  environmentId: "env_1",
                  workspaceId: "ws_1",
                  projectId: "proj_1",
                  runtimeThreadId: "rt_thr_1",
                  title: "Cloud task",
                  sourceKind: "manual",
                  status: "idle",
                  createdAt: "2026-10-01T00:00:00.000Z",
                },
              ],
            });
          }
          if (req.method === "PATCH" && req.url.endsWith("/threads/rt_thr_1/user-state")) {
            return Response.json({
              pinnedAt: null,
              settledOverride: "settled",
              settledAt: "2026-12-10T10:00:00.000Z",
              unsettledAt: null,
              snoozedUntil: null,
              snoozedAt: null,
              lastVisitedAt: null,
            });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");

        yield* session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "thread.settle",
          commandId: CommandId.make("c1"),
          threadId,
        });

        const shellThread = Effect.gen(function* () {
          const items = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          const first = items[0];
          return first?.kind === "snapshot"
            ? first.snapshot.threads.find((thread) => thread.id === threadId)
            : undefined;
        });

        // A poll that started before the save finished keeps the saved state.
        const racing = yield* shellThread;
        expect(racing?.settledOverride).toBe("settled");

        // Later polls trust the server again.
        yield* TestClock.adjust("1 second");
        const later = yield* shellThread;
        expect(later?.settledOverride ?? null).toBeNull();
      }),
    ),
  );

  it.effect("shows a sent message under the composer's message id", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const commandId = CommandId.make("6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7");
        const sandboxMessageId = messageIdForCommand(commandId);
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) return Response.json({ items: [] });
          if (req.url.endsWith("/api/v1/threads/rt_thr_1/messages")) {
            return Response.json({ threadId: "rt_thr_1", messageId: sandboxMessageId, commandId });
          }
          if (req.url.endsWith("/api/v1/threads/rt_thr_1/events")) {
            // Any field holding the sandbox's id is mapped; the title stands in for a message.
            const snapshot = sampleSnapshotJson("sandbox_internal_proj");
            const payload = JSON.stringify({
              protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
              sequence: 3,
              kind: "snapshot",
              item: {
                ...snapshot,
                projection: {
                  ...snapshot.projection,
                  thread: { ...snapshot.projection.thread, title: sandboxMessageId },
                },
              },
            });
            return new Response(`id: 3\ndata: ${payload}\n\n`, {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");

        yield* session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId,
          threadId,
          messageId: MessageId.make("msg_composer"),
          text: "test",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        });

        const items = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
          threadId,
        }).pipe(Stream.take(1), Stream.runCollect);
        const first = items[0];
        expect(first?.kind).toBe("snapshot");
        if (first?.kind === "snapshot") {
          expect(first.projection.thread.title).toBe("msg_composer");
        }
      }),
    ),
  );

  it.effect("sends a model or permission change with the thread's next message only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) return Response.json({ items: [] });
          if (req.url.endsWith("/api/v1/threads/rt_thr_1/messages")) {
            return Response.json({ threadId: "rt_thr_1", messageId: "m", commandId: "c" });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");
        const dispatch = session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
        const modelSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.5",
        };

        yield* dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make("c1"),
          threadId,
          modelSelection,
        });
        yield* dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make("c2"),
          threadId,
          runtimeMode: "approval-required",
        });
        const send = (text: string) =>
          dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`cmd_${text}`),
            threadId,
            messageId: MessageId.make(`msg_${text}`),
            text,
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
        yield* send("first");
        yield* send("second");

        const messages = calls.filter((call) => call.url.endsWith("/threads/rt_thr_1/messages"));
        expect(messages[0]?.body).toMatchObject({
          prompt: "first",
          modelSelection,
          runtimeMode: "approval-required",
        });
        expect(messages[1]?.body).toEqual({ prompt: "second", commandId: "cmd_second" });
      }),
    ),
  );

  it.effect("renames and deletes threads through Trevize", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const calls: Array<RecordedCall> = [];
        const http = layerFakeHttp(calls, (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) return Response.json({ items: [] });
          if (req.method === "PATCH" && req.url.endsWith("/api/v1/threads/rt_thr_1")) {
            return Response.json({ threadId: "rt_thr_1", title: "New title" });
          }
          if (req.method === "DELETE" && req.url.endsWith("/api/v1/threads/rt_thr_1")) {
            return Response.json({ threadId: "rt_thr_1", deleted: true });
          }
          return Response.json({}, { status: 404 });
        });
        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));
        const threadId = ThreadId.make("rt_thr_1");
        const dispatch = session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];

        yield* dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("c1"),
          threadId,
          title: TrimmedNonEmptyString.make("New title"),
        });
        const branchExit = yield* Effect.exit(
          dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("c2"),
            threadId,
            branch: "feature",
          }),
        );
        expect(Exit.isFailure(branchExit)).toBe(true);

        yield* dispatch({
          type: "provider-session.detach",
          commandId: CommandId.make("c3"),
          threadId,
          providerSessionId: ProviderSessionId.make("ps_1"),
        });
        yield* dispatch({ type: "thread.delete", commandId: CommandId.make("c4"), threadId });

        expect(calls.filter((call) => call.method !== "GET")).toMatchObject([
          { method: "PATCH", body: { title: "New title" } },
          { method: "DELETE" },
        ]);
      }),
    ),
  );

  it("maps an edited title back to the Trevize name, dropping a clash suffix", () => {
    const known = { name: "web", title: "web (Acme)" };
    expect(trevizeProjectName("web (Acme)", known)).toBe("web");
    expect(trevizeProjectName("site (Acme)", known)).toBe("site");
    expect(trevizeProjectName(" site ", { name: "web", title: "web" })).toBe("site");
  });

  it.effect("fails unsupported unary and streaming RPC methods cleanly instead of hanging", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const http = layerFakeHttp([], (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) {
            return Response.json({ items: [] });
          }
          return Response.json({}, { status: 404 });
        });

        const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));

        const unaryExit = yield* Effect.exit(
          session.client[WS_METHODS.terminalOpen]({
            threadId: ThreadId.make("rt_1"),
            terminalId: "term_1",
            cwd: "/trevize",
          }),
        );
        expect(Exit.isFailure(unaryExit)).toBe(true);

        const streamExit = yield* Effect.exit(
          session.client[WS_METHODS.subscribeTerminalMetadata]({}).pipe(Stream.runCollect),
        );
        expect(Exit.isFailure(streamExit)).toBe(true);
      }),
    ),
  );
});

describe("cloudDriver decorators", () => {
  it.effect("intercepts trevize-cloud connect/preflight/checkHost and snapshot loaders", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let baseConnectCalls = 0;
        const baseDriver = ConnectionDriver.ConnectionDriver.of({
          connect: () => {
            baseConnectCalls += 1;
            return Effect.die("unexpected base connect");
          },
          preflight: () => Effect.succeed("silent" as const),
          checkHost: () => Effect.succeed("silent" as const),
        });

        const storeMap = new Map<string, BearerConnectionCredential>([
          ["trevize:api-key", new BearerConnectionCredential({ token: "tvz_secret" })],
        ]);
        const credentialStore = ConnectionCredentialStore.ConnectionCredentialStore.of({
          get: (id) => Effect.succeed(Option.fromNullishOr(storeMap.get(id))),
          put: (id, cred) =>
            Effect.sync(() => {
              if (cred._tag === "BearerConnectionCredential") storeMap.set(id, cred);
            }),
          remove: (id) =>
            Effect.sync(() => {
              storeMap.delete(id);
            }),
        });

        const http = layerFakeHttp([], (req) => {
          if (req.url.endsWith("/api/v1/workspaces")) {
            return Response.json({ items: [] });
          }
          return Response.json({}, { status: 404 });
        });

        const driver = yield* decorateConnectionDriverForTrevizeCloud(baseDriver).pipe(
          Effect.provide(http),
          Effect.provideService(
            ConnectionCredentialStore.ConnectionCredentialStore,
            credentialStore,
          ),
        );

        const target = new BearerConnectionTarget({
          environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
          label: TREVIZE_CLOUD_LABEL,
          connectionId: TREVIZE_CLOUD_CONNECTION_ID,
        });
        const profile = new BearerConnectionProfile({
          connectionId: TREVIZE_CLOUD_CONNECTION_ID,
          environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
          label: TREVIZE_CLOUD_LABEL,
          httpBaseUrl: "https://trevize.example.test",
          wsBaseUrl: "wss://trevize.example.test",
        });
        const entry: ConnectionCatalogEntry = {
          target,
          profile: Option.some(profile),
          enabled: true,
        };

        expect(yield* driver.preflight(entry, connectionRoutes(entry)[0]!)).toBe("ready");

        const stages: Array<string> = [];
        const lease = yield* driver.connect(entry, (progress) =>
          Effect.sync(() => {
            stages.push(progress.stage);
          }),
        );
        expect(baseConnectCalls).toBe(0);
        expect(stages).toEqual(["preparing", "opening", "synchronizing"]);
        expect(lease.prepared.environmentId).toBe(TREVIZE_CLOUD_ENVIRONMENT_ID);
        expect(yield* driver.checkHost(lease.prepared)).toBe("answered");

        const shellLoader = decorateShellSnapshotLoaderForTrevizeCloud(
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () => Effect.die("should not call base shell loader for trevize-cloud"),
          }),
        );
        expect(Option.isNone(yield* shellLoader.load(lease.prepared))).toBe(true);

        const threadLoader = decorateBoundedThreadSnapshotLoaderForTrevizeCloud(
          ThreadSnapshotLoader.ThreadSnapshotLoader.of({
            load: () => Effect.die("should not call base thread loader for trevize-cloud"),
          }),
        );
        const threadLoadResult = yield* threadLoader.load(lease.prepared, ThreadId.make("rt_1"));
        expect(threadLoadResult._tag).toBe("unavailable");

        // Non-cloud environment passes through to base snapshot loader.
        const otherPrepared: PreparedConnection = {
          ...lease.prepared,
          environmentId: EnvironmentId.make("local-1"),
        };
        const passThroughShell = decorateShellSnapshotLoaderForTrevizeCloud(
          ShellSnapshotLoader.ShellSnapshotLoader.of({
            load: () =>
              Effect.succeedSome<ShellSnapshotLoader.ShellHttpAnswer>({ resumable: true }),
          }),
        );
        expect(Option.isSome(yield* passThroughShell.load(otherPrepared))).toBe(true);
      }),
    ),
  );

  it.effect(
    "routes pullRequests.* unary and stream RPCs to the cloud server and reconnects after failure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const calls: Array<RecordedCall> = [];
          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [] });
            }
            return Response.json({}, { status: 404 });
          });

          const connectInputs: Array<{ httpBaseUrl: string; wsBaseUrl: string; token: string }> =
            [];
          let closedScopes = 0;
          let failNextList = false;

          const makeFakePrClient = (connectionIndex: number): WsRpcProtocolClient =>
            new Proxy(
              {
                [WS_METHODS.pullRequestsList]: () =>
                  failNextList
                    ? Effect.fail(
                        new RpcClientError.RpcClientError({
                          reason: new RpcClientError.RpcClientDefect({
                            message: "socket dropped",
                            cause: undefined,
                          }),
                        }),
                      )
                    : Effect.succeed({
                        viewers: { "github.com": `conn-${connectionIndex}` },
                        entries: [],
                        providers: [],
                        errors: [],
                        truncated: false,
                      }),
                [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
                  Stream.make({ revision: connectionIndex }),
              },
              {
                get(target, prop) {
                  if (typeof prop === "string" && Object.hasOwn(target, prop)) {
                    return Reflect.get(target, prop);
                  }
                  return undefined;
                },
              },
            ) as unknown as WsRpcProtocolClient;

          const session = yield* makeTrevizeCloudSession({
            config,
            cloudServerUrl: "https://cloud-pr.trevize.example.test///",
            makePullRequestRpcClient: (input) =>
              Effect.gen(function* () {
                connectInputs.push(input);
                const idx = connectInputs.length;
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    closedScopes += 1;
                  }),
                );
                return makeFakePrClient(idx);
              }),
          }).pipe(Effect.provide(http));

          const initialConfig = yield* session.initialConfig;
          expect(initialConfig.environment.capabilities.pullRequests).toBe(true);
          expect(initialConfig.environment.capabilities.pullRequestChecks).toBe(true);

          expect(PULL_REQUEST_WS_METHODS.has(WS_METHODS.pullRequestsList)).toBe(true);
          expect(PULL_REQUEST_WS_METHODS.has(WS_METHODS.pullRequestsSubscribeRefreshes)).toBe(true);
          expect(PULL_REQUEST_WS_METHODS.has(WS_METHODS.serverGetConfig)).toBe(false);

          // Lazy: not connected until the first pullRequests.* call.
          expect(connectInputs).toHaveLength(0);

          // Unary pullRequests.* call connects lazily and reuses the client.
          const first = yield* session.client[WS_METHODS.pullRequestsList]({ state: "open" });
          expect(first.viewers["github.com"]).toBe("conn-1");
          expect(connectInputs).toEqual([
            {
              httpBaseUrl: "https://cloud-pr.trevize.example.test",
              wsBaseUrl: "wss://cloud-pr.trevize.example.test",
              token: "tvz_test_key",
            },
          ]);

          // Stream pullRequests.* call reuses the same active connection.
          const refreshes = yield* session.client[WS_METHODS.pullRequestsSubscribeRefreshes](
            {},
          ).pipe(Stream.take(1), Stream.runCollect);
          expect(Array.from(refreshes)).toEqual([{ revision: 1 }]);
          expect(connectInputs).toHaveLength(1);

          // Non-PR methods stay on the Trevize adapter.
          const cfg = yield* session.client[WS_METHODS.serverGetConfig]({});
          expect(cfg.environment.environmentId).toBe(TREVIZE_CLOUD_ENVIRONMENT_ID);

          // Single transient transport RpcClientError closes the stale client and retries once automatically.
          failNextList = true;
          const recoverFiber = yield* Effect.forkChild(
            session.client[WS_METHODS.pullRequestsList]({ state: "open" }),
          );
          yield* TestClock.adjust("1 millis");
          expect(closedScopes).toBe(1);
          failNextList = false;
          yield* TestClock.adjust("150 millis");
          const recovered = yield* Fiber.join(recoverFiber);
          expect(recovered.viewers["github.com"]).toBe("conn-2");
          expect(connectInputs).toHaveLength(2);

          // Persistent transport RpcClientError fails after retrying once and closes the stale scope.
          failNextList = true;
          const failFiber = yield* Effect.forkChild(
            Effect.exit(session.client[WS_METHODS.pullRequestsList]({ state: "open" })),
          );
          yield* TestClock.adjust("200 millis");
          const failedExit = yield* Fiber.join(failFiber);
          expect(Exit.isFailure(failedExit)).toBe(true);
          expect(closedScopes).toBe(3);
          expect(connectInputs).toHaveLength(3);
        }),
      ),
  );

  it.effect(
    "reconnects routed pullRequests.subscribeRefreshes stream after a transport RpcClientError",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const http = layerFakeHttp([], (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [] });
            }
            return Response.json({}, { status: 404 });
          });

          let connectCount = 0;
          let closedScopes = 0;

          const makeFakePrClient = (connectionIndex: number): WsRpcProtocolClient =>
            new Proxy(
              {
                [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
                  connectionIndex === 1
                    ? Stream.concat(
                        Stream.make({ revision: 1 }),
                        Stream.fail(
                          new RpcClientError.RpcClientError({
                            reason: new RpcClientError.RpcClientDefect({
                              message: "socket closed",
                              cause: undefined,
                            }),
                          }),
                        ),
                      )
                    : Stream.make({ revision: 2 }),
              },
              {
                get(target, prop) {
                  if (typeof prop === "string" && Object.hasOwn(target, prop)) {
                    return Reflect.get(target, prop);
                  }
                  return undefined;
                },
              },
            ) as unknown as WsRpcProtocolClient;

          const session = yield* makeTrevizeCloudSession({
            config,
            cloudServerUrl: "https://cloud-pr.trevize.example.test",
            pullRequestStreamBackoffBaseMs: 250,
            makePullRequestRpcClient: () =>
              Effect.gen(function* () {
                connectCount += 1;
                const idx = connectCount;
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    closedScopes += 1;
                  }),
                );
                return makeFakePrClient(idx);
              }),
          }).pipe(Effect.provide(http));

          const streamFiber = yield* Effect.forkChild(
            session.client[WS_METHODS.pullRequestsSubscribeRefreshes]({}).pipe(
              Stream.take(2),
              Stream.runCollect,
            ),
          );
          yield* TestClock.adjust("1 millis");
          expect(connectCount).toBe(1);
          expect(closedScopes).toBe(1);

          yield* TestClock.adjust("250 millis");
          const events = yield* Fiber.join(streamFiber);
          expect(Array.from(events)).toEqual([{ revision: 1 }, { revision: 2 }]);
          expect(connectCount).toBe(2);
        }),
      ),
  );

  it.effect(
    "maps authentication ConnectionBlockedError to EnvironmentAuthorizationError and never retries",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const http = layerFakeHttp([], (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [] });
            }
            return Response.json({}, { status: 404 });
          });

          let connectAttempts = 0;
          const session = yield* makeTrevizeCloudSession({
            config,
            cloudServerUrl: "https://cloud-pr.trevize.example.test",
            pullRequestStreamBackoffBaseMs: 50,
            makePullRequestRpcClient: () =>
              Effect.sync(() => {
                connectAttempts += 1;
              }).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ConnectionBlockedError({
                      reason: "authentication",
                      detail: "Trevize token expired.",
                      hop: "server",
                      via: "direct",
                    }),
                  ),
                ),
              ),
          }).pipe(Effect.provide(http));

          const unaryExit = yield* Effect.exit(
            session.client[WS_METHODS.pullRequestsList]({ state: "open" }),
          );
          expect(Exit.isFailure(unaryExit)).toBe(true);
          if (Exit.isFailure(unaryExit)) {
            const failure = Cause.findErrorOption(unaryExit.cause);
            expect(Option.isSome(failure)).toBe(true);
            if (Option.isSome(failure)) {
              expect(failure.value._tag).toBe("EnvironmentAuthorizationError");
              expect(failure.value.message).toBe("Trevize token expired.");
              expect(isRetryablePullRequestTransportError(failure.value)).toBe(false);
            }
          }
          expect(connectAttempts).toBe(1);

          const streamExit = yield* Effect.exit(
            session.client[WS_METHODS.pullRequestsSubscribeRefreshes]({}).pipe(Stream.runCollect),
          );
          expect(Exit.isFailure(streamExit)).toBe(true);
          if (Exit.isFailure(streamExit)) {
            const failure = Cause.findErrorOption(streamExit.cause);
            expect(Option.isSome(failure)).toBe(true);
            if (Option.isSome(failure)) {
              expect(failure.value._tag).toBe("EnvironmentAuthorizationError");
            }
          }
          expect(connectAttempts).toBe(2);
        }),
      ),
  );

  it.effect(
    "times out stalled PR client connects, releases the connect gate, and allows subsequent connects",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const http = layerFakeHttp([], (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({ items: [] });
            }
            return Response.json({}, { status: 404 });
          });

          let connectAttempts = 0;
          let closedScopes = 0;

          const makeFakePrClient = (): WsRpcProtocolClient =>
            new Proxy(
              {
                [WS_METHODS.pullRequestsList]: () =>
                  Effect.succeed({
                    viewers: { "github.com": "recovered-user" },
                    entries: [],
                    providers: [],
                    errors: [],
                    truncated: false,
                  }),
              },
              {
                get(target, prop) {
                  if (typeof prop === "string" && Object.hasOwn(target, prop)) {
                    return Reflect.get(target, prop);
                  }
                  return undefined;
                },
              },
            ) as unknown as WsRpcProtocolClient;

          const session = yield* makeTrevizeCloudSession({
            config,
            cloudServerUrl: "https://cloud-pr.trevize.example.test",
            pullRequestConnectTimeout: "10 seconds",
            makePullRequestRpcClient: () =>
              Effect.gen(function* () {
                connectAttempts += 1;
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    closedScopes += 1;
                  }),
                );
                if (connectAttempts === 1) {
                  return yield* Effect.never;
                }
                return makeFakePrClient();
              }),
          }).pipe(Effect.provide(http));

          const timedOutFiber = yield* Effect.forkChild(
            Effect.exit(session.client[WS_METHODS.pullRequestsList]({ state: "open" })),
          );
          yield* TestClock.adjust("10 seconds");
          const timedOutExit = yield* Fiber.join(timedOutFiber);
          expect(Exit.isFailure(timedOutExit)).toBe(true);
          if (Exit.isFailure(timedOutExit)) {
            const failure = Cause.findErrorOption(timedOutExit.cause);
            expect(Option.isSome(failure)).toBe(true);
            if (Option.isSome(failure)) {
              expect(failure.value._tag).toBe("RpcClientError");
              expect(isRetryablePullRequestTransportError(failure.value)).toBe(true);
            }
          }
          expect(closedScopes).toBe(1);

          // Subsequent connect acquires the released gate and succeeds cleanly.
          const result = yield* session.client[WS_METHODS.pullRequestsList]({ state: "open" });
          expect(result.viewers["github.com"]).toBe("recovered-user");
          expect(connectAttempts).toBe(2);
        }),
      ),
  );

  it.effect("rewrites httpBaseUrl for trevize-cloud PR diff loads when configured", () =>
    Effect.gen(function* () {
      const seenBaseUrls: Array<string> = [];
      const baseLoader = PullRequestDiffLoader.PullRequestDiffLoader.of({
        load: (prepared) =>
          Effect.sync(() => {
            seenBaseUrls.push(prepared.httpBaseUrl);
            return {
              patch: "diff --git a/a b/a\n",
              truncated: false,
              nextCursor: null,
            };
          }),
      });

      const target = new BearerConnectionTarget({
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        connectionId: TREVIZE_CLOUD_CONNECTION_ID,
      });
      const cloudPrepared: PreparedConnection = {
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        httpBaseUrl: "https://trevize.example.test",
        socketUrl: "wss://trevize.example.test",
        httpAuthorization: { _tag: "Bearer", token: "tvz_secret" },
        target,
      };
      const localPrepared: PreparedConnection = {
        ...cloudPrepared,
        environmentId: EnvironmentId.make("local-1"),
        httpBaseUrl: "http://127.0.0.1:3773",
      };
      const diffInput = {
        projectId: ProjectId.make("proj_1"),
        repository: "acme/app",
        number: 42,
      };

      const configuredLoader = decoratePullRequestDiffLoaderForTrevizeCloud(baseLoader, {
        getCloudServerUrl: () => "https://cloud-pr.trevize.example.test/",
      });
      yield* configuredLoader.load(cloudPrepared, diffInput);
      yield* configuredLoader.load(localPrepared, diffInput);

      const unconfiguredLoader = decoratePullRequestDiffLoaderForTrevizeCloud(baseLoader, {
        getCloudServerUrl: () => null,
      });
      yield* unconfiguredLoader.load(cloudPrepared, diffInput);

      expect(seenBaseUrls).toEqual([
        "https://cloud-pr.trevize.example.test",
        "http://127.0.0.1:3773",
        "https://trevize.example.test",
      ]);
    }),
  );

  it.effect(
    "isolates two workspaces (Acme permits Claude, Beacon permits Codex) on one cloud connection and evicts Beacon on revocation while Acme keeps working",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let beaconRevoked = false;
          const calls: Array<RecordedCall> = [];
          const acmeThreadPostBodies: Array<Record<string, unknown>> = [];
          const beaconThreadPostBodies: Array<Record<string, unknown>> = [];
          const projectPatchCalls: Array<{ readonly url: string; readonly body: unknown }> = [];
          const acmeTurnCommands: Array<Record<string, unknown>> = [];

          const http = layerFakeHttp(calls, (req) => {
            if (req.url.endsWith("/api/v1/workspaces")) {
              return Response.json({
                items: beaconRevoked
                  ? [{ id: "ws_acme", name: "Acme", slug: "acme" }]
                  : [
                      { id: "ws_acme", name: "Acme", slug: "acme" },
                      { id: "ws_beacon", name: "Beacon", slug: "beacon" },
                    ],
              });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_acme")) {
              return Response.json({
                projects: [
                  {
                    id: "proj_acme",
                    workspaceId: "ws_acme",
                    name: "Acme Core",
                    repositories: [{ repositoryId: "10", folder: null }],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.includes("/api/v1/projects?workspaceId=ws_beacon")) {
              if (beaconRevoked) {
                return Response.json(
                  { error: "membership_revoked: Workspace membership removed" },
                  { status: 403 },
                );
              }
              return Response.json({
                projects: [
                  {
                    id: "proj_beacon",
                    workspaceId: "ws_beacon",
                    name: "Beacon Core",
                    repositories: [{ repositoryId: "20", folder: null }],
                    createdAt: "2026-10-01T00:00:00.000Z",
                    updatedAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.includes("/workspaces/ws_acme/repositories")) {
              return Response.json({
                items: [{ id: 10, name: "core", fullName: "acme/core", private: true }],
              });
            }
            if (req.url.includes("/workspaces/ws_beacon/repositories")) {
              if (beaconRevoked) {
                return Response.json({ error: "membership_revoked" }, { status: 403 });
              }
              return Response.json({
                items: [{ id: 20, name: "core", fullName: "beacon/core", private: true }],
              });
            }
            if (req.url.endsWith("/workspaces/ws_acme/cloud-providers")) {
              return Response.json({
                providers: [
                  {
                    providerInstanceId: "claudeAgent",
                    driver: "claudeAgent",
                    displayName: "Claude",
                    available: true,
                    reason: null,
                    defaultModel: "claude-sonnet-4-6",
                    models: [{ id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6" }],
                  },
                  {
                    providerInstanceId: "codex",
                    driver: "codex",
                    displayName: "Codex",
                    available: false,
                    reason: "Codex is disabled in Acme",
                    defaultModel: null,
                    models: null,
                  },
                ],
              });
            }
            if (req.url.endsWith("/workspaces/ws_beacon/cloud-providers")) {
              if (beaconRevoked) {
                return Response.json(
                  { error: "membership_revoked: Access to Beacon removed" },
                  { status: 403 },
                );
              }
              return Response.json({
                providers: [
                  {
                    providerInstanceId: "claudeAgent",
                    driver: "claudeAgent",
                    displayName: "Claude",
                    available: false,
                    reason: "Claude is disabled in Beacon",
                    defaultModel: null,
                    models: null,
                  },
                  {
                    providerInstanceId: "codex",
                    driver: "codex",
                    displayName: "Codex",
                    available: true,
                    reason: null,
                    defaultModel: "gpt-5.4",
                    models: [{ id: "gpt-5.4", displayName: "GPT-5.4" }],
                  },
                ],
              });
            }
            if (req.url.includes("/api/v1/threads?workspaceId=ws_acme&spaceId=none")) {
              return Response.json({
                threads: [
                  {
                    id: "tvz_thr_acme",
                    environmentId: "env_acme",
                    workspaceId: "ws_acme",
                    projectId: "proj_acme",
                    runtimeThreadId: "rt_thr_acme",
                    title: "Acme thread",
                    sourceKind: "manual",
                    status: "idle",
                    createdAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.url.includes("/api/v1/threads?workspaceId=ws_beacon&spaceId=none")) {
              if (beaconRevoked) {
                return Response.json({ error: "membership_revoked" }, { status: 403 });
              }
              return Response.json({
                threads: [
                  {
                    id: "tvz_thr_beacon",
                    environmentId: "env_beacon",
                    workspaceId: "ws_beacon",
                    projectId: "proj_beacon",
                    runtimeThreadId: "rt_thr_beacon",
                    title: "Beacon thread",
                    sourceKind: "manual",
                    status: "idle",
                    createdAt: "2026-10-01T00:00:00.000Z",
                  },
                ],
              });
            }
            if (req.method === "POST" && req.url.endsWith("/api/v1/threads")) {
              const body = readBodyRecord(req.body);
              if (body.projectId === "proj_acme") {
                acmeThreadPostBodies.push(body);
                return Response.json({
                  id: "tvz_thr_acme_new",
                  environmentId: "env_acme",
                  workspaceId: "ws_acme",
                  projectId: "proj_acme",
                  runtimeThreadId: "rt_thr_acme_new",
                  title: "Acme task",
                  sourceKind: "api",
                  status: "dispatching",
                  createdAt: "2026-10-01T00:00:00.000Z",
                });
              }
              if (body.projectId === "proj_beacon") {
                beaconThreadPostBodies.push(body);
                if (body.providerInstanceId === "claudeAgent") {
                  return Response.json(
                    { error: "Provider claudeAgent is not permitted in Beacon" },
                    { status: 422 },
                  );
                }
                return Response.json({
                  id: "tvz_thr_beacon_new",
                  environmentId: "env_beacon",
                  workspaceId: "ws_beacon",
                  projectId: "proj_beacon",
                  runtimeThreadId: "rt_thr_beacon_new",
                  title: "Beacon task",
                  sourceKind: "api",
                  status: "dispatching",
                  createdAt: "2026-10-01T00:00:00.000Z",
                });
              }
            }
            if (
              req.method === "POST" &&
              (req.url.endsWith("/api/v1/threads/tvz_thr_acme/messages") ||
                req.url.endsWith("/api/v1/threads/tvz_thr_acme_new/messages"))
            ) {
              const body = readBodyRecord(req.body);
              acmeTurnCommands.push(body);
              return Response.json({
                threadId: "tvz_thr_acme",
                runtimeThreadId: "rt_thr_acme",
                status: "running",
                messageId: "msg_acme_2",
                runId: "run_acme_2",
              });
            }
            if (req.method === "PATCH" && req.url.includes("/api/v1/projects/")) {
              projectPatchCalls.push({ url: req.url, body: req.body });
              if (req.url.endsWith("/api/v1/projects/proj_beacon")) {
                if (beaconRevoked) {
                  return Response.json({ error: "membership_revoked" }, { status: 403 });
                }
                return Response.json({
                  id: "proj_beacon",
                  workspaceId: "ws_beacon",
                  name: "Beacon Renamed",
                  repositories: [{ repositoryId: "20", folder: null }],
                  createdAt: "2026-10-01T00:00:00.000Z",
                  updatedAt: "2026-10-02T00:00:00.000Z",
                });
              }
              if (req.url.endsWith("/api/v1/projects/proj_acme")) {
                return Response.json({
                  id: "proj_acme",
                  workspaceId: "ws_acme",
                  name: "Acme Renamed",
                  repositories: [{ repositoryId: "10", folder: null }],
                  createdAt: "2026-10-01T00:00:00.000Z",
                  updatedAt: "2026-10-02T00:00:00.000Z",
                });
              }
            }
            if (req.url.endsWith("/api/v1/threads/tvz_thr_acme/events")) {
              const encoder = new TextEncoder();
              const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                  const snapshot = sampleSnapshotJson("sandbox_acme");
                  snapshot.projection.thread.id = "rt_thr_acme";
                  const frame = JSON.stringify({
                    protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
                    sequence: 3,
                    kind: "snapshot",
                    item: snapshot,
                  });
                  controller.enqueue(encoder.encode(`id: 3\ndata: ${frame}\n\n`));
                },
              });
              return new Response(stream, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            if (req.url.endsWith("/api/v1/threads/tvz_thr_beacon/events")) {
              if (beaconRevoked) {
                return Response.json(
                  { error: "membership_revoked: Beacon access removed" },
                  { status: 403 },
                );
              }
              const encoder = new TextEncoder();
              const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                  const snapshot = sampleSnapshotJson("sandbox_beacon");
                  snapshot.projection.thread.id = "rt_thr_beacon";
                  const frame = JSON.stringify({
                    protocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
                    sequence: 3,
                    kind: "snapshot",
                    item: snapshot,
                  });
                  controller.enqueue(encoder.encode(`id: 3\ndata: ${frame}\n\n`));
                },
              });
              return new Response(stream, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            return Response.json({}, { status: 404 });
          });

          const session = yield* makeTrevizeCloudSession({ config }).pipe(Effect.provide(http));

          // 1. Load shell across both workspaces on the single Trevize Cloud connection.
          const shellItems = yield* session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell](
            {},
          ).pipe(Stream.take(2), Stream.runCollect);
          expect(shellItems[0]?.kind).toBe("snapshot");

          // Verify typed resource references carry owning workspace and distinct runtimeThreadId.
          const acmeProjectRef = Option.getOrUndefined(
            yield* session.projectRef(ProjectId.make("proj_acme")),
          );
          const beaconProjectRef = Option.getOrUndefined(
            yield* session.projectRef(ProjectId.make("proj_beacon")),
          );
          expect(acmeProjectRef?.workspaceId).toBe("ws_acme");
          expect(beaconProjectRef?.workspaceId).toBe("ws_beacon");
          const acmeThreadRef = Option.getOrUndefined(
            yield* session.threadRef(ThreadId.make("rt_thr_acme")),
          );
          expect(acmeThreadRef?.trevizeThreadId).toBe("tvz_thr_acme");
          expect(acmeThreadRef?.runtimeThreadId).toBe("rt_thr_acme");
          expect(acmeThreadRef?.workspaceId).toBe("ws_acme");

          // 2. Each project exposes only its own providers with owning workspace attribution.
          const acmeProviders = yield* session.client[WS_METHODS.serverRefreshProviders]({
            cwd: cloudProjectWorkspaceRoot("proj_acme"),
          });
          const beaconProviders = yield* session.client[WS_METHODS.serverRefreshProviders]({
            cwd: cloudProjectWorkspaceRoot("proj_beacon"),
          });

          const acmeClaude = acmeProviders.providers.find((p) => p.instanceId === "claudeAgent");
          const acmeCodex = acmeProviders.providers.find((p) => p.instanceId === "codex");
          expect(acmeClaude?.enabled).toBe(true);
          expect(acmeClaude?.availability).toBe("available");
          expect(acmeClaude?.auth.workspaceId).toBe("ws_acme");
          expect(acmeCodex?.enabled).toBe(false);
          expect(acmeCodex?.availability).toBe("unavailable");
          expect(acmeCodex?.auth.workspaceId).toBe("ws_acme");

          const beaconClaude = beaconProviders.providers.find(
            (p) => p.instanceId === "claudeAgent",
          );
          const beaconCodex = beaconProviders.providers.find((p) => p.instanceId === "codex");
          expect(beaconClaude?.enabled).toBe(false);
          expect(beaconClaude?.availability).toBe("unavailable");
          expect(beaconClaude?.auth.workspaceId).toBe("ws_beacon");
          expect(beaconCodex?.enabled).toBe(true);
          expect(beaconCodex?.availability).toBe("available");
          expect(beaconCodex?.auth.workspaceId).toBe("ws_beacon");

          // 3. Starting runs in two tabs isolates execution context and selection.
          const dispatch = session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
          const launch = session.client[ORCHESTRATION_V2_WS_METHODS.launchThread];

          // Launch Acme run with Claude; verify workspaceId + projectId + provider.
          const launchedAcme = yield* launch({
            commandId: CommandId.make("cmd_acme_launch"),
            projectId: ProjectId.make("proj_acme"),
            title: TrimmedNonEmptyString.make("Acme task"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { text: "Hello Acme", attachments: [] },
          });
          expect(launchedAcme.threadId).toBe("rt_thr_acme_new");
          expect(launchedAcme.projection.thread.projectId).toBe("proj_acme");

          // Launch Beacon run with Codex in a second tab.
          const launchedBeacon = yield* launch({
            commandId: CommandId.make("cmd_beacon_launch"),
            projectId: ProjectId.make("proj_beacon"),
            title: TrimmedNonEmptyString.make("Beacon task"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: TrimmedNonEmptyString.make("gpt-5.4"),
            },
            runtimeMode: DEFAULT_RUNTIME_MODE,
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { text: "Hello Beacon", attachments: [] },
          });
          expect(launchedBeacon.threadId).toBe("rt_thr_beacon_new");
          expect(launchedBeacon.projection.thread.projectId).toBe("proj_beacon");

          expect(acmeThreadPostBodies).toHaveLength(1);
          expect(acmeThreadPostBodies[0]?.workspaceId).toBe("ws_acme");
          expect(acmeThreadPostBodies[0]?.projectId).toBe("proj_acme");
          expect(acmeThreadPostBodies[0]?.providerInstanceId).toBe("claudeAgent");

          expect(beaconThreadPostBodies).toHaveLength(1);
          expect(beaconThreadPostBodies[0]?.workspaceId).toBe("ws_beacon");
          expect(beaconThreadPostBodies[0]?.projectId).toBe("proj_beacon");
          expect(beaconThreadPostBodies[0]?.providerInstanceId).toBe("codex");

          // Changing Beacon tab's model selection must not leak into Acme's next turn.
          yield* dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make("cmd_beacon_sel"),
            threadId: ThreadId.make("rt_thr_beacon"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: TrimmedNonEmptyString.make("gpt-5.4"),
            },
          });

          // Attempting a disallowed provider (Claude in Beacon) fails cleanly without affecting Acme.
          const rejectedExit = yield* Effect.exit(
            launch({
              commandId: CommandId.make("cmd_beacon_bad_launch"),
              projectId: ProjectId.make("proj_beacon"),
              title: TrimmedNonEmptyString.make("Disallowed"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: TrimmedNonEmptyString.make("claude-sonnet-4-6"),
              },
              runtimeMode: DEFAULT_RUNTIME_MODE,
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              initialMessage: { text: "Should fail", attachments: [] },
            }),
          );
          expect(Exit.isFailure(rejectedExit)).toBe(true);

          // Follow-up turn on existing Acme thread still routes to Acme with its own context (no Codex leakage).
          yield* dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cmd_acme_followup"),
            threadId: ThreadId.make("rt_thr_acme"),
            messageId: MessageId.make("msg_acme_2"),
            text: "Continue in Acme",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
          expect(acmeTurnCommands).toHaveLength(1);
          expect(acmeTurnCommands[0]?.provider).toBeUndefined();

          // 4. Settings writes target the named project's owning workspace.
          const renamedBeacon = yield* session.client[WS_METHODS.projectsMutate]({
            type: "project.update",
            commandId: CommandId.make("cmd_rename_beacon"),
            projectId: ProjectId.make("proj_beacon"),
            title: TrimmedNonEmptyString.make("Beacon Renamed"),
          });
          expect(renamedBeacon.id).toBe("proj_beacon");
          expect(projectPatchCalls[0]?.url).toContain("/api/v1/projects/proj_beacon");

          // 5. Open live subscriptions on both Acme and Beacon tabs, then revoke Beacon access.
          const acmeStreamFiber = yield* session.client[
            ORCHESTRATION_V2_WS_METHODS.subscribeThread
          ]({
            threadId: ThreadId.make("rt_thr_acme"),
          }).pipe(Stream.runCollect, Effect.forkScoped);
          const beaconStreamFiber = yield* session.client[
            ORCHESTRATION_V2_WS_METHODS.subscribeThread
          ]({
            threadId: ThreadId.make("rt_thr_beacon"),
          }).pipe(Stream.runCollect, Effect.forkScoped);

          // Allow both subscriptions to register and emit their initial snapshots.
          yield* TestClock.adjust("50 millis");
          expect(
            yield* session.activeWorkspaceSubscriptions(TrevizeWorkspaceId.make("ws_acme")),
          ).toBe(1);
          expect(
            yield* session.activeWorkspaceSubscriptions(TrevizeWorkspaceId.make("ws_beacon")),
          ).toBe(1);
          expect(
            (yield* session.cachedWorkspaceResources(TrevizeWorkspaceId.make("ws_beacon"))).length,
          ).toBeGreaterThan(0);

          // Revoke Beacon membership on the server and trigger a fresh read on Beacon.
          beaconRevoked = true;
          const revokedRefreshExit = yield* Effect.exit(
            session.client[WS_METHODS.serverRefreshProviders]({
              cwd: cloudProjectWorkspaceRoot("proj_beacon"),
              fresh: true,
            }),
          );
          expect(Exit.isFailure(revokedRefreshExit)).toBe(true);
          if (Exit.isFailure(revokedRefreshExit)) {
            const err = Cause.squash(revokedRefreshExit.cause);
            expect(err).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
          }

          // Beacon's active subscription terminates with EnvironmentAuthorizationError and its caches are evicted.
          const beaconStreamExit = yield* Fiber.await(beaconStreamFiber);
          expect(Exit.isFailure(beaconStreamExit)).toBe(true);
          if (Exit.isFailure(beaconStreamExit)) {
            const err = Cause.squash(beaconStreamExit.cause);
            expect(err).toMatchObject({ _tag: "EnvironmentAuthorizationError" });
          }
          expect(
            yield* session.activeWorkspaceSubscriptions(TrevizeWorkspaceId.make("ws_beacon")),
          ).toBe(0);
          expect(
            yield* session.cachedWorkspaceResources(TrevizeWorkspaceId.make("ws_beacon")),
          ).toEqual([]);

          // Acme's subscription, caches, providers, and project writes keep working unaffected!
          expect(
            yield* session.activeWorkspaceSubscriptions(TrevizeWorkspaceId.make("ws_acme")),
          ).toBe(1);
          expect(
            (yield* session.cachedWorkspaceResources(TrevizeWorkspaceId.make("ws_acme"))).length,
          ).toBeGreaterThan(0);
          const acmeProvidersAfter = yield* session.client[WS_METHODS.serverRefreshProviders]({
            cwd: cloudProjectWorkspaceRoot("proj_acme"),
            fresh: true,
          });
          expect(
            acmeProvidersAfter.providers.find((p) => p.instanceId === "claudeAgent")?.enabled,
          ).toBe(true);
          const renamedAcme = yield* session.client[WS_METHODS.projectsMutate]({
            type: "project.update",
            commandId: CommandId.make("cmd_rename_acme"),
            projectId: ProjectId.make("proj_acme"),
            title: TrimmedNonEmptyString.make("Acme Renamed"),
          });
          expect(renamedAcme.id).toBe("proj_acme");

          yield* Fiber.interrupt(acmeStreamFiber);
        }),
      ),
  );
});
