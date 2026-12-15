import {
  AuthAccessTokenType,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ProjectId,
  type AuthClientPresentationMetadata,
  type ExecutionEnvironmentDescriptor,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { bootstrapRemoteBearerSession } from "../authorization/remote.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import { orchestrationProtocolCompatibilityError } from "../connection/compatibility.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as ConnectionDriver from "../connection/driver.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  type PreparedConnection,
} from "../connection/model.ts";
import { connectionRoutes } from "../connection/routes.ts";
import * as Wakeups from "../connection/wakeups.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as BoundedThreadSnapshotLoader from "../state/boundedThreadSnapshotHttp.ts";
import * as PullRequestDiffLoader from "../state/pullRequestDiffHttp.ts";
import * as ShellSnapshotLoader from "../state/shellSnapshotHttp.ts";
import * as ThreadSnapshotLoader from "../state/threadSnapshotHttp.ts";
import {
  listProjects,
  listWorkspaces,
  normalizeTrevizeBaseUrl,
  type TrevizeApiConfig,
  type TrevizeProject,
} from "./api.ts";
import {
  TREVIZE_CLOUD_CONNECTION_ID,
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
} from "./cloudProjection.ts";
import {
  createRoutedCloudSession,
  shouldUseNativeCloudHttpReads,
  type CloudRpcAdapterOverride,
  type CloudRpcRouteDecision,
} from "./cloudRouting.ts";
import {
  cloudApiConfigFromPrepared,
  makeTrevizeCloudSession,
  normalizeCloudServerUrl,
  type TrevizeCloudProjectWorkspaceInfo,
  type TrevizeCloudWakeProgress,
} from "./cloudSession.ts";
import { TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID, loadTrevizeApiKey } from "./connect.ts";
import { TrevizeWorkspaceId, makeCloudProjectRef, principalIdForApiConfig } from "./refs.ts";
import type { TrevizeClientSettings } from "./sync.ts";

type ConnectionDriverService = Context.Service.Shape<typeof ConnectionDriver.ConnectionDriver>;
type PullRequestDiffLoaderService = Context.Service.Shape<
  typeof PullRequestDiffLoader.PullRequestDiffLoader
>;
type ShellSnapshotLoaderService = Context.Service.Shape<
  typeof ShellSnapshotLoader.ShellSnapshotLoader
>;
type ThreadSnapshotLoaderService = Context.Service.Shape<
  typeof ThreadSnapshotLoader.ThreadSnapshotLoader
>;

const NATIVE_DESCRIPTOR_PROBE_TIMEOUT_MS = 4_000;
const NATIVE_TOKEN_REFRESH_SKEW_MS = 60_000;
const MIN_NATIVE_TOKEN_RENEWAL_SLEEP_MS = 5_000;

interface CachedNativeCloudToken {
  readonly accessToken: string;
  readonly expiresAtEpochMs: number;
}

/**
 * The platform registration of the `trevize-cloud` environment: present while
 * signed in to Trevize and either `cloudAdapter` is enabled or a `cloudServerUrl`
 * is configured. Public builds with no Trevize credential return `Option.none()`.
 */
export const loadTrevizeCloudRegistration = Effect.fn(
  "clientRuntime.trevize.loadCloudRegistration",
)(function* (
  settings: Pick<TrevizeClientSettings, "baseUrl" | "cloudAdapter"> & {
    readonly cloudServerUrl?: string | null;
  },
) {
  const hasCloudServer = normalizeCloudServerUrl(settings.cloudServerUrl) !== null;
  if (!settings.cloudAdapter && !hasCloudServer) {
    return Option.none<BearerConnectionRegistration>();
  }
  const apiKey = yield* loadTrevizeApiKey().pipe(Effect.orElseSucceed(() => Option.none<string>()));
  if (Option.isNone(apiKey) || apiKey.value.trim().length === 0) {
    return Option.none<BearerConnectionRegistration>();
  }
  const httpBaseUrl = normalizeTrevizeBaseUrl(settings.baseUrl);
  const environmentId = TREVIZE_CLOUD_ENVIRONMENT_ID;
  const connectionId = TREVIZE_CLOUD_CONNECTION_ID;
  const label = TREVIZE_CLOUD_LABEL;
  return Option.some(
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({ environmentId, label, connectionId }),
      profile: new BearerConnectionProfile({
        connectionId,
        environmentId,
        label,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/i, "ws"),
      }),
      credential: new BearerConnectionCredential({ token: apiKey.value.trim() }),
    }),
  );
});

export interface TrevizeCloudDriverOptions {
  readonly wakeProgressRef?: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ThreadId, TrevizeCloudWakeProgress>
  >;
  readonly projectWorkspacesRef?: SubscriptionRef.SubscriptionRef<
    ReadonlyMap<ProjectId, TrevizeCloudProjectWorkspaceInfo>
  >;
  readonly getCloudServerUrl?: () => string | null;
  /** Runtime rollback overrides forcing named RPC method groups (or `"all"`) to the adapter. */
  readonly getAdapterOverrides?: () => ReadonlyArray<CloudRpcAdapterOverride>;
  readonly descriptorTimeoutMs?: number;
  readonly onRouteDecision?: (decision: CloudRpcRouteDecision) => void;
}

/**
 * Populates `projectWorkspacesRef` from Trevize's workspace & project metadata
 * so workspace badges, handoff targets, and `#app-extension` lookups stay
 * accurate when shell reads run through the native T3 cloud server.
 */
const syncCloudProjectWorkspaces = Effect.fn("clientRuntime.trevize.syncCloudProjectWorkspaces")(
  function* (
    config: TrevizeApiConfig,
    projectWorkspacesRef: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<ProjectId, TrevizeCloudProjectWorkspaceInfo>
    >,
  ) {
    const workspaces = yield* listWorkspaces(config);
    const loaded = yield* Effect.forEach(
      workspaces,
      (workspace) => {
        const workspaceId = TrevizeWorkspaceId.make(workspace.id);
        return listProjects(config, workspaceId).pipe(
          Effect.catchIf(
            (error) => error.status === 404,
            () => Effect.succeed<ReadonlyArray<TrevizeProject>>([]),
          ),
          Effect.map((projects) => ({ workspace, workspaceId, projects })),
          Effect.option,
        );
      },
      { concurrency: 4 },
    );

    const next = new Map<ProjectId, TrevizeCloudProjectWorkspaceInfo>();
    for (const entry of loaded) {
      if (Option.isNone(entry)) continue;
      const { workspace, workspaceId, projects } = entry.value;
      for (const project of projects) {
        const projectId = ProjectId.make(project.id);
        next.set(projectId, {
          ref: makeCloudProjectRef({
            environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
            workspaceId,
            projectId: project.id,
          }),
          workspaceId,
          workspaceSlug: workspace.slug,
          workspaceName: workspace.name,
          projectId,
          projectName: project.name,
        });
      }
    }
    yield* SubscriptionRef.set(projectWorkspacesRef, next);
  },
);

interface ResolvedNativeCloudToken {
  readonly token: string;
  readonly expiresAtEpochMs: number | null;
  readonly fromCache: boolean;
}

/**
 * Obtains a native cloud-server bearer token via the standard `/oauth/token`
 * token-exchange flow, reusing the user's existing Trevize API key/session so
 * they never sign in twice. Falls back to the existing bearer token directly
 * when the server does not advertise `accessTokenRenewal`.
 */
const resolveNativeCloudBearerToken = Effect.fn(
  "clientRuntime.trevize.resolveNativeCloudBearerToken",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly trevizeToken: string;
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly cacheKey: string;
  readonly tokenCache: Map<string, CachedNativeCloudToken>;
  readonly clientMetadata: AuthClientPresentationMetadata | undefined;
  readonly forceRefresh?: boolean;
}) {
  if (input.descriptor.capabilities.accessTokenRenewal !== true) {
    return {
      token: input.trevizeToken,
      expiresAtEpochMs: null,
      fromCache: false,
    } satisfies ResolvedNativeCloudToken;
  }

  const nowMs = yield* Clock.currentTimeMillis;
  if (input.forceRefresh !== true) {
    const cached = input.tokenCache.get(input.cacheKey);
    if (cached !== undefined && cached.expiresAtEpochMs - NATIVE_TOKEN_REFRESH_SKEW_MS > nowMs) {
      return {
        token: cached.accessToken,
        expiresAtEpochMs: cached.expiresAtEpochMs,
        fromCache: true,
      } satisfies ResolvedNativeCloudToken;
    }
  }

  const exchanged = yield* bootstrapRemoteBearerSession({
    httpBaseUrl: input.httpBaseUrl,
    credential: input.trevizeToken,
    credentialType: AuthAccessTokenType,
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    ...(input.clientMetadata !== undefined ? { clientMetadata: input.clientMetadata } : {}),
  }).pipe(Effect.result);

  if (Result.isSuccess(exchanged)) {
    const issuedAtMs = yield* Clock.currentTimeMillis;
    const expiresAtEpochMs = issuedAtMs + exchanged.success.expires_in * 1_000;
    input.tokenCache.set(input.cacheKey, {
      accessToken: exchanged.success.access_token,
      expiresAtEpochMs,
    });
    return {
      token: exchanged.success.access_token,
      expiresAtEpochMs,
      fromCache: false,
    } satisfies ResolvedNativeCloudToken;
  }

  const failure = exchanged.failure;
  if (failure._tag === "EnvironmentAuthInvalidError") {
    input.tokenCache.delete(input.cacheKey);
    return yield* new ConnectionBlockedError({
      reason: "authentication",
      detail: failure.message,
      hop: "server",
      via: "direct",
    });
  }
  if (
    failure._tag === "EnvironmentRequestInvalidError" ||
    (failure._tag === "RemoteEnvironmentAuthUndeclaredStatusError" && failure.status === 404)
  ) {
    // Server does not accept access-token exchange for this credential type; reuse the bearer directly.
    return {
      token: input.trevizeToken,
      expiresAtEpochMs: null,
      fromCache: false,
    } satisfies ResolvedNativeCloudToken;
  }
  return yield* new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: failure.message,
    hop: "server",
    via: "direct",
  });
});

function buildNativeCloudCatalogEntry(cloudServer: {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
}): ConnectionCatalogEntry {
  return {
    target: new BearerConnectionTarget({
      environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: TREVIZE_CLOUD_LABEL,
      connectionId: TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID,
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        httpBaseUrl: cloudServer.httpBaseUrl,
        wsBaseUrl: cloudServer.wsBaseUrl,
      }),
    ),
    enabled: true,
  };
}

/**
 * Wraps a `ConnectionDriver` so `trevize-cloud` connects natively via T3's stock
 * remote transport when `cloudServerUrl` is configured and reachable, routing
 * each RPC method by server advertisement with runtime adapter fallback.
 */
export const decorateConnectionDriverForTrevizeCloud: (
  base: ConnectionDriverService,
  options?: TrevizeCloudDriverOptions,
) => Effect.Effect<
  ConnectionDriverService,
  never,
  HttpClient.HttpClient | ConnectionCredentialStore.ConnectionCredentialStore
> = Effect.fn("clientRuntime.trevize.decorateConnectionDriver")(function* (
  base: ConnectionDriverService,
  options?: TrevizeCloudDriverOptions,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const credentialStore = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const wakeups = yield* Effect.serviceOption(Wakeups.ConnectionWakeups);
  const presentation = yield* Effect.serviceOption(ClientCapabilities.ClientPresentation);
  const nativeTokenCache = new Map<string, CachedNativeCloudToken>();

  const focusWakeups = Option.map(wakeups, (service) =>
    service.changes.pipe(
      Stream.filter((event) => event === "application-active" || event === "application-focused"),
    ),
  );

  const clientMetadata = Option.match(presentation, {
    onNone: () => undefined,
    onSome: (service) => service.metadata,
  });

  const probeNativeDescriptor = (httpBaseUrl: string) =>
    fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      timeoutMs: options?.descriptorTimeoutMs ?? NATIVE_DESCRIPTOR_PROBE_TIMEOUT_MS,
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.option,
      Effect.map((descriptor): Option.Option<ExecutionEnvironmentDescriptor> => {
        if (Option.isNone(descriptor)) return Option.none();
        if (descriptor.value.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
          return Option.none();
        }
        if (orchestrationProtocolCompatibilityError(descriptor.value) !== null) {
          return Option.none();
        }
        return descriptor;
      }),
    );

  const connect: ConnectionDriverService["connect"] = (entry, reportProgress) => {
    if (entry.target.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
      return base.connect(entry, reportProgress);
    }
    return Effect.gen(function* () {
      const attemptScope = yield* Scope.Scope;
      yield* reportProgress({ stage: "preparing" });
      const bearerRoute = connectionRoutes(entry).find(
        (route) =>
          Option.isSome(route.profile) && route.profile.value._tag === "BearerConnectionProfile",
      );
      const profile =
        bearerRoute !== undefined &&
        Option.isSome(bearerRoute.profile) &&
        bearerRoute.profile.value._tag === "BearerConnectionProfile"
          ? bearerRoute.profile.value
          : null;
      if (profile === null) {
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          detail: "Trevize Cloud is missing its API URL configuration.",
        });
      }
      const storedToken = yield* loadTrevizeApiKey().pipe(
        Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentialStore),
      );
      const routeCredential = yield* credentialStore.get(profile.connectionId);
      const token = Option.match(storedToken, {
        onSome: (value) => value,
        onNone: () =>
          Option.isSome(routeCredential) &&
          routeCredential.value._tag === "BearerConnectionCredential"
            ? routeCredential.value.token
            : null,
      });
      if (token === null || token.trim().length === 0) {
        return yield* new ConnectionBlockedError({
          reason: "authentication",
          detail: "Sign in to Trevize to connect Trevize Cloud.",
        });
      }

      const apiConfig = cloudApiConfigFromPrepared({ httpBaseUrl: profile.httpBaseUrl, token });
      const rawCloudServerUrl = options?.getCloudServerUrl?.() ?? null;
      const cloudServer = normalizeCloudServerUrl(rawCloudServerUrl);
      const adapterOverrides = options?.getAdapterOverrides?.() ?? [];
      const forceAllAdapter = adapterOverrides.includes("all");

      const makeAdapterFallbackSession = () =>
        makeTrevizeCloudSession({
          config: apiConfig,
          ...(Option.isSome(focusWakeups) ? { wakeups: focusWakeups.value } : {}),
          ...(options?.wakeProgressRef ? { wakeProgressRef: options.wakeProgressRef } : {}),
          ...(options?.projectWorkspacesRef
            ? { projectWorkspacesRef: options.projectWorkspacesRef }
            : {}),
          ...(rawCloudServerUrl !== null ? { cloudServerUrl: rawCloudServerUrl } : {}),
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Scope.provide(attemptScope),
        );

      if (!forceAllAdapter && cloudServer !== null) {
        const descriptorOption = yield* probeNativeDescriptor(cloudServer.httpBaseUrl);
        if (Option.isSome(descriptorOption)) {
          const descriptor = descriptorOption.value;
          const cacheKey = `${cloudServer.httpBaseUrl}\0${principalIdForApiConfig(apiConfig)}`;

          const openNativeLease = Effect.fnUntraced(function* (forceRefresh: boolean) {
            const resolvedToken = yield* resolveNativeCloudBearerToken({
              httpBaseUrl: cloudServer.httpBaseUrl,
              trevizeToken: token,
              descriptor,
              cacheKey,
              tokenCache: nativeTokenCache,
              clientMetadata,
              forceRefresh,
            }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));

            yield* credentialStore.put(
              TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID,
              new BearerConnectionCredential({ token: resolvedToken.token }),
            );

            const nativeEntry = buildNativeCloudCatalogEntry(cloudServer);
            const lease = yield* base.connect(nativeEntry, (progress) =>
              progress.stage === "preparing"
                ? reportProgress(progress)
                : reportProgress({
                    ...progress,
                    prepared: {
                      ...progress.prepared,
                      target: entry.target,
                      descriptor: progress.prepared.descriptor ?? descriptor,
                    },
                  }),
            );
            return { lease, resolvedToken };
          });

          let connected = yield* openNativeLease(false).pipe(Effect.result);
          if (
            Result.isFailure(connected) &&
            connected.failure._tag === "ConnectionBlockedError" &&
            connected.failure.reason === "authentication" &&
            nativeTokenCache.has(cacheKey)
          ) {
            nativeTokenCache.delete(cacheKey);
            connected = yield* openNativeLease(true).pipe(Effect.result);
          }

          if (Result.isFailure(connected)) {
            return yield* connected.failure;
          }

          const { lease: nativeLease, resolvedToken } = connected.success;

          // Renew exchanged bearer tokens before expiry so long-lived HTTP/WS operations stay valid.
          if (resolvedToken.expiresAtEpochMs !== null) {
            yield* Effect.gen(function* () {
              let currentExpiresAt = resolvedToken.expiresAtEpochMs!;
              for (;;) {
                const nowMs = yield* Clock.currentTimeMillis;
                const delayMs = Math.max(
                  MIN_NATIVE_TOKEN_RENEWAL_SLEEP_MS,
                  currentExpiresAt - NATIVE_TOKEN_REFRESH_SKEW_MS - nowMs,
                );
                yield* Effect.sleep(Duration.millis(delayMs));
                const renewed = yield* resolveNativeCloudBearerToken({
                  httpBaseUrl: cloudServer.httpBaseUrl,
                  trevizeToken: token,
                  descriptor,
                  cacheKey,
                  tokenCache: nativeTokenCache,
                  clientMetadata,
                  forceRefresh: true,
                }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient), Effect.result);
                if (Result.isFailure(renewed)) {
                  if (renewed.failure._tag === "ConnectionBlockedError") {
                    return;
                  }
                  yield* Effect.logWarning("Could not renew the Trevize Cloud bearer token.", {
                    error: renewed.failure,
                  });
                  continue;
                }
                yield* credentialStore.put(
                  TREVIZE_CLOUD_NATIVE_CREDENTIAL_ID,
                  new BearerConnectionCredential({ token: renewed.success.token }),
                );
                if (renewed.success.expiresAtEpochMs === null) return;
                currentExpiresAt = renewed.success.expiresAtEpochMs;
              }
            }).pipe(Effect.forkScoped);
          }

          const syncWorkspaces =
            options?.projectWorkspacesRef !== undefined
              ? () =>
                  syncCloudProjectWorkspaces(apiConfig, options.projectWorkspacesRef!).pipe(
                    Effect.provideService(HttpClient.HttpClient, httpClient),
                    Effect.ignore,
                  )
              : undefined;

          if (syncWorkspaces !== undefined) {
            yield* syncWorkspaces().pipe(Effect.forkScoped);
          }

          const nativeInitialConfig = yield* nativeLease.session.initialConfig;
          const effectiveDescriptor = nativeLease.prepared.descriptor ?? descriptor;
          const routedSession = yield* createRoutedCloudSession({
            nativeSession: nativeLease.session,
            advertisement: {
              descriptor: effectiveDescriptor,
              serverConfig: nativeInitialConfig,
            },
            adapterOverrides,
            getAdapterSession: makeAdapterFallbackSession,
            ...(options?.projectWorkspacesRef !== undefined
              ? { projectWorkspacesRef: options.projectWorkspacesRef }
              : {}),
            ...(syncWorkspaces !== undefined ? { syncProjectWorkspaces: syncWorkspaces } : {}),
            ...(options?.onRouteDecision !== undefined
              ? { onRouteDecision: options.onRouteDecision }
              : {}),
          });

          const prepared: PreparedConnection = {
            ...nativeLease.prepared,
            target: entry.target,
            descriptor: effectiveDescriptor,
          };

          return {
            prepared,
            session: routedSession,
            refusedRouteIds: nativeLease.refusedRouteIds,
          };
        }
      }

      // Adapter fallback when cloudServerUrl is unset, unreachable, or overridden via "all".
      const prepared: PreparedConnection = {
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        httpBaseUrl: profile.httpBaseUrl,
        socketUrl: profile.wsBaseUrl,
        httpAuthorization: { _tag: "Bearer", token },
        target: entry.target,
      };
      yield* reportProgress({ stage: "opening", prepared });
      const session = yield* makeAdapterFallbackSession();
      yield* reportProgress({ stage: "synchronizing", prepared, session });
      yield* session.ready;
      return {
        prepared,
        session,
        refusedRouteIds: [],
      };
    });
  };

  const preflight: ConnectionDriverService["preflight"] = (entry, route) => {
    if (entry.target.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID) {
      return Effect.succeed("ready" as const);
    }
    return base.preflight(entry, route);
  };

  const checkHost: ConnectionDriverService["checkHost"] = (prepared) => {
    if (prepared.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID) {
      return prepared.descriptor !== undefined
        ? base.checkHost(prepared)
        : Effect.succeed("answered" as const);
    }
    return base.checkHost(prepared);
  };

  return ConnectionDriver.ConnectionDriver.of({
    connect,
    preflight,
    checkHost,
  });
});

/**
 * Uses the native HTTP shell snapshot loader when `trevize-cloud` is connected
 * natively (carries a server descriptor) and `orchestrationReads` is not
 * overridden to the adapter. Otherwise returns `Option.none()` so shell state
 * reads from the adapter session's `subscribeShell` stream.
 */
export function decorateShellSnapshotLoaderForTrevizeCloud(
  base: ShellSnapshotLoaderService,
  options?: Pick<TrevizeCloudDriverOptions, "getAdapterOverrides">,
): ShellSnapshotLoaderService {
  return ShellSnapshotLoader.ShellSnapshotLoader.of({
    load: Effect.fn("ShellSnapshotLoader.trevizeCloud.load")((prepared, loadOptions) => {
      if (prepared.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
        return base.load(prepared, loadOptions);
      }
      const adapterOverrides = options?.getAdapterOverrides?.();
      return shouldUseNativeCloudHttpReads({
        descriptor: prepared.descriptor,
        ...(adapterOverrides !== undefined ? { adapterOverrides } : {}),
      })
        ? base.load(prepared, loadOptions)
        : Effect.succeedNone;
    }),
  });
}

/**
 * Uses the native HTTP bounded thread snapshot loader when `trevize-cloud` is
 * connected natively and `orchestrationReads` is not overridden to the adapter.
 * Otherwise returns `{ _tag: "unavailable" }` so thread state reads from the
 * adapter session's `subscribeThread` SSE stream.
 */
export function decorateBoundedThreadSnapshotLoaderForTrevizeCloud(
  base: ThreadSnapshotLoaderService,
  options?: Pick<TrevizeCloudDriverOptions, "getAdapterOverrides">,
): ThreadSnapshotLoaderService {
  return ThreadSnapshotLoader.ThreadSnapshotLoader.of({
    load: Effect.fn("ThreadSnapshotLoader.trevizeCloud.load")((prepared, threadId, loadOptions) => {
      if (prepared.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
        return base.load(prepared, threadId, loadOptions);
      }
      const adapterOverrides = options?.getAdapterOverrides?.();
      return shouldUseNativeCloudHttpReads({
        descriptor: prepared.descriptor,
        ...(adapterOverrides !== undefined ? { adapterOverrides } : {}),
      })
        ? base.load(prepared, threadId, loadOptions)
        : Effect.succeed({ _tag: "unavailable" as const });
    }),
  });
}

export function layerShellSnapshotLoaderWithTrevizeCloudOptions(
  options?: Pick<TrevizeCloudDriverOptions, "getAdapterOverrides">,
): Layer.Layer<ShellSnapshotLoader.ShellSnapshotLoader, never, HttpClient.HttpClient> {
  return Layer.effect(
    ShellSnapshotLoader.ShellSnapshotLoader,
    Effect.map(ShellSnapshotLoader.ShellSnapshotLoader, (base) =>
      decorateShellSnapshotLoaderForTrevizeCloud(base, options),
    ),
  ).pipe(Layer.provide(ShellSnapshotLoader.layer));
}

export function layerBoundedThreadSnapshotLoaderWithTrevizeCloudOptions(
  options?: Pick<TrevizeCloudDriverOptions, "getAdapterOverrides">,
): Layer.Layer<ThreadSnapshotLoader.ThreadSnapshotLoader, never, HttpClient.HttpClient> {
  return Layer.effect(
    ThreadSnapshotLoader.ThreadSnapshotLoader,
    Effect.map(ThreadSnapshotLoader.ThreadSnapshotLoader, (base) =>
      decorateBoundedThreadSnapshotLoaderForTrevizeCloud(base, options),
    ),
  ).pipe(Layer.provide(BoundedThreadSnapshotLoader.layer));
}

export const layerShellSnapshotLoaderWithTrevizeCloud: Layer.Layer<
  ShellSnapshotLoader.ShellSnapshotLoader,
  never,
  HttpClient.HttpClient
> = layerShellSnapshotLoaderWithTrevizeCloudOptions();

export const layerBoundedThreadSnapshotLoaderWithTrevizeCloud: Layer.Layer<
  ThreadSnapshotLoader.ThreadSnapshotLoader,
  never,
  HttpClient.HttpClient
> = layerBoundedThreadSnapshotLoaderWithTrevizeCloudOptions();

/**
 * Rewrites `httpBaseUrl` for `trevize-cloud` PR diff fetches to the configured
 * Trevize Cloud server URL when running in adapter mode. Native connections
 * already carry the cloud server URL and bearer token and pass through unchanged.
 */
export function decoratePullRequestDiffLoaderForTrevizeCloud(
  base: PullRequestDiffLoaderService,
  options?: Pick<TrevizeCloudDriverOptions, "getCloudServerUrl">,
): PullRequestDiffLoaderService {
  return PullRequestDiffLoader.PullRequestDiffLoader.of({
    load: Effect.fn("PullRequestDiffLoader.trevizeCloud.load")((prepared, input) => {
      if (prepared.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
        return base.load(prepared, input);
      }
      if (prepared.descriptor !== undefined) {
        return base.load(prepared, input);
      }
      const normalized = normalizeCloudServerUrl(options?.getCloudServerUrl?.() ?? null);
      if (normalized === null) {
        return base.load(prepared, input);
      }
      return base.load({ ...prepared, httpBaseUrl: normalized.httpBaseUrl }, input);
    }),
  });
}

export function layerPullRequestDiffLoaderWithTrevizeCloud(
  options?: Pick<TrevizeCloudDriverOptions, "getCloudServerUrl">,
): Layer.Layer<PullRequestDiffLoader.PullRequestDiffLoader, never, HttpClient.HttpClient> {
  return Layer.effect(
    PullRequestDiffLoader.PullRequestDiffLoader,
    Effect.map(PullRequestDiffLoader.PullRequestDiffLoader, (base) =>
      decoratePullRequestDiffLoaderForTrevizeCloud(base, options),
    ),
  ).pipe(Layer.provide(PullRequestDiffLoader.layer));
}
