import { describe, expect, it } from "@effect/vitest";
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  CredentialStore,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { layerRemoteHttpClient, type RpcSession } from "@t3tools/client-runtime/rpc";
import {
  TrevizeCloudDriver,
  TrevizeCloudProjection,
  TrevizeCloudSession,
  saveTrevizeApiKey,
} from "@t3tools/client-runtime/trevize";
import {
  AuthAccessTokenType,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  DEFAULT_SERVER_SETTINGS,
  ORCHESTRATION_PROTOCOL_VERSION,
  TrimmedNonEmptyString,
  type ExecutionEnvironmentDescriptor,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { afterEach, vi } from "vite-plus/test";

import {
  defaultTrevizeCloudServerUrl,
  defaultTrevizeSettings,
  resolveStoredTrevizeCloudServerUrl,
  syncSettings,
} from "./settingsStore";

type ConnectionDriverService = Parameters<
  typeof TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud
>[0];

afterEach(() => {
  vi.unstubAllEnvs();
});

function makeDescriptor(): ExecutionEnvironmentDescriptor {
  return {
    environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
    label: TrimmedNonEmptyString.make(TrevizeCloudProjection.TREVIZE_CLOUD_LABEL),
    platform: { os: "linux", arch: "x64", machine: "cloud" },
    serverVersion: TrimmedNonEmptyString.make("0.1.0"),
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities: {
      repositoryIdentity: true,
      connectionProbe: true,
      accessTokenRenewal: true,
      threadStop: true,
    },
  };
}

function makeServerConfig(descriptor: ExecutionEnvironmentDescriptor): ServerConfig {
  return {
    environment: descriptor,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: TrimmedNonEmptyString.make("trevize_cloud"),
      serverUpdateScope: AuthEnvironmentMaintainScope,
    },
    cwd: TrimmedNonEmptyString.make("/trevize"),
    keybindingsConfigPath: TrimmedNonEmptyString.make("/trevize/keybindings.json"),
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: TrimmedNonEmptyString.make("/trevize/logs"),
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
    shellResumeCompletionMarker: true,
    threadLinkMetadata: true,
    threadResumeCompletionMarker: true,
    threadSnapshotPagination: true,
  };
}

function makeCloudEntry(): ConnectionCatalogEntry {
  return {
    target: new BearerConnectionTarget({
      environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: TrevizeCloudProjection.TREVIZE_CLOUD_LABEL,
      connectionId: TrevizeCloudProjection.TREVIZE_CLOUD_CONNECTION_ID,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: TrevizeCloudProjection.TREVIZE_CLOUD_CONNECTION_ID,
        environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TrevizeCloudProjection.TREVIZE_CLOUD_LABEL,
        httpBaseUrl: "https://app.trevize.dev",
        wsBaseUrl: "wss://app.trevize.dev",
      }),
    ),
    enabled: true,
  };
}

function makeCredentialStore() {
  const stored = new Map<string, ConnectionCredential>();
  return CredentialStore.ConnectionCredentialStore.of({
    get: (id) => Effect.sync(() => Option.fromNullishOr(stored.get(id))),
    put: (id, credential) =>
      Effect.sync(() => {
        stored.set(id, credential);
      }),
    remove: (id) =>
      Effect.sync(() => {
        stored.delete(id);
      }),
  });
}

describe("defaultTrevizeSettings", () => {
  it("falls back to DEFAULT_TREVIZE_CLOUD_SERVER_URL when VITE_TREVIZE_CLOUD_SERVER_URL is unset", () => {
    vi.stubEnv("VITE_TREVIZE_CLOUD_SERVER_URL", "");

    expect(defaultTrevizeCloudServerUrl()).toBe(
      TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
    );
    expect(defaultTrevizeSettings().cloudServerUrl).toBeNull();
    expect(resolveStoredTrevizeCloudServerUrl(defaultTrevizeSettings())).toBe(
      TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
    );
  });

  it("keeps cloudServerUrl null even when VITE_TREVIZE_CLOUD_SERVER_URL is set", () => {
    vi.stubEnv("VITE_TREVIZE_CLOUD_SERVER_URL", "  https://cloud-pr.trevize.example.test  ");

    expect(defaultTrevizeCloudServerUrl()).toBe("https://cloud-pr.trevize.example.test");
    expect(defaultTrevizeSettings().cloudServerUrl).toBeNull();
    expect(resolveStoredTrevizeCloudServerUrl(defaultTrevizeSettings())).toBe(
      "https://cloud-pr.trevize.example.test",
    );
  });

  it.effect("connects natively using the default URL when web has no explicit cloudServerUrl", () =>
    Effect.scoped(
      Effect.gen(function* () {
        vi.stubEnv("VITE_TREVIZE_CLOUD_SERVER_URL", "");
        const descriptor = makeDescriptor();
        const serverConfig = makeServerConfig(descriptor);
        const credentialStore = makeCredentialStore();
        const requestedUrls: Array<string> = [];

        const http = layerRemoteHttpClient((input, init = {}) => {
          const url = String(input);
          requestedUrls.push(url);
          if (
            url ===
            `${TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL}/.well-known/t3/environment`
          ) {
            return Promise.resolve(Response.json(descriptor));
          }
          if (
            url === `${TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL}/oauth/token` &&
            init.method === "POST"
          ) {
            return Promise.resolve(
              Response.json({
                access_token: "tvz_web_default_token",
                issued_token_type: AuthAccessTokenType,
                token_type: "Bearer",
                expires_in: 3600,
                scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
              }),
            );
          }
          return Promise.resolve(Response.json({}, { status: 404 }));
        });

        const baseDriver: ConnectionDriverService = {
          connect: (entry) =>
            Effect.sync(() => {
              const profile = Option.getOrUndefined(entry.profile);
              const httpBaseUrl =
                profile?._tag === "BearerConnectionProfile"
                  ? profile.httpBaseUrl
                  : TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL;
              const prepared: PreparedConnection = {
                environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
                label: TrevizeCloudProjection.TREVIZE_CLOUD_LABEL,
                httpBaseUrl,
                socketUrl: `${httpBaseUrl.replace(/^https/u, "wss")}/ws`,
                httpAuthorization: { _tag: "Bearer", token: "tvz_web_default_token" },
                target: entry.target,
                descriptor,
              };
              const session = {
                client: {} as RpcSession["client"],
                initialConfig: Effect.succeed(serverConfig),
                subscribeServerConfig: () => Stream.never,
                ready: Effect.void,
                probe: Effect.void,
                inboundFrames: Effect.succeed(1),
                awaitingReply: Effect.succeed(false),
                closed: Effect.never,
              } satisfies RpcSession;
              return { prepared, session, refusedRouteIds: [] };
            }),
          preflight: () => Effect.succeed("ready" as const),
          checkHost: () => Effect.succeed("answered" as const),
        };

        yield* saveTrevizeApiKey("tvz_web_key").pipe(
          Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
        );
        const driver = yield* TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud(
          baseDriver,
          {
            getCloudServerUrl: () => resolveStoredTrevizeCloudServerUrl(defaultTrevizeSettings()),
          },
        ).pipe(
          Effect.provide(http),
          Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
        );

        const lease = yield* driver.connect(makeCloudEntry(), () => Effect.void);
        expect(lease.prepared.httpBaseUrl).toBe(
          TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
        );
        expect(requestedUrls).toContain(
          `${TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL}/.well-known/t3/environment`,
        );
      }),
    ),
  );

  it.effect(
    "surfaces an actionable configuration error when web cloudServerUrl is explicitly cleared or invalid",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const credentialStore = makeCredentialStore();
          const http = layerRemoteHttpClient(() =>
            Promise.resolve(Response.json({}, { status: 404 })),
          );
          const baseDriver: ConnectionDriverService = {
            connect: () => Effect.die(new Error("baseDriver should not be called")),
            preflight: () => Effect.succeed("ready" as const),
            checkHost: () => Effect.succeed("answered" as const),
          };

          yield* saveTrevizeApiKey("tvz_web_key").pipe(
            Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
          );

          for (const badUrl of ["", "not-a-valid-url"]) {
            const driver = yield* TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud(
              baseDriver,
              {
                getCloudServerUrl: () =>
                  resolveStoredTrevizeCloudServerUrl({ cloudServerUrl: badUrl }),
              },
            ).pipe(
              Effect.provide(http),
              Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
            );
            const exit = yield* Effect.exit(driver.connect(makeCloudEntry(), () => Effect.void));
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const error = Cause.findErrorOption(exit.cause);
              expect(Option.isSome(error)).toBe(true);
              if (Option.isSome(error)) {
                expect(error.value._tag).toBe("ConnectionBlockedError");
                expect(error.value.reason).toBe("configuration");
                expect(error.value.detail).toContain("http:// or https://");
              }
            }
          }
        }),
      ),
  );
});

describe("syncSettings", () => {
  const settings = {
    baseUrl: "https://app.trevize.example.test",
    workspaceId: null,
    autoConnect: true,
    cloudAdapter: false,
    cloudServerUrl: null,
    cloudAdapterOverrides: [],
    managedOrigins: [],
  };

  it("never pairs in the background on the hosted web app", () => {
    expect(syncSettings(settings, true).autoConnect).toBe(false);
  });

  it("keeps the user's choice elsewhere", () => {
    expect(syncSettings(settings, false).autoConnect).toBe(true);
  });
});
