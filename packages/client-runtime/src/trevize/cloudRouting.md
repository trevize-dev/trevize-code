# Trevize Cloud Native Environment Routing

`trevize-cloud` connects to the Trevize Cloud server using T3's stock remote-environment transport (`/.well-known/t3/environment`, `/oauth/token` RFC 8693 bearer exchange, `/api/auth/session`, `/api/auth/websocket-ticket/:use`, `/ws` T3 RPC, and `/api/orchestration/*` + `/api/pull-requests/diff` HTTP reads).

Every RPC method is routed by the explicit, typed table in [`cloudRouting.ts`](./cloudRouting.ts) (`CLOUD_RPC_ROUTING_TABLE`). Each operation has **exactly one authoritative target** (`"native"` or `"adapter"`) — there is no double dispatch.

---

## Routing Table

Routing decisions (`resolveCloudRpcRoute`) are strictly driven by server capability/config advertisement (plus an optional explicit `supportedMethods` set) and runtime overrides:

1. Unlisted methods fall through to `"adapter"` (`unlisted-method`).
2. If no native advertisement is present, route to `"adapter"` (`no-native-session`).
3. If `TrevizeClientSettings.cloudAdapterOverrides` includes `"all"` or the method's group, route to `"adapter"` (`override-adapter`).
4. If `descriptor.orchestrationProtocolVersion !== ORCHESTRATION_PROTOCOL_VERSION` or the server's explicit `supportedMethods` omits the method, route to `"adapter"` (`not-advertised`).
5. Otherwise, if `entry.isAdvertised(ad)` returns `true`, route to `"native"` (`native-advertised`); else route to `"adapter"` (`not-advertised` for native-parity groups, `adapter-only` for non-parity groups).

| Group                 | Methods                                                                                                                                                                                           | Kind           | Write    | Default Target                                                       | Native Advertisement Predicate                                                                                                                  | Status        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `core`                | `server.probe`                                                                                                                                                                                    | unary          | no       | native                                                               | `protocolCompatible && capabilities.connectionProbe`                                                                                            | Native parity |
| `core`                | `server.getConfig`, `server.subscribeConfig`                                                                                                                                                      | unary / stream | no       | native                                                               | `protocolCompatible`                                                                                                                            | Native parity |
| `providers`           | `server.refreshProviders`                                                                                                                                                                         | unary          | no       | native                                                               | `protocolCompatible && capabilities.providerWorkspaceSnapshotsOnDemand`                                                                         | Native parity |
| `orchestrationReads`  | `orchestration.v2.subscribeShell`                                                                                                                                                                 | stream         | no       | native                                                               | `protocolCompatible && serverConfig.shellResumeCompletionMarker`                                                                                | Native parity |
| `orchestrationReads`  | `orchestration.v2.getArchivedShellSnapshot`, `orchestration.v2.getThreadTitles`, `orchestration.v2.getThreadProjection`, `orchestration.v2.getTurnItem`                                           | unary          | no       | native                                                               | `protocolCompatible && serverConfig.threadSnapshotPagination`                                                                                   | Native parity |
| `orchestrationReads`  | `orchestration.v2.getThreadLinkMetadata`                                                                                                                                                          | unary          | no       | native                                                               | `protocolCompatible && serverConfig.threadLinkMetadata`                                                                                         | Native parity |
| `orchestrationReads`  | `orchestration.v2.subscribeThread`                                                                                                                                                                | stream         | no       | native                                                               | `protocolCompatible && serverConfig.threadResumeCompletionMarker`                                                                               | Native parity |
| `orchestrationWrites` | `orchestration.v2.launchThread`, `orchestration.v2.dispatchCommand`                                                                                                                               | unary          | yes      | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `orchestrationWrites` | `orchestration.v2.forceStopThread`                                                                                                                                                                | unary          | yes      | native                                                               | `protocolCompatible && capabilities.threadForceStop`                                                                                            | Native parity |
| `orchestrationWrites` | `projects.mutate`                                                                                                                                                                                 | unary          | yes      | native                                                               | `protocolCompatible && capabilities.threadStop && capabilities.repositoryIdentity`                                                              | Native parity |
| `worktreeSetup`       | `orchestration.subscribeWorktreeSetup`                                                                                                                                                            | stream         | no       | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `terminal`            | `terminal.open`, `terminal.write`, `terminal.resize`, `terminal.clear`, `terminal.close`                                                                                                          | unary          | yes      | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `terminal`            | `terminal.attach` (write), `terminal.observe` (read)                                                                                                                                              | stream         | yes / no | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `projectFiles`        | `projects.readFile`, `projects.listEntries`, `projects.searchContents`, `projects.searchEntries`                                                                                                  | unary          | no       | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `gitVcs`              | `git.runStackedAction` (stream), `git.preparePullRequestThread`, `vcs.pull`, `vcs.createRef`, `vcs.switchRef`, `vcs.init`                                                                         | unary / stream | yes      | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `gitVcs`              | `git.resolvePullRequest`, `vcs.refreshStatus`, `vcs.listRefs`, `vcs.refreshBranch`, `vcs.subscribeStatus` (stream), `vcs.subscribeBranch` (stream)                                                | unary / stream | no       | native                                                               | `protocolCompatible && capabilities.threadStop`                                                                                                 | Native parity |
| `pullRequests`        | All 35 `pullRequests.*` RPCs (`pullRequests.subscribeRefreshes` and `pullRequests.subscribeLinkedThreadRefreshes` are streams; 12 mutation methods are writes; merge is policy-gated server-side) | unary / stream | mixed    | native                                                               | `protocolCompatible && capabilities.pullRequests` (plus `capabilities.linkedThreadRefreshes` for `pullRequests.subscribeLinkedThreadRefreshes`) | Native parity |
| `attachments`         | `attachments.createUploadUrl`, `attachments.delete`, `assets.createUrl`, `assets.persistChatAttachments`                                                                                          | unary          | yes      | adapter (native once `capabilities.attachmentUploads` is advertised) | `protocolCompatible && capabilities.attachmentUploads`                                                                                          | Adapter-only  |
| `settings`            | `server.getSettings`, `server.updateSettings`, `server.upsertKeybinding`, `server.removeKeybinding`, `server.getProviderRuntimeModeLimits`                                                        | unary          | mixed    | adapter                                                              | `false`                                                                                                                                         | Adapter-only  |
| `diffs`               | `orchestration.getTurnDiff`, `orchestration.getFullThreadDiff`                                                                                                                                    | unary          | no       | adapter                                                              | `false`                                                                                                                                         | Adapter-only  |

### HTTP Read Endpoints (Always Native)

Shell snapshots (`GET /api/orchestration/shell`), bounded thread snapshots / history / transcripts (`GET /api/orchestration/threads/:id/{bounded,history,transcript}`), and pull request diffs (`POST /api/pull-requests/diff`) use T3's stock HTTP loaders (`ShellSnapshotLoader.layer`, `BoundedThreadSnapshotLoader.layer`, `PullRequestDiffLoader.layer`) with no Trevize-specific decorator.

### Pull requests of a sleeping sandbox

While a Trevize-managed sandbox is not connected, `trevize-cloud` answers its pull request reads, writes, and diffs (`TrevizePullRequestStandIn`, used by `state/pullRequestStandIn.ts`), without waking it. The request keeps the sandbox's project id, which the hosted server does not know, so it always carries the host for the server to find the repository by. Review guides stay with the sandbox that keeps them. Once the sandbox connects, it answers for itself again.

---

## Retired Adapter Paths

The following client-side adapter code had full native server parity and was deleted:

- **Virtual REST/SSE session (`cloudSession.ts`):**
  - `makeTrevizeCloudSession` and all client-side workspace/project/task polling loops (`POLL_INTERVAL_MS`, `syncCloudSnapshot`).
  - Client-side SSE thread streaming (`subscribeThread` / `streamTaskEvents`), cursor tracking, and synthetic live state reconciliation.
  - Client-side REST command translation (`launchThread`, `dispatchCommand`, `forceStopThread`, `projects.mutate`) and sandbox wake retry / synthetic `subscribeWorktreeSetup` stream (`wakeProgressRef`).
  - Client-side per-project provider fetch (`server.refreshProviders` REST proxy).
  - Separate pull-request WebSocket proxy client (`createCloudPullRequestClient`).
- **Client-side projection & synthetic config (`cloudProjection.ts`):**
  - `projectTrevizeTaskToThread`, `projectTrevizeProjectToShell`, `projectTrevizeProviders`, synthetic `ServerConfig` / `ExecutionEnvironmentDescriptor` builders, and `CloudThreadDecodeError` / `CloudThreadProtocolMismatchError`.
- **Client-side durable message-id rewriting (`messageIds.ts`, `messageIds.test.ts`):**
  - Deleted entirely; durable message-id rewriting is now owned by the native cloud server.
- **Transport-specific workarounds (`cloudDriver.ts`, `state/session.ts`, `apps/{web,mobile}/src/connection/runtime.ts`):**
  - Removed `TREVIZE_CLOUD_SESSION_STATE` synthetic session bypass in `packages/client-runtime/src/state/session.ts` (real `GET /api/auth/session` is always used).
  - Removed `decorateShellSnapshotLoaderForTrevizeCloud`, `decorateBoundedThreadSnapshotLoaderForTrevizeCloud`, and `decoratePullRequestDiffLoaderForTrevizeCloud` HTTP loader wrappers.
  - Removed `cloudDriver.ts` fallback to `makeTrevizeCloudSession` and legacy `checkHost` shortcut.

Public Trevize REST API helpers in [`api.ts`](./api.ts) remain intact for CLI paths, workspace ownership metadata (`syncCloudProjectWorkspaces`), handoff, and `#app-extension` lookups.

---

## What Remains on the Adapter

Only methods without native cloud-server parity remain handled by `makeTrevizeCloudAdapterClient()` in [`cloudSession.ts`](./cloudSession.ts):

1. **`attachments`** (`attachments.createUploadUrl`, `attachments.delete`, `assets.createUrl`, `assets.persistChatAttachments`): fails with an explicit user-facing message until the cloud server advertises `capabilities.attachmentUploads: true`.
2. **`settings`** (`server.getSettings`, `server.updateSettings`, `server.upsertKeybinding`, `server.removeKeybinding`, `server.getProviderRuntimeModeLimits`): returns `{ limits: [] }` for `server.getProviderRuntimeModeLimits` and an explicit unsupported RPC error for server-side settings/keybinding RPCs.
3. **`diffs`** (`orchestration.getTurnDiff`, `orchestration.getFullThreadDiff`): fails with an explicit unsupported RPC error until native diff endpoints are advertised.

### Capability Reporting

`resolveEffectiveCloudCapabilities` and `resolveEffectiveCloudServerConfig` in [`cloudRouting.ts`](./cloudRouting.ts) expose the cloud server's advertised capabilities directly and suppress any capability flags whose method group is forced off the native path via `cloudAdapterOverrides`. This ensures UI affordances never advertise features whose native path was disabled.

---

## Runtime Override Mechanism

Runtime overrides are stored in `TrevizeClientSettings.cloudAdapterOverrides` (`localStorage` key `t3code:trevize:v1` on web):

```json
{
  "cloudAdapterOverrides": ["pullRequests"]
}
```

Valid values are `"all"` or any group in `CLOUD_RPC_METHOD_GROUPS`:
`core`, `providers`, `orchestrationReads`, `orchestrationWrites`, `worktreeSetup`, `terminal`, `projectFiles`, `gitVcs`, `pullRequests`, `attachments`, `settings`, `diffs`.

While the retired native-parity adapter code is absent, forcing a native-parity group onto the adapter disables that group's capability flags and routes calls to `makeTrevizeCloudAdapterClient()` (which fails cleanly with an explicit unsupported error).

---

## Rollback Procedure

After the adapter-deletion commit (`4e30d29774`, `refactor(trevize): remove native-parity cloud adapter paths`) and the follow-up default cloud server URL / mobile wiring fix commit on top of it, rolling back to Commit 1's full dual-path adapter fallback reverts **both** commits together:

```bash
git revert <default-url-fix-sha> 4e30d297743021b165f6e76d0d66f1c79c0667d1
```

Reverting those commits restores:

1. The full legacy REST/SSE adapter (`makeTrevizeCloudSession`, `cloudProjection.ts`, `messageIds.ts`, HTTP snapshot/diff loader decorators, and `TREVIZE_CLOUD_SESSION_STATE`).
2. Automatic fallback to the adapter whenever `cloudServerUrl` is absent or unreachable.
3. Live per-group runtime rollback via `TrevizeClientSettings.cloudAdapterOverrides` (for example `["orchestrationWrites"]` or `["all"]`) without any rebuild or feature flag change.
