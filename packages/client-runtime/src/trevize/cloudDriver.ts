import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as SubscriptionRef from "effect/SubscriptionRef";
import type { ProjectId, ThreadId } from "@t3tools/contracts";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  type PreparedConnection,
} from "../connection/model.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as ConnectionDriver from "../connection/driver.ts";
import { connectionRoutes } from "../connection/routes.ts";
import * as Wakeups from "../connection/wakeups.ts";
import * as BoundedThreadSnapshotLoader from "../state/boundedThreadSnapshotHttp.ts";
import * as PullRequestDiffLoader from "../state/pullRequestDiffHttp.ts";
import * as ShellSnapshotLoader from "../state/shellSnapshotHttp.ts";
import * as ThreadSnapshotLoader from "../state/threadSnapshotHttp.ts";
import { normalizeTrevizeBaseUrl } from "./api.ts";
import {
  TREVIZE_CLOUD_CONNECTION_ID,
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
} from "./cloudProjection.ts";
import {
  cloudApiConfigFromPrepared,
  makeTrevizeCloudSession,
  normalizeCloudServerUrl,
  type TrevizeCloudProjectWorkspaceInfo,
  type TrevizeCloudWakeProgress,
} from "./cloudSession.ts";
import { loadTrevizeApiKey } from "./connect.ts";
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

/**
 * The platform registration of the virtual `trevize-cloud` environment: present
 * while `cloudAdapter` is on and a Trevize credential is stored.
 */
export const loadTrevizeCloudRegistration = Effect.fn(
  "clientRuntime.trevize.loadCloudRegistration",
)(function* (settings: Pick<TrevizeClientSettings, "baseUrl" | "cloudAdapter">) {
  if (!settings.cloudAdapter) return Option.none<BearerConnectionRegistration>();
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
}

/**
 * Wraps a `ConnectionDriver` so the virtual `trevize-cloud` environment connects
 * through `makeTrevizeCloudSession` instead of opening a WebSocket or fetching
 * an environment descriptor. Every other environment passes through untouched.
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

  const focusWakeups = Option.map(wakeups, (service) =>
    service.changes.pipe(
      Stream.filter((event) => event === "application-active" || event === "application-focused"),
    ),
  );

  const connect: ConnectionDriverService["connect"] = (entry, reportProgress) => {
    if (entry.target.environmentId !== TREVIZE_CLOUD_ENVIRONMENT_ID) {
      return base.connect(entry, reportProgress);
    }
    return Effect.gen(function* () {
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
      const prepared: PreparedConnection = {
        environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID,
        label: TREVIZE_CLOUD_LABEL,
        httpBaseUrl: profile.httpBaseUrl,
        socketUrl: profile.wsBaseUrl,
        httpAuthorization: { _tag: "Bearer", token },
        target: entry.target,
      };
      yield* reportProgress({ stage: "opening", prepared });
      const cloudServerUrl = options?.getCloudServerUrl?.() ?? null;
      const session = yield* makeTrevizeCloudSession({
        config: cloudApiConfigFromPrepared({ httpBaseUrl: profile.httpBaseUrl, token }),
        ...(Option.isSome(focusWakeups) ? { wakeups: focusWakeups.value } : {}),
        ...(options?.wakeProgressRef ? { wakeProgressRef: options.wakeProgressRef } : {}),
        ...(options?.projectWorkspacesRef
          ? { projectWorkspacesRef: options.projectWorkspacesRef }
          : {}),
        ...(cloudServerUrl !== null ? { cloudServerUrl } : {}),
      }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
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
      return Effect.succeed("answered" as const);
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
 * Returns `Option.none()` for `trevize-cloud` so shell state always reads from
 * the virtual session's `subscribeShell` stream instead of calling the HTTP
 * snapshot endpoint.
 */
export function decorateShellSnapshotLoaderForTrevizeCloud(
  base: ShellSnapshotLoaderService,
): ShellSnapshotLoaderService {
  return ShellSnapshotLoader.ShellSnapshotLoader.of({
    load: Effect.fn("ShellSnapshotLoader.trevizeCloud.load")((prepared, options) =>
      prepared.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID
        ? Effect.succeedNone
        : base.load(prepared, options),
    ),
  });
}

/**
 * Returns `{ _tag: "unavailable" }` for `trevize-cloud` so thread state always
 * reads from the virtual session's `subscribeThread` SSE stream instead of
 * calling the HTTP bounded snapshot endpoint.
 */
export function decorateBoundedThreadSnapshotLoaderForTrevizeCloud(
  base: ThreadSnapshotLoaderService,
): ThreadSnapshotLoaderService {
  return ThreadSnapshotLoader.ThreadSnapshotLoader.of({
    load: Effect.fn("ThreadSnapshotLoader.trevizeCloud.load")((prepared, threadId) =>
      prepared.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID
        ? Effect.succeed({ _tag: "unavailable" as const })
        : base.load(prepared, threadId),
    ),
  });
}

export const layerShellSnapshotLoaderWithTrevizeCloud: Layer.Layer<
  ShellSnapshotLoader.ShellSnapshotLoader,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  ShellSnapshotLoader.ShellSnapshotLoader,
  Effect.map(ShellSnapshotLoader.ShellSnapshotLoader, decorateShellSnapshotLoaderForTrevizeCloud),
).pipe(Layer.provide(ShellSnapshotLoader.layer));

export const layerBoundedThreadSnapshotLoaderWithTrevizeCloud: Layer.Layer<
  ThreadSnapshotLoader.ThreadSnapshotLoader,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  ThreadSnapshotLoader.ThreadSnapshotLoader,
  Effect.map(
    ThreadSnapshotLoader.ThreadSnapshotLoader,
    decorateBoundedThreadSnapshotLoaderForTrevizeCloud,
  ),
).pipe(Layer.provide(BoundedThreadSnapshotLoader.layer));

/**
 * Rewrites `httpBaseUrl` for `trevize-cloud` PR diff fetches to the configured
 * Trevize Cloud server URL. Other environments and unconfigured cloud setups
 * pass through unchanged.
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
