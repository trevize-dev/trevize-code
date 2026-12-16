# Web Application Extension Interface (`#app-extension`)

This directory defines the narrow, build-time extension boundary used to compose a commercial application (such as Trevize workspace mode in `trevize-cloud`) on top of the public Code client without editing mirrored Code components.

## Build-Time Resolution

Only `apps/web/src/appExtension/activeExtension.ts` imports `#app-extension`:

- **Public build (default):** `#app-extension` resolves to `./src/appExtension/defaultExtension.ts`, which exports `appExtension = {}`. No private modules are referenced, loaded, or bundled, and the public build runs without any Trevize account or private packages.
- **Commercial build (override):** Set `TREVIZE_APP_EXTENSION` to either a package specifier (for example `@trevize/ui/app-extension`) or a file path (relative to `apps/web` or absolute), or pass `modulePath` to `appExtensionPlugin(...)` in `apps/web/vite.config.ts`.
  - `apps/web/vite/appExtension.ts` handles `#app-extension` across `vp dev`, `vp build`, `vp preview`, and Vitest (`unit` and `browser`).
  - If an override is supplied and cannot be resolved, the build fails loudly instead of silently falling back to the public default.
  - TypeScript type-checking validates the commercial entry module directly against `AppExtension` / `AppExtensionFactory` from `apps/web/src/appExtension/types.ts` (and commercial tsconfigs may override `compilerOptions.paths["#app-extension"]` if desired).
  - Never use runtime feature flags as the separation boundary between public and commercial code.

## Contract Guarantees

The host owns authentication bootstrap, `HostedSignInGate`, the TanStack Router instance, `connectionAtomRuntime`, `appAtomRegistry`, environment connections, Trevize Cloud settings storage, cloud project workspace state, and app lifecycle services.

### Module Entry Contract (`AppExtensionModule`)

An `#app-extension` module may export either:

- **`createAppExtension(host: AppHostServices): AppExtension`** (recommended): factory invoked once during `startAppServices()` before atoms subscribe to `connectionAtomRuntime`. When both `createAppExtension` and `appExtension` are exported, `createAppExtension` takes precedence.
- **`appExtension: AppExtension`**: static extension object for modules that do not need host services (used by the public default `{}`).

Because `connection/runtime.ts`, `rpc/atomRegistry.ts`, `cloud/trevizeAccount.ts`, `trevize/settingsStore.ts`, and `trevize/cloudEnvironment.ts` never import `#app-extension` or `appExtension/*`, passing `AppHostServices` into `createAppExtension(host)` from `activeExtension.ts` avoids chunk/module cycles while letting `appInit.tsx` register `extension.servicesLayer` before `connectionAtomRuntime` initializes its `layerForPage`.

### Host Services (`AppHostServices`)

`createAppExtension(host)` receives a read-only bundle of host services so extensions never import internal web app paths (`~/connection/runtime`, `~/cloud/trevizeAccount`, `~/trevize/settingsStore`, `~/rpc/atomRegistry`, `~/trevize/cloudEnvironment`):

1. `connectionAtomRuntime`: shared Effect `Atom.AtomRuntime<ConnectionRuntimeServices, ConnectionRuntimeError>` backed by the host connection layer.
2. `atomRegistry`: shared `AtomRegistry` mounted at the app root.
3. `getCloudConnectionSettings()`: read-only accessor returning `{ cloudServerUrl: string | null }` (stored setting falling back to the build default).
4. `getAuthenticatedUserId()` / `authenticatedUserIdAtom`: read-only synchronous accessor and reactive atom for the signed-in Trevize Cloud user's stable id, sourced from the host's existing Trevize account state (`cloud/trevizeAccount.ts`) with no separate auth flow. Returns `null` when signed out or when running public Code without a Trevize account.
5. `cloudProjectWorkspaces`: read-only lookup from a Trevize Cloud `ProjectId` to its owning workspace `{ id, slug, name }`, offering both a reactive `.atom` and synchronous `.get(projectId)`.
6. `cloudThreads`: read-only reactive lookup over the host runtime's existing T3 environment subscriptions for Trevize Cloud threads (`threadAtom(threadId)` and `listAtom`), avoiding duplicate transports.

`AppHostContext` (passed as `host` to `Shell` and `WorkspaceRoute`) also exposes `host.getCloudProjectWorkspace(projectId)` for resolving a cloud project's owning workspace directly from React components.

### Extension Contributions (`AppExtension`)

The reserved workspace route prefix is exported once as `WORKSPACE_ROUTE_PREFIX` (`"/workspace"`):

- `/workspace` (`apps/web/src/routes/workspace.index.tsx`): bare workspace entry handed to the extension with `workspace: null` and `splat: ""` so it can redirect to the user's last or default workspace.
- `/workspace/$workspace/$` (`apps/web/src/routes/workspace.$workspace.$.tsx`): workspace subtree handed to the extension with the typed `workspace` slug param and the remaining `splat` path.
- In the public build, both routes render a lightweight "Not available in this build" fallback without loading private code.

An extension may contribute only:

1. `Shell`: optional React shell mounted instead of Code's `CommandPalette` and `AppSidebarLayout` for `/workspace` and `/workspace/$workspace/*` routes, after shared sign-in/auth bootstrap.
2. `WorkspaceRoute`: optional React subtree mounted under `/workspace` and `/workspace/$workspace/$`, receiving `{ host, workspace, splat }`. Both `Shell` and `WorkspaceRoute` may use `React.lazy` for on-demand loading; the host wraps them in `Suspense`.
3. `modeSwitchActions`: optional mode-switch actions surfaced in Code's sidebar utility menu.
4. `resourceActions`: optional pure resolver `(resource: AppResourceRef) => ReadonlyArray<AppResourceAction>` contributing explicit cross-mode actions ("Open in <mode>") to Code's thread/project context menus and thread header. Distinguishes `cloud-thread`, `local-thread`, and `cloud-project` refs; local-thread actions route through `host.navigation.openCloudContinuation` so local sessions are never silently transferred.
5. `settingsDestinations`: optional settings links (to routes outside Code's settings) surfaced in Code's settings sidebar navigation (`scope: "global"`), cloud project settings and menus (`scope: "cloud-project"`), or Code's account menu (`scope: "personal"`).
6. `settingsSection`: optional titled group of pages listed after Code's own groups in the settings sidebar. Each page renders inside Code's settings at `/settings/extension/$pageId` and receives `{ host }`; it never picks a machine or project. In the public build the route shows "not available in this build".
7. `servicesLayer`: optional Effect `Layer<never, never, ConnectionRuntimeServices>` merged into `connectionAtomRuntime` at app startup before atoms subscribe (skipped on `/guest`).

### Session & Location Preservation

- Switching between Code routes and `/workspace` routes keeps the root router, `AppAtomRegistryProvider`, `connectionAtomRuntime`, environment connections, and Code app tabs alive.
- `startModeLocationTracking` remembers the last Code location and the last `/workspace` location independently; `host.navigation.switchMode("code")` restores the previous Code thread/view, and `host.navigation.switchMode("workspace")` restores the previous workspace location (or `/workspace` if none has been visited yet).
- Cross-mode navigation uses stable references (`ScopedThreadRef`, `ScopedProjectRef`, workspace slugs) through `host.navigation.openWorkspace`, `host.navigation.openThread`, `host.navigation.openProject`, `host.navigation.openSettings`, and `host.navigation.openCloudContinuation`.

## Guidance for Upstream Merges

- Keep private product UI, contracts, and client services in private workspace packages (`trevize-ui`, `trevize-client`, `trevize-contracts`) behind `#app-extension`.
- Do not import Code's sidebar, chat components, connection runtime, settings store, or internal stores from the commercial UI; extend `AppExtension` / `AppHostServices` / `AppHostContext` in `trevize-code` first when a new boundary interaction is genuinely needed.
- Public CI runs `node apps/web/scripts/verify-public-artifacts.ts` after the web build to verify that neither bundles nor source maps reference private packages or non-public extension modules.
