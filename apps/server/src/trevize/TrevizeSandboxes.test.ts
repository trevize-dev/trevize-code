import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type PeerLink,
  type PeerLinkCreateInput,
  type TrevizeServerCredential,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as TrevizeSandboxes from "./TrevizeSandboxes.ts";

const sandboxUrl = "https://env-sbx.trevize.test";
const sandboxEnvironmentId = EnvironmentId.make("environment-sandbox");

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-here"),
  requestNamespace: "provider-session",
  thread: {
    threadId: ThreadId.make("thread-parent"),
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const environment = (status: string) => ({
  id: "sbx",
  workspaceId: "ws-b",
  title: null,
  status,
  repositoryIds: ["acme/app"],
  httpBaseUrl: sandboxUrl,
  createdAt: "2026-11-26T00:00:00.000Z",
  updatedAt: "2026-11-26T00:00:00.000Z",
});

/** Trevize as the service sees it: `connect` answers with `connects` in turn. */
const makeHarness = (connects: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const requests: Array<{ method: string; path: string; body: unknown }> = [];
    const linked: Array<PeerLinkCreateInput> = [];
    const unlinked: Array<EnvironmentId> = [];
    const secrets = new Map<string, Uint8Array>();
    let connectCalls = 0;
    const now = yield* DateTime.now;
    const link: PeerLink = {
      environmentId: sandboxEnvironmentId,
      label: "Delegated tasks",
      urls: [sandboxUrl],
      access: "full-access",
      linkedAt: now,
      expiresAt: DateTime.add(now, { days: 30 }),
      lastReachedAt: now,
      lastError: null,
    };

    const answer = (method: string, path: string): unknown => {
      if (path === "/api/v1/workspaces") {
        return {
          items: [
            { id: "ws-a", name: "A", slug: "a" },
            { id: "ws-b", name: "B", slug: "b" },
          ],
        };
      }
      if (path === "/api/v1/workspaces/ws-a/repositories") {
        return { items: [{ id: 1, name: "other", fullName: "acme/other", private: true }] };
      }
      if (path === "/api/v1/workspaces/ws-b/repositories") {
        return { items: [{ id: 2, name: "app", fullName: "Acme/App", private: true }] };
      }
      if (method === "POST" && path === "/api/v1/environments") return environment("provisioning");
      if (path === "/api/v1/environments/sbx/connect") return connects[connectCalls++];
      if (path === "/api/v1/environments/sbx/archive") return environment("archived");
      if (path === "/api/v1/environments/sbx") return environment("running");
      throw new Error(`unexpected ${method} ${path}`);
    };

    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        const body =
          request.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(request.body.body))
            : undefined;
        requests.push({ method: request.method, path: url.pathname, body });
        return HttpClientResponse.fromWeb(
          request,
          Response.json(answer(request.method, url.pathname)),
        );
      }),
    );

    const secretStore = Layer.mock(ServerSecretStore.ServerSecretStore)({
      get: (name) => Effect.succeed(Option.fromUndefinedOr(secrets.get(name))),
      set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
      remove: (name) => Effect.sync(() => void secrets.delete(name)),
    });
    const layer = TrevizeSandboxes.layer.pipe(
      Layer.provide([
        Layer.succeed(HttpClient.HttpClient, http),
        secretStore,
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(true),
          linkUnlessLinked: (input) =>
            Effect.sync(() => {
              linked.push(input);
              return { link, alreadyLinked: linked.length > 1 };
            }),
          names: Effect.succeed([{ environmentId: link.environmentId, label: link.label }]),
          get: () => Effect.succeedSome(link),
          unlink: (environmentId) =>
            Effect.sync(() => {
              unlinked.push(environmentId);
              return { removed: true, endedThere: true };
            }),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed({ thread: { projectId: ProjectId.make("project-app") } } as never),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ workspaceRoot: "/work/app" } as never),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
          resolve: () =>
            Effect.succeed({
              canonicalKey: "github.com/acme/app",
              locator: { source: "git-remote", remoteName: "origin", remoteUrl: "x" },
            } as never),
        }),
      ]),
    );
    const sandboxes = yield* TrevizeSandboxes.TrevizeSandboxes.pipe(Effect.provide(layer));
    const setCredential = (credential: TrevizeServerCredential | null) =>
      TrevizeSandboxes.setCredential(credential).pipe(Effect.provide(secretStore));
    const signIn = setCredential({ baseUrl: "https://trevize.test", apiKey: "tvz_key" });
    return { sandboxes, setCredential, signIn, requests, linked, unlinked };
  });

it.effect("refuses to start a sandbox until the desktop hands over a Trevize sign-in", () =>
  Effect.gen(function* () {
    const { sandboxes, requests } = yield* makeHarness([]);
    const error = yield* sandboxes.start(scope, {}).pipe(Effect.flip);
    assert.strictEqual(error.code, "capability_denied");
    assert.include(error.message, "Settings → Trevize Cloud");
    assert.deepStrictEqual(requests, []);
  }),
);

it.effect(
  "starts a sandbox with the thread's repository in the workspace that has it, then links it once it runs",
  () =>
    Effect.gen(function* () {
      const { sandboxes, signIn, requests, linked } = yield* makeHarness([
        { status: "starting", retryAfterSeconds: 2 },
        {
          status: "ready",
          httpBaseUrl: sandboxUrl,
          wsBaseUrl: "wss://env-sbx.trevize.test",
          pairingToken: "PAIRCODE",
          pairingUrl: `${sandboxUrl}/pair`,
          expiresAt: "2026-11-26T00:10:00.000Z",
          label: "Delegated tasks",
        },
      ]);
      yield* signIn;

      const starting = yield* sandboxes.start(scope, {});
      // Short Trevize retries are stretched: agents wait between calls with `sleep`.
      assert.deepStrictEqual(starting, {
        status: "starting",
        sandboxId: "sbx",
        retryAfterSeconds: 10,
      });
      const created = requests.find(
        (request) => request.method === "POST" && request.path === "/api/v1/environments",
      );
      assert.deepStrictEqual(created?.body, {
        workspaceId: "ws-b",
        repositoryIds: ["acme/app"],
        title: "Delegated tasks · acme/app",
      });
      assert.deepStrictEqual(linked, []);

      const ready = yield* sandboxes.start(scope, { sandboxId: "sbx" });
      assert.deepStrictEqual(ready, {
        status: "ready",
        sandboxId: "sbx",
        environmentId: sandboxEnvironmentId,
        label: "Delegated tasks",
      });
      assert.deepStrictEqual(linked, [
        {
          url: sandboxUrl,
          pairingCode: "PAIRCODE",
          access: "full-access",
          expectedLabel: "Delegated tasks",
        },
      ]);
      // The retry polled the same sandbox; it never created a second one.
      assert.strictEqual(
        requests.filter((request) => request.path === "/api/v1/environments").length,
        1,
      );
    }),
);

it.effect("archiving forgets the sandbox's link before Trevize stops it", () =>
  Effect.gen(function* () {
    const { sandboxes, signIn, requests, unlinked } = yield* makeHarness([]);
    yield* signIn;
    const result = yield* sandboxes.archive({ sandboxId: "sbx" });
    assert.deepStrictEqual(result, { sandboxId: "sbx", environmentId: sandboxEnvironmentId });
    assert.deepStrictEqual(unlinked, [sandboxEnvironmentId]);
    assert.strictEqual(requests.at(-1)?.path, "/api/v1/environments/sbx/archive");
  }),
);

it.effect("signing out on the desktop takes the sign-in away from agents", () =>
  Effect.gen(function* () {
    const { sandboxes, setCredential, signIn } = yield* makeHarness([]);
    yield* signIn;
    yield* setCredential(null);
    const error = yield* sandboxes.start(scope, { sandboxId: "sbx" }).pipe(Effect.flip);
    assert.strictEqual(error.code, "capability_denied");
  }),
);
