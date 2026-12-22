import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { Connection, type ConnectionTarget } from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { PullRequestDiffLoader } from "@t3tools/client-runtime/state/pull-requests";
import type { ServerConfigSubscriptionOptions } from "@t3tools/client-runtime/state/server";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  ThreadHistoryController,
} from "@t3tools/client-runtime/state/threads";
import {
  TrevizeCloudDriver,
  type TrevizeCloudSession,
  TrevizePullRequestStandIn,
  TrevizeSync,
  TrevizeThreadMirror,
} from "@t3tools/client-runtime/trevize";
import type { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import { isGuestPage } from "../guestPage";
import { isLocalEnvironmentDisabled } from "../localEnvironment";

import * as Runtime from "../lib/runtime";
import * as BackgroundActivityReporter from "../lib/backgroundActivityReporter";
import {
  layerTrevizeSettingsStore,
  readStoredTrevizeSettings,
  resolveStoredTrevizeCloudServerUrl,
} from "../trevize/settingsStore";
import * as ConnectionPlatform from "./platform";

/** Only the local machine's environment feeds theme palettes; skip remote theme streams unless local is off and host lookup runs asynchronously. */
export function shouldSubscribeEnvironmentThemes(target: ConnectionTarget): boolean {
  return target._tag === "PrimaryConnectionTarget" || isLocalEnvironmentDisabled();
}

export const WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS = {
  keybindingsOverridesOnly: true,
  sparseSettings: true,
  environmentThemes: shouldSubscribeEnvironmentThemes,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
} satisfies ServerConfigSubscriptionOptions;

const layerProvidedConnectionPlatform = ConnectionPlatform.layer.pipe(Layer.provide(Runtime.layer));

export const cloudProjectWorkspacesRef: SubscriptionRef.SubscriptionRef<
  ReadonlyMap<ProjectId, TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo>
> = Effect.runSync(
  SubscriptionRef.make<
    ReadonlyMap<ProjectId, TrevizeCloudSession.TrevizeCloudProjectWorkspaceInfo>
  >(new Map()),
);

const getTrevizeCloudServerUrl = (): string => resolveStoredTrevizeCloudServerUrl();

const getTrevizeCloudAdapterOverrides = () => readStoredTrevizeSettings().cloudAdapterOverrides;

const layerSnapshotLoader = Layer.mergeAll(
  BoundedThreadSnapshotLoader.layer,
  ShellSnapshotLoader.layer,
  ThreadHistoryController.layer,
  PullRequestDiffLoader.layer,
  Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
  TrevizeThreadMirror.layer.pipe(Layer.provide(layerTrevizeSettingsStore)),
  TrevizePullRequestStandIn.layer.pipe(Layer.provide(layerTrevizeSettingsStore)),
);

const layerClientState = ClientState.layer();

type ConnectionLayerSource =
  | typeof layerClientState
  | typeof Connection.layer
  | typeof layerSnapshotLoader
  | typeof Runtime.layer
  | typeof ConnectionPlatform.layer
  | typeof BackgroundActivityReporter.layerObserver
  | typeof BackgroundActivityReporter.layer
  | typeof TrevizeSync.layer;

const layerProvidedClientConnection = layerClientState.pipe(
  Layer.provideMerge(layerSnapshotLoader),
  Layer.provideMerge(
    Connection.layerWithOptions({
      ...WEB_SERVER_CONFIG_SUBSCRIPTION_OPTIONS,
      pingInterval: "10 seconds",
      decorateDriver: (base) =>
        TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud(base, {
          getCloudServerUrl: getTrevizeCloudServerUrl,
          getAdapterOverrides: getTrevizeCloudAdapterOverrides,
          projectWorkspacesRef: cloudProjectWorkspacesRef,
        }),
    }),
  ),
  Layer.provideMerge(
    Layer.mergeAll(
      Runtime.layer,
      layerProvidedConnectionPlatform,
      BackgroundActivityReporter.layerObserver,
    ),
  ),
);

const layerConnection = Layer.mergeAll(
  BackgroundActivityReporter.layer,
  // Owns Trevize Cloud environment discovery for the app's lifetime.
  TrevizeSync.layer.pipe(Layer.provide(layerTrevizeSettingsStore)),
).pipe(Layer.provideMerge(layerProvidedClientConnection));

export type ConnectionRuntimeServices = Layer.Success<ConnectionLayerSource>;
export type ConnectionRuntimeError = Layer.Error<ConnectionLayerSource>;
export type ConnectionAtomRuntime = Atom.AtomRuntime<
  ConnectionRuntimeServices,
  ConnectionRuntimeError
>;

let extensionServicesLayer: Layer.Layer<never, never, ConnectionRuntimeServices> | null = null;

/** Registers optional extension client services before the connection runtime initializes. */
export function registerAppExtensionServicesLayer(
  layer: Layer.Layer<never, never, ConnectionRuntimeServices> | undefined,
): void {
  extensionServicesLayer = layer ?? null;
}

/**
 * A guest has no session here. Building the connection would open the page origin's environment
 * with whatever cookie this browser holds, plus every environment saved in it, so on the guest
 * page the runtime fails to build and every atom on it keeps its empty value.
 */
const layerForPage = Layer.unwrap(
  Effect.suspend(() => {
    if (isGuestPage()) {
      return Effect.die(new Error("The guest page has no environment connection."));
    }
    const resolved: Layer.Layer<
      Layer.Success<ConnectionLayerSource>,
      Layer.Error<ConnectionLayerSource>
    > = extensionServicesLayer
      ? extensionServicesLayer.pipe(Layer.provideMerge(layerConnection))
      : layerConnection;
    return Effect.succeed(resolved);
  }),
);

export const connectionAtomRuntime: ConnectionAtomRuntime = Atom.runtime(layerForPage);
