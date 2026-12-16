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

type ConnectionDriverService = Parameters<
  typeof TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud
>[0];

const secureStoreValues = new Map<string, string>();

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn((key: string) => Promise.resolve(secureStoreValues.get(key) ?? null)),
  setItemAsync: vi.fn((key: string, value: string) => {
    secureStoreValues.set(key, value);
    return Promise.resolve();
  }),
  deleteItemAsync: vi.fn((key: string) => {
    secureStoreValues.delete(key);
    return Promise.resolve();
  }),
}));

vi.mock("../lib/protectedData", () => ({
  whenProtectedDataAvailable: vi.fn(() => Promise.resolve()),
}));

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
      pullRequests: true,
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

function makeBaseDriver(
  descriptor: ExecutionEnvironmentDescriptor,
  serverConfig: ServerConfig,
  connectedUrls: Array<string>,
): ConnectionDriverService {
  return {
    connect: (entry) =>
      Effect.sync(() => {
        const profile = Option.getOrUndefined(entry.profile);
        const httpBaseUrl =
          profile?._tag === "BearerConnectionProfile"
            ? profile.httpBaseUrl
            : TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL;
        connectedUrls.push(httpBaseUrl);
        const prepared: PreparedConnection = {
          environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
          label: TrevizeCloudProjection.TREVIZE_CLOUD_LABEL,
          httpBaseUrl,
          socketUrl: `${httpBaseUrl.replace(/^https/u, "wss")}/ws`,
          httpAuthorization: { _tag: "Bearer", token: "tvz_mobile_native_token" },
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
}

afterEach(() => {
  secureStoreValues.clear();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("mobile Trevize Cloud driver decoration", () => {
  it.effect("connects natively using the default cloud server URL when unset on mobile", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { decorateMobileConnectionDriver } = yield* Effect.promise(
          () => import("./trevizeCloudDriver"),
        );
        const { readTrevizeSettings } = yield* Effect.promise(
          () => import("../features/cloud/trevizeSettingsStore"),
        );

        const descriptor = makeDescriptor();
        const serverConfig = makeServerConfig(descriptor);
        const credentialStore = makeCredentialStore();
        const connectedUrls: Array<string> = [];

        const http = layerRemoteHttpClient((input, init = {}) => {
          const url = String(input);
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
                access_token: "tvz_mobile_native_token",
                issued_token_type: AuthAccessTokenType,
                token_type: "Bearer",
                expires_in: 3600,
                scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
              }),
            );
          }
          return Promise.resolve(Response.json({}, { status: 404 }));
        });

        yield* readTrevizeSettings;
        yield* saveTrevizeApiKey("tvz_mobile_key").pipe(
          Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
        );

        const driver = yield* decorateMobileConnectionDriver(
          makeBaseDriver(descriptor, serverConfig, connectedUrls),
        ).pipe(
          Effect.provide(http),
          Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
        );

        const lease = yield* driver.connect(makeCloudEntry(), () => Effect.void);
        expect(connectedUrls).toEqual([TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL]);
        expect(lease.prepared.httpBaseUrl).toBe(
          TrevizeCloudSession.DEFAULT_TREVIZE_CLOUD_SERVER_URL,
        );
      }),
    ),
  );

  it.effect(
    "forwards persisted mobile cloudServerUrl and cloudAdapterOverrides to the driver",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const customUrl = "https://mobile-cloud.trevize.example.test";
          secureStoreValues.set(
            "t3code.trevize-settings.v1",
            JSON.stringify({
              baseUrl: "https://app.trevize.dev",
              workspaceId: null,
              autoConnect: true,
              cloudAdapter: true,
              cloudServerUrl: customUrl,
              cloudAdapterOverrides: ["pullRequests"],
              managedOrigins: [],
            }),
          );

          const { decorateMobileConnectionDriver } = yield* Effect.promise(
            () => import("./trevizeCloudDriver"),
          );
          const { readTrevizeSettings } = yield* Effect.promise(
            () => import("../features/cloud/trevizeSettingsStore"),
          );

          const descriptor = makeDescriptor();
          const serverConfig = makeServerConfig(descriptor);
          const credentialStore = makeCredentialStore();
          const connectedUrls: Array<string> = [];

          const http = layerRemoteHttpClient((input, init = {}) => {
            const url = String(input);
            if (url === `${customUrl}/.well-known/t3/environment`) {
              return Promise.resolve(Response.json(descriptor));
            }
            if (url === `${customUrl}/oauth/token` && init.method === "POST") {
              return Promise.resolve(
                Response.json({
                  access_token: "tvz_mobile_custom_token",
                  issued_token_type: AuthAccessTokenType,
                  token_type: "Bearer",
                  expires_in: 3600,
                  scope: `${AuthOrchestrationReadScope} ${AuthOrchestrationOperateScope}`,
                }),
              );
            }
            return Promise.resolve(Response.json({}, { status: 404 }));
          });

          yield* readTrevizeSettings;
          yield* saveTrevizeApiKey("tvz_mobile_key").pipe(
            Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
          );

          const driver = yield* decorateMobileConnectionDriver(
            makeBaseDriver(descriptor, serverConfig, connectedUrls),
          ).pipe(
            Effect.provide(http),
            Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
          );

          const lease = yield* driver.connect(makeCloudEntry(), () => Effect.void);
          expect(connectedUrls).toEqual([customUrl]);
          expect(lease.prepared.httpBaseUrl).toBe(customUrl);
          expect(lease.prepared.descriptor?.capabilities.pullRequests).toBe(false);
          expect(lease.prepared.descriptor?.capabilities.threadStop).toBe(true);
        }),
      ),
  );

  it.effect(
    "returns a user-actionable configuration error when mobile cloudServerUrl is explicitly cleared or invalid",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          for (const badUrl of ["", "ftp://invalid-mobile.example.test"]) {
            vi.resetModules();
            secureStoreValues.set(
              "t3code.trevize-settings.v1",
              JSON.stringify({
                baseUrl: "https://app.trevize.dev",
                workspaceId: null,
                autoConnect: true,
                cloudAdapter: true,
                cloudServerUrl: badUrl,
                cloudAdapterOverrides: [],
                managedOrigins: [],
              }),
            );

            const { decorateMobileConnectionDriver } = yield* Effect.promise(
              () => import("./trevizeCloudDriver"),
            );
            const { readTrevizeSettings } = yield* Effect.promise(
              () => import("../features/cloud/trevizeSettingsStore"),
            );

            const descriptor = makeDescriptor();
            const serverConfig = makeServerConfig(descriptor);
            const credentialStore = makeCredentialStore();
            const connectedUrls: Array<string> = [];
            const http = layerRemoteHttpClient(() =>
              Promise.resolve(Response.json({}, { status: 404 })),
            );

            yield* readTrevizeSettings;
            yield* saveTrevizeApiKey("tvz_mobile_key").pipe(
              Effect.provideService(CredentialStore.ConnectionCredentialStore, credentialStore),
            );

            const driver = yield* decorateMobileConnectionDriver(
              makeBaseDriver(descriptor, serverConfig, connectedUrls),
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
            expect(connectedUrls).toEqual([]);
          }
        }),
      ),
  );
});
