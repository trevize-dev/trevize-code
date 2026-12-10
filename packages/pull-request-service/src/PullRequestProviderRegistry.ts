import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { SourceControlProviderKind } from "@t3tools/contracts";
import type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";

export class PullRequestProviderRegistry extends Context.Service<
  PullRequestProviderRegistry,
  {
    readonly get: (kind: SourceControlProviderKind) => Effect.Effect<PullRequestProviderApi | null>;
    readonly loaded: () => ReadonlyArray<PullRequestProviderApi>;
  }
>()("@t3tools/pull-request-service/PullRequestProviderRegistry") {}

export function fromProviders(
  providers: ReadonlyArray<PullRequestProviderApi>,
): PullRequestProviderRegistry["Service"] {
  const byKind = new Map(providers.map((provider) => [provider.kind, provider]));
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    loaded: () => providers,
  };
}
