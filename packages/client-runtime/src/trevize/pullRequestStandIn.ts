import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { TREVIZE_CLOUD_ENVIRONMENT_ID } from "./cloudProjection.ts";
import { managedTrevizeEnvironmentIds, TrevizeSettingsStore } from "./sync.ts";

/**
 * A pull request lives on its host, not in the sandbox, so the hosted Trevize Cloud server answers
 * for a sandbox that is asleep. Asking it never wakes the sandbox.
 */
export const layer = Layer.effect(
  ClientCapabilities.PullRequestStandIn,
  Effect.gen(function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const settingsStore = yield* TrevizeSettingsStore;
    return {
      find: Effect.fn("TrevizePullRequestStandIn.find")(function* (environmentId) {
        const entries = yield* SubscriptionRef.get(registry.entries);
        if (entries.get(TREVIZE_CLOUD_ENVIRONMENT_ID)?.enabled !== true) return null;
        const { managedOrigins } = yield* settingsStore.get;
        return managedTrevizeEnvironmentIds([...entries.values()], managedOrigins).includes(
          environmentId,
        )
          ? TREVIZE_CLOUD_ENVIRONMENT_ID
          : null;
      }),
    };
  }),
);
