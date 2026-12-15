# Web Application Extension Interface (`#app-extension`)

This directory defines the narrow, build-time extension boundary used to compose a commercial application (such as Trevize workspace mode in `trevize-cloud`) on top of the public Code client without editing mirrored Code components.

## Build-Time Resolution

The web host imports `#app-extension`:

- **Public build (default):** `#app-extension` resolves to `./src/appExtension/defaultExtension.ts`, which exports `appExtension = {}`. No private modules are referenced, loaded, or bundled, and the public build runs without any Trevize account or private packages.
- **Commercial build (override):** Set `TREVIZE_APP_EXTENSION` to either a package specifier (for example `@trevize/ui/app-extension`) or a file path (relative to `apps/web` or absolute), or pass `modulePath` to `appExtensionPlugin(...)` in `apps/web/vite.config.ts`.
  - `apps/web/vite/appExtension.ts` handles `#app-extension` across `vp dev`, `vp build`, `vp preview`, and Vitest (`unit` and `browser`).
  - If an override is supplied and cannot be resolved, the build fails loudly instead of silently falling back to the public default.
  - TypeScript type-checking validates the commercial entry module directly against `AppExtension` from `apps/web/src/appExtension/types.ts` (and commercial tsconfigs may override `compilerOptions.paths["#app-extension"]` if desired).
  - Never use runtime feature flags as the separation boundary between public and commercial code.

## Contract Guarantees

The host owns authentication bootstrap, `HostedSignInGate`, the TanStack Router instance, `connectionAtomRuntime`, environment connections, and app lifecycle services.

The reserved workspace route prefix is exported once as `WORKSPACE_ROUTE_PREFIX` (`"/workspace"`):

- `/workspace` (`apps/web/src/routes/workspace.index.tsx`): bare workspace entry handed to the extension with `workspace: null` and `splat: ""` so it can redirect to the user's last or default workspace.
- `/workspace/$workspace/$` (`apps/web/src/routes/workspace.$workspace.$.tsx`): workspace subtree handed to the extension with the typed `workspace` slug param and the remaining `splat` path.
- In the public build, both routes render a lightweight "Not available in this build" fallback without loading private code.

An extension module exports `appExtension: AppExtension` and may contribute only:

1. `Shell`: optional React shell mounted instead of Code's `CommandPalette` and `AppSidebarLayout` for `/workspace` and `/workspace/$workspace/*` routes, after shared sign-in/auth bootstrap.
2. `WorkspaceRoute`: optional React subtree mounted under `/workspace` and `/workspace/$workspace/$`, receiving `{ host, workspace, splat }`. Both `Shell` and `WorkspaceRoute` may use `React.lazy` for on-demand loading; the host wraps them in `Suspense`.
3. `modeSwitchActions`: optional mode-switch actions surfaced in Code's sidebar utility menu.
4. `settingsDestinations`: optional settings destinations surfaced in Code's settings sidebar navigation.
5. `servicesLayer`: optional Effect `Layer<never, never, ConnectionRuntimeServices>` merged into `connectionAtomRuntime` at app startup before atoms subscribe (skipped on `/guest`).

### Session & Location Preservation

- Switching between Code routes and `/workspace` routes keeps the root router, `AppAtomRegistryProvider`, `connectionAtomRuntime`, environment connections, and Code app tabs alive.
- `startModeLocationTracking` remembers the last Code location and the last `/workspace` location independently; `host.navigation.switchMode("code")` restores the previous Code thread/view, and `host.navigation.switchMode("workspace")` restores the previous workspace location (or `/workspace` if none has been visited yet).
- Cross-mode navigation uses stable references (`ScopedThreadRef`, `ScopedProjectRef`, workspace slugs) through `host.navigation.openWorkspace`, `host.navigation.openThread`, `host.navigation.openProject`, and `host.navigation.openSettings`.

## Guidance for Upstream Merges

- Keep private product UI, contracts, and client services in private workspace packages (`trevize-ui`, `trevize-client`, `trevize-contracts`) behind `#app-extension`.
- Do not import Code's sidebar, chat components, or internal stores from the commercial UI; extend `AppExtension` / `AppHostContext` in `trevize-code` first when a new boundary interaction is genuinely needed.
- Public CI runs `node apps/web/scripts/verify-public-artifacts.ts` after the web build to verify that neither bundles nor source maps reference private packages or non-public extension modules.
