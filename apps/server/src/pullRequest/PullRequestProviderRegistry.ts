import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  PullRequestProviderRegistry,
  fromProviders,
} from "@t3tools/pull-request-service/PullRequestProviderRegistry";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";

export { PullRequestProviderRegistry, fromProviders };

/** @public */
export const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  return PullRequestProviderRegistry.of({
    get: Effect.fn("PullRequestProviderRegistry.get")((kind) =>
      drivers.get(kind).pipe(Effect.map((instance) => instance?.pullRequests ?? null)),
    ),
    loaded: () => drivers.loaded().flatMap((instance) => instance.pullRequests ?? []),
  });
});

export const layer = Layer.effect(PullRequestProviderRegistry, make).pipe(
  Layer.provide(BuiltInDrivers.layer),
);
