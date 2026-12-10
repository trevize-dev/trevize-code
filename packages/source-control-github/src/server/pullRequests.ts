import { SourceControlProviderKind, SourceControlSignInError } from "@t3tools/contracts";
import { withOwnServices } from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubHttpClient from "./GitHubHttpClient.ts";
import * as GitHubPullRequestApi from "./GitHubPullRequestApi.ts";
import * as GitHubPullRequestProvider from "./GitHubPullRequestProvider.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

export {
  GitHubAppAccess,
  GitHubAppSignIn,
  GitHubCredentials,
  GitHubHttpClient,
  GitHubPullRequestApi,
  GitHubPullRequestProvider,
  GitHubQuota,
  GitHubRequestPolicy,
  GitHubRest,
};

const GITHUB_KIND = SourceControlProviderKind.make("github");

export const layerNoopGitHubAppSignIn = Layer.succeed(GitHubAppSignIn.GitHubAppSignIn, {
  enabled: false,
  token: Effect.fn("GitHubAppSignIn.noop.token")(() => Effect.succeedNone),
  invalidate: Effect.fn("GitHubAppSignIn.noop.invalidate")(() => Effect.void),
  start: Effect.fn("GitHubAppSignIn.noop.start")(function* (host) {
    return yield* new SourceControlSignInError({
      provider: GITHUB_KIND,
      host,
      reason: "unsupported",
      detail: "GitHub App sign-in is not available in this environment.",
    });
  }),
  wait: Effect.fn("GitHubAppSignIn.noop.wait")(function* (host) {
    return yield* new SourceControlSignInError({
      provider: GITHUB_KIND,
      host,
      reason: "unsupported",
      detail: "GitHub App sign-in is not available in this environment.",
    });
  }),
  cancel: Effect.fn("GitHubAppSignIn.noop.cancel")(() => Effect.void),
});

const cloudPullRequestServices = GitHubPullRequestApi.layer.pipe(
  Layer.provideMerge(GitHubAppAccess.layer),
  Layer.provideMerge(GitHubRest.layer),
  Layer.provideMerge(GitHubRequestPolicy.layer),
  Layer.provideMerge(GitHubQuota.layer),
  Layer.provideMerge(layerNoopGitHubAppSignIn),
);

/**
 * Cloud `PullRequestProviderApi` using caller-provided `GitHubCredentials` and no-op `GitHubAppSignIn`.
 * Instantiate per user/tenant in multi-tenant servers: host-keyed caches (`viewersByHost`, diffs, ETags, `searchCoverage`, quotas, refresh PubSubs) are single-tenant.
 */
export const makeCloudGitHubPullRequestProvider = withOwnServices(
  GitHubPullRequestProvider.make,
  cloudPullRequestServices,
);
