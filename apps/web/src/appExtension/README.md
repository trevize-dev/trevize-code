# Web Application Extension Interface (`#app-extension`)

This directory defines the narrow, build-time extension boundary used to compose the private Trevize team features (in `trevize-cloud`) into the public Code client without editing mirrored Code components. There is one layout: an extension adds pages to it and never replaces it.

## Build-Time Resolution

Only `apps/web/src/appExtension/activeExtension.ts` imports `#app-extension`:

- **Public build (default):** `#app-extension` resolves to `./src/appExtension/defaultExtension.ts`, which exports `appExtension = {}`. No private modules are referenced, loaded, or bundled, and the public build runs without any Trevize account or private packages.
- **Commercial build (override):** Set `TREVIZE_APP_EXTENSION` to either a package specifier (for example `@trevize/ui/app-extension`) or a file path (relative to `apps/web` or absolute), or pass `modulePath` to `appExtensionPlugin(...)` in `apps/web/vite.config.ts`.
  - `apps/web/vite/appExtension.ts` handles `#app-extension` across `vp dev`, `vp build`, `vp preview`, and Vitest (`unit` and `browser`).
  - If an override is supplied and cannot be resolved, the build fails loudly instead of silently falling back to the public default.
  - TypeScript type-checking validates the commercial entry module directly against `AppExtension` / `AppExtensionFactory` from `apps/web/src/appExtension/types.ts` (and commercial tsconfigs may override `compilerOptions.paths["#app-extension"]` if desired).
  - Never use runtime feature flags as the separation boundary between public and commercial code.

## Contract Guarantees

The host owns authentication bootstrap, `HostedSignInGate`, the TanStack Router instance, `connectionAtomRuntime`, `appAtomRegistry`, environment connections, Trevize Cloud settings storage and app lifecycle services.

### Module Entry Contract (`AppExtensionModule`)

An `#app-extension` module may export either:

- **`createAppExtension(host: AppHostServices): AppExtension`** (recommended): factory invoked once during `startAppServices()` before atoms subscribe to `connectionAtomRuntime`. When both `createAppExtension` and `appExtension` are exported, `createAppExtension` takes precedence.
- **`appExtension: AppExtension`**: static extension object for modules that do not need host services (used by the public default `{}`).

Because `connection/runtime.ts`, `rpc/atomRegistry.ts`, `cloud/trevizeAccount.ts` and `trevize/settingsStore.ts` never import `#app-extension` or `appExtension/*`, passing `AppHostServices` into `createAppExtension(host)` from `activeExtension.ts` avoids chunk/module cycles while letting `appInit.tsx` register `extension.servicesLayer` before `connectionAtomRuntime` initializes its `layerForPage`.

### Host Services (`AppHostServices`)

`createAppExtension(host)` receives a read-only bundle of host services so extensions never import internal web app paths:

1. `connectionAtomRuntime`: shared Effect `Atom.AtomRuntime<ConnectionRuntimeServices, ConnectionRuntimeError>` backed by the host connection layer.
2. `atomRegistry`: shared `AtomRegistry` mounted at the app root.
3. `getCloudConnectionSettings()`: read-only accessor returning `{ cloudServerUrl: string | null }` (stored setting falling back to the build default).
4. `getAuthenticatedUserId()` / `authenticatedUserIdAtom`: the signed-in Trevize Cloud user's stable id, from the host's existing Trevize account state (`cloud/trevizeAccount.ts`). `null` when signed out or when running public Code without a Trevize account.

### Extension Contributions (`AppExtension`)

Every contributed component receives `host.navigation` (`openHome`, `openWorkspace`, `openThread`, `openSettings`). An extension may contribute only:

1. `WorkspaceRoute`: handles `/workspace` and `/workspace/$workspace/$` links (shared thread URLs, links from email or Slack) inside Code's layout, receiving `{ host, workspace, splat }`. It checks access and then replaces itself with the real page, so app tabs and the settings return location ignore these URLs. It may use `React.lazy`; the host wraps it in `Suspense`. The public build says it cannot open the link.
2. `workspaceSettings`: the settings pages every workspace has. Each renders inside Code's settings at `/settings/workspace/$workspace/$pageId` and receives `{ host, workspace }`. Write only to that `workspace`: the sidebar's view is a filter and says nothing about where a change belongs. With one workspace the pages follow Code's own groups; with several, a rail beside the menu picks whose settings show. In the public build the route shows "not available in this build".
3. `inboxSource`: an optional reactive source (`{ itemsAtom }`) supplying platform Inbox items (such as reviews requested and mentions). Each item has a stable `id`, `revision`, `reason` (`"review" | "question" | "approval" | "failed" | "mention"`), `title`, optional `projectName`, `workspaceId`, `occurredAt` ISO timestamp, optional `threadRef`, `open(host)`, and optional `markDone()`. The host merges these with items derived from local and cloud thread shells; a loading or failing source never hides other items. When `markDone` is omitted, the host tracks done state locally keyed by `(id, revision)`. The public build supplies no source.
4. `servicesLayer`: an Effect `Layer<never, never, ConnectionRuntimeServices>` merged into `connectionAtomRuntime` at app startup before atoms subscribe (skipped on `/guest`).

## Guidance for Upstream Merges

- Keep private product UI, contracts, and client services in private workspace packages (`trevize-ui`, `trevize-client`, `trevize-contracts`) behind `#app-extension`.
- Do not import Code's sidebar, chat components, connection runtime, settings store, or internal stores from the commercial UI; extend `AppExtension` / `AppHostServices` / `AppHostContext` in `trevize-code` first when a new boundary interaction is genuinely needed.
- Public CI runs `node apps/web/scripts/verify-public-artifacts.ts` after the web build to verify that neither bundles nor source maps reference private packages or non-public extension modules.
