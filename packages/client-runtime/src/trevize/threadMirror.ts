import {
  ORCHESTRATION_PROTOCOL_VERSION,
  OrchestrationV2ThreadStreamItem,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { getThreadHistory } from "./api.ts";
import { loadTrevizeApiKey } from "./connect.ts";
import { managedTrevizeEnvironmentIds, TrevizeSettingsStore } from "./sync.ts";

const decodeItems = Schema.decodeUnknownEffect(
  Schema.toCodecJson(Schema.Array(OrchestrationV2ThreadStreamItem)),
);

/**
 * Trevize keeps a copy of every cloud thread's events, readable while its sandbox sleeps.
 * Reading it never wakes the sandbox.
 */
export const layer = Layer.effect(
  ClientCapabilities.ThreadEventMirror,
  Effect.gen(function* () {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const settingsStore = yield* TrevizeSettingsStore;
    const context = yield* Effect.context<
      ConnectionCredentialStore.ConnectionCredentialStore | HttpClient.HttpClient
    >();

    const load = Effect.fn("TrevizeThreadMirror.load")(
      function* (input: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly afterSequence: number;
      }) {
        const settings = yield* settingsStore.get;
        const saved = [...(yield* SubscriptionRef.get(registry.entries)).values()];
        const managed = managedTrevizeEnvironmentIds(saved, settings.managedOrigins);
        if (!managed.includes(input.environmentId)) return [];
        const apiKey = yield* loadTrevizeApiKey();
        if (Option.isNone(apiKey)) return [];
        const history = yield* getThreadHistory(
          { baseUrl: settings.baseUrl, apiKey: apiKey.value },
          input.threadId,
          { after: input.afterSequence },
        );
        if (history.protocolVersion !== ORCHESTRATION_PROTOCOL_VERSION) return [];
        return yield* decodeItems(history.items.map(({ item }) => item));
      },
      (effect, input) =>
        effect.pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not read the thread from Trevize.").pipe(
              Effect.annotateLogs({
                environmentId: input.environmentId,
                threadId: input.threadId,
                ...safeErrorLogAttributes(error),
              }),
              Effect.as<ReadonlyArray<OrchestrationV2ThreadStreamItem>>([]),
            ),
          ),
          Effect.provideContext(context),
        ),
    );
    return { load };
  }),
);
