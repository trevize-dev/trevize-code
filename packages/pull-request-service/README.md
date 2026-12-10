# `@t3tools/pull-request-service`

Extracted pull-request domain service, read cache, and provider registry.

## Multi-Tenant Isolation

`PullRequestService` and its providers (such as `makeCloudGitHubPullRequestProvider` in `@t3tools/source-control-github/server/pullRequests`) maintain host-keyed, single-tenant mutable state:

- `viewersByHost`
- diff `held` maps
- ETag / validator caches
- `searchCoverage`
- quota caches
- refresh `PubSub`s

In multi-tenant servers, you **must instantiate `PullRequestService` and its providers per user/tenant**. Never share an instance across users.
