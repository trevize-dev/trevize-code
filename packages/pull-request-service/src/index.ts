/**
 * Instantiate `PullRequestService` and its read cache per user/tenant in multi-tenant servers:
 * `viewersByHost`, diff `held` maps, ETag/validator caches, `searchCoverage`, quota caches, and refresh PubSubs are single-tenant.
 */
export * from "./ports.ts";
export { PullRequestProviderRegistry, fromProviders } from "./PullRequestProviderRegistry.ts";
export {
  PullRequestReadCache,
  make as makePullRequestReadCache,
  layerMemory as layerPullRequestReadCacheMemory,
} from "./PullRequestReadCache.ts";
export {
  PullRequestService,
  make as makePullRequestService,
  layer as layerPullRequestService,
  isHeadSha,
  type PullRequestError,
  type PullRequestMergeEvent,
  type SupportedProject,
} from "./PullRequestService.ts";
export { toChangeBreakdown } from "./pullRequestChangeBreakdown.ts";
export { ownPullRequestRepositories, pullRequestSyncKey } from "./pullRequestSyncKey.ts";
export * as ViewedFiles from "./pullRequestViewedFiles.ts";
