---
name: trevize-upstream-sync
description: Merge a new upstream T3 Code release tag into the Trevize fork. Covers picking the tag, a dry-run conflict check, resolving the conflicts we keep hitting, verification, and the PR. Use when upstream tags a release or when asked to sync, update, or catch up with upstream. Add what you learn to the log at the end.
---

# Trevize upstream sync

Trevize is a fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code). We sync on
**stable upstream release tags** (`vX.Y.Z`), not upstream `main` and not `-preview`/`-nightly` tags.
Tags are points upstream has shipped and tested, and they make our releases easy to explain
("Trevize = T3 Code vX.Y.Z + our changes"). If we need an upstream fix between tags,
cherry-pick that commit instead of moving to `main`.

Sync every stable tag. Skipping releases makes the merge grow faster than linearly,
mostly in the connection layer and `ChatView`.

## 1. Pick the tag and dry-run

The `upstream` remote points at `https://github.com/pingdotgg/t3code.git`. Fetching takes
minutes (thousands of tags), so run it in the background.

```bash
git fetch upstream --tags
git tag -l 'v*' --sort=-v:refname | grep -vE 'preview|nightly' | head -3   # latest stable tags
MB=$(git merge-base main <tag>)
git rev-list --count $MB..<tag>                                  # upstream commits to take in
git merge-tree --write-tree --name-only main <tag> | sed -n '2,/^$/p'   # conflicting files, no checkout touched
```

Report the commit count and the conflict list to the maintainer before starting if it looks
unusually large.

## 2. Merge in a worktree

Never merge in the main checkout; it often has uncommitted work.

```bash
git worktree add -b trevize/sync-<tag> ../trevize-code-sync-<tag> main
cd ../trevize-code-sync-<tag>
git merge --no-ff --no-commit <tag>
vp i        # needed for typecheck and route generation; never hand-resolve pnpm-lock.yaml
```

## 3. Resolve conflicts

Pattern by pattern, the conflicts we have seen:

- **Branding** (`apps/desktop/package.json`, `DesktopAppIdentity.test.ts`,
  `DesktopPreReadyPlatform.test.ts`, `apps/web/index.html`, `T3Wordmark.tsx`,
  `scripts/build-desktop-artifact*`). Take upstream's side, then swap "T3 Code" for "Trevize".
  Follow upstream's stage-label changes (Alpha → Beta in v0.1.0; the
  `DesktopAppStageLabel` contract enforces it). Keep `productName` as plain `"Trevize"` so
  install and userdata paths stay stable. Only rebrand places the fork already rebranded;
  `electron-launcher.mjs` still says T3 Code on purpose.
- **Web and mobile copy** is renamed at build time by `scripts/lib/trevize-brand.cjs` (a Vite
  transform on web, a Babel plugin on mobile), so take upstream's strings and catalogs as they
  are. After the catalogs change, run `node scripts/trevize-brand-aliases.ts` (its test fails
  until you do), or translations of renamed strings fall back to English.
- **Auto-merged upstream branding.** New upstream code merges cleanly and still says
  "T3 Code" in places we brand (e.g. a new protocol assertion in
  `build-desktop-artifact.test.ts`). Failing tests point at these; also run
  `git diff main -- scripts/build-desktop-artifact* | grep '"T3 Code'`.
- **`apps/web/src/routeTree.gen.ts`.** Take theirs, then regenerate so our routes
  (`_chat.spaces.$spaceId`) come back:

  ```bash
  git checkout --theirs apps/web/src/routeTree.gen.ts
  cd apps/web
  G=$(ls -d ../../node_modules/.pnpm/@tanstack+router-generator@*/node_modules/@tanstack/router-generator | tail -1)
  node --input-type=module -e "import {Generator,getConfig} from '$G/dist/esm/index.js'; await new Generator({config:getConfig({autoCodeSplitting:true},process.cwd()),root:process.cwd()}).run()"
  grep -c spaces src/routeTree.gen.ts   # must be > 0
  ```

- **Both sides added code at the same spot** (tests in `rightPanelStore.test.ts`,
  `connection/onboarding.test.ts`, `connection/registry.test.ts`; JSX in `routes/_chat.tsx`).
  Keep both. Watch the closing lines (`});`, `}).pipe(...)`) that git leaves outside the hunk;
  ours usually needs them repeated before theirs starts.
- **Our feature in upstream-owned code** (`Sidebar.tsx` hides space environments,
  `ChatView.tsx` `titleRow` and the Trevize wake hook, `connection/routes.ts` route-learning
  opt-out). Keep our behavior and adopt upstream's new names and props around it
  (e.g. `ChatHeader` callbacks became `...Stable`). Drop variables upstream stopped using.
- **Upstream moved or deleted the file our change lived in.** Big hunks where one side is
  a whole block and the other is empty usually mean upstream split, moved, or deleted the
  code. Take theirs, then re-apply the fork's delta (`git diff <previous tag> main -- <file>`)
  wherever the code went. In v0.1.6: `LegacySidebar.tsx` was deleted (only `Sidebar.tsx`
  remains); user rows moved to `chat/TimelineUserMessageRow.tsx` and
  `chat/UserMessageContextChips.tsx`; right-panel content to
  `chat/RightPanelSurfaceContent.tsx`; `SavedBackendListRow` to
  `settings/SavedEnvironmentRows.tsx`. Tests upstream deleted (it prunes low-signal tests
  in bulk) stay deleted, even when we had rebranded them.
- **`git checkout --theirs <file>` takes the whole file, not just the conflicting hunks.**
  Only use it where that is the intent (`routeTree.gen.ts`). To take upstream's side of one
  hunk, edit the markers; `git checkout -m <file>` recreates them if you went too far. In
  v0.1.7 this silently dropped our desktop branding, which the identity tests caught.
- **Relay (`infra/relay`).** Trevize runs its own relay on Neon with Better Auth sign-in.
  Upstream's Clerk and PlanetScale code stays in place, unused, so their changes merge
  cleanly. Our side lives in `src/neonDb.ts` and `src/auth/AccountTokens.ts`, plus small
  hooks marked `// Trevize:` in `alchemy.run.ts`, `worker.ts`, `Config.ts` and
  `http/Api.ts`. On conflict, keep the hooks (Neon providers, `NeonDb.RelayHyperdrive`,
  `accountAuth`, optional `CLERK_*`) and take upstream's code around them. If upstream
  changes `db.ts`'s Drizzle schema or migrations setup, mirror it in `neonDb.ts`.
- **T3 Connect sign-in (clients).** T3 Connect signs in with the Trevize account, not
  Clerk. The account lives in `client-runtime/src/trevize/account.ts`, wrapped by
  `apps/web/src/cloud/trevizeAccount.ts` and `apps/mobile/src/features/cloud/trevizeAccount.ts`,
  which export a `useAuth` with Clerk's shape. Upstream files that read Clerk only swap
  their import to that module (marked `// Trevize:`). When upstream adds a new
  `useAuth`/`getToken` caller, point it at the Trevize module, and drop Clerk template
  options (`resolveRelayClerkTokenOptions`) from `getToken` calls. Clerk-only UI
  (`clerk.openSignIn`, `UserButton`, `openUserProfile`, native `AuthView`) has Trevize
  replacements in `useT3ConnectAuthPrompt`, `T3ConnectSidebarSignIn`,
  `T3ConnectAccountPages` and mobile `SettingsAuthRouteScreen`; keep ours. The
  `t3 connect` CLI uses Clerk only when a Clerk key is configured
  (`cloudCliOAuthConfig` in `apps/server/src/cloud/publicConfig.ts`), otherwise the
  Trevize device flow in `CliTokenManager.ts`.
- **i18n (since v0.1.8).** Upstream translates all UI copy with `gt-react` /
  `gt-react-native` (rules in `docs/internals/i18n.md`), so most hunks are upstream wrapping
  the same strings ours changed. Keep our text and apply their wrapper (`<T>`, `gt()`,
  `resolve(msg())`, `m(msg())`); helpers like `resolveEnvModeLabel` now take a resolver, and
  constant-table labels are `msg()` descriptors that render through `m(label)`.
- **Clerk load-failure UI.** Upstream's `clerk/clerkLoadFailure.ts` calls `useClerk()`, which
  throws without a Clerk provider. Ours is a stub that never reports a failure; keep it so
  upstream callers (`HostedEmptyState`, `WelcomePage`, `ApproveAgentSurface`) stay unchanged.
  In v0.1.11 `WelcomeWizard.tsx` became `WelcomePage.tsx` and `ApproveAgentSurface.tsx` and
  `UseInAnotherAppDialog.tsx` were new `useAuth` callers; grep for `@clerk/react` after
  every merge.
- **CI runners** (`.github/workflows/ci.yml`). The fork has no Blacksmith runners, so ours
  uses `ubuntu-24.04` and `macos-latest`. Keep our `runs-on` lines; a `blacksmith-*` runner
  leaves the job queued until GitHub cancels it after 72 hours. Then run
  `git grep -n 'runs-on: blacksmith' -- .github/workflows/ci.yml` to catch jobs upstream
  added. Other workflows are disabled in the repository settings; a workflow file upstream
  adds starts out enabled, so check `gh workflow list --repo trevize-dev/trevize-code` after
  the merge.
- **Mechanics.** With 30+ conflicts, a small script that resolves hunk N as
  ours/theirs/both/custom text beats hand edits. Keep it outside the worktree.

## 4. Fix breakage outside the conflicts

Clean merges still break. Seen so far:

- Upstream removes an import once its own usage is gone, but our code still uses it
  (`isLearned` in `connection/registry.ts`).
- Upstream changes or deletes helpers that `apps/web/src/trevize/*` calls
  (`applyProviderInstanceSettings` gained `projectId`; `sortProviderInstanceEntries` became
  `providerInstanceEntriesFor`; `deriveActivePlanState` is gone, so read
  `projection.plans` directly). Copy how upstream's own callers adapted. Typecheck finds these.
- Test doubles of upstream services drift (`EnvironmentRegistry` lost `registerPlatform`
  and gained `assertKnownAddress`), and so do test helpers (`eventuallyState` became
  `awaitState`).
- Upstream keeps adding lint rules (v0.1.6: React Compiler `no-manual-memo`,
  `no-unreasoned-state-sync`, `no-low-value-comments`, `prefer-effect-fn`) and CI lints the
  whole repo, so every fork file must meet them, not just the ones the merge touched. Run
  `vp run check` at the root and fix all errors in this PR. Kept effects get
  `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <what it syncs and why>`.
- Upstream makes helpers stricter. In v0.1.11 `decodeRelayJwt` became an Effect and rejects
  malformed base64url, so fork callers needed `Effect.option` and our test JWTs needed
  unpadded segments and a real base64url signature. `searchableSetting` became the
  `useSearchableSetting()` hook, with `msg()` titles in the search table.
- Upstream tests with hard-coded dates rot (v0.1.6: usage fixtures fell out of the 92-day
  window). If a test fails in a file the fork never touched, look for an upstream fix after
  the tag (`git log <tag>..upstream/main -- <file>`) and cherry-pick it with `-x`.

## 5. Verify

Typecheck per package. CI fails on Effect plugin diagnostics (`error TS377…`) too, so treat
every `error TS` line as real:

```bash
for p in packages/contracts packages/client-runtime apps/web apps/desktop apps/server apps/mobile; do
  echo "### $p"; (cd $p && ../../node_modules/.bin/effect-tsgo tsrs --noEmit 2>&1 | grep 'error TS')
done
```

Run every test file the fork touches, per package. After the merge, `git diff <tag> HEAD` is
exactly the fork's delta. Use bash: zsh doesn't word-split `$files`.

```bash
bash -c 'git diff --name-only <tag> HEAD | grep -E "\.test\.tsx?$" | while read f; do [ -f "$f" ] && echo $f; done > /tmp/tests.txt
for pkg in apps/desktop apps/web packages/client-runtime; do
  files=$(grep "^$pkg/" /tmp/tests.txt | sed "s#^$pkg/##"); echo "### $pkg"
  (cd $pkg && vp test run $files 2>&1 | grep -E "FAIL|Test Files|Tests ")
done
vp test run scripts/build-desktop-artifact.test.ts 2>&1 | grep -E "FAIL|Tests "'
```

Known macOS-only failures, not merge-related:

- `DesktopUserData.test.ts` "preserves Windows credential keys from Trevize": "Trevize" and
  "trevize" are the same directory on a case-insensitive disk.
- `build-desktop-artifact.test.ts` "skips the primary native probe for cross-architecture
  Windows payloads": fails on unmodified upstream too.
- `pinnedRuntime.test.ts` "symlinked home" and `build-npm-launcher.test.ts` "publishes a
  launcher…": macOS temp dirs resolve to `/private/var`; both fail on unmodified upstream too.
- `*.browser.test.tsx` need Playwright browsers (`npx playwright install`); CI runs them.

To check whether a failure is upstream's, copy the pristine files from the tag next to ours
under a temporary name, run them, and delete them.

The commit hook runs `vp lint` and knip on staged files, so the merge commit itself has to be
lint-clean. If lint fails, knip reports failed too because the run is cancelled; rerun
`vp run knip:check` on its own to see if it really fails. Run `vp run i18n:generate` in
`apps/web` and `apps/mobile` after wrapping new copy.

Run `vp run check` at the root (format, lint and typecheck, as CI's `vpr check`); it must
report 0 errors. Plain `vp lint` fails with "Unknown plugin: 'effecttsgo'" since v0.1.17; wrap it
as `node_modules/.bin/effect-tsgo vp lint`. Packages no longer have a `typecheck` script. The commit
hook runs `vp fmt`. After pushing, check `gh pr checks`; the PR isn't done until CI is green.

## 6. Commit and PR

Commit as `chore: merge upstream T3 Code <tag>`. Push and open a PR into `main` only when the
maintainer asks. Title `chore: sync with upstream T3 Code <tag>`; the body lists how each
group of conflicts was resolved, the fixes outside the conflicts, and verification results,
including known failures.

Before finishing, add anything new you learned to the log below and update the sections above
if a pattern changed. Prune entries that no longer apply.

## Log

- **v0.1.0 (2026-10-17).** First tag sync; we had diverged since 2026-10-08 (574 upstream
  commits). 14 conflicts, plus two breakages outside the conflicts (`isLearned` import,
  NewSpaceDialog signatures). Upstream renamed Alpha → Beta. PR #12.
- **v0.1.6 (2026-11-03).** 3,071 upstream commits, 33 conflicts. Most came from upstream
  deleting tests and moving code (see "moved or deleted" above). HTTPS-paired tokens no longer
  go over plain HTTP, so route tests need HTTPS sample addresses. New lint rules and Effect
  diagnostics turned CI red across ten untouched Trevize files; fixed in the same PR. A dated
  usage test needed upstream's clock-pinning fix cherry-picked.
- **v0.1.7 (2026-11-05).** 659 upstream commits, 5 conflicts: upstream dropped `linuxWmClass`
  (take theirs, hunk only), split `UserMessageRow` (our agent-update check moved into
  `UserMessageContent`), new `CommandPalette` imports, and the route tree. No breakage outside
  the conflicts. `DesktopLinuxUrlHandler` theme-icon tests also fail on macOS (case-only
  filename pair), same as unmodified upstream.
- **v0.1.11 (2026-11-20).** Skipped v0.1.8–v0.1.10: 3,275 upstream commits, 40 conflicts, mostly
  upstream's i18n pass over files we touched (see "i18n" above). New upstream features: issue
  tracker integration (an issue right-panel tab beside our `space` tab) and preview tunnels to
  an environment's loopback ports. The new `no-untranslated-copy` rule flagged ~280 strings in
  fork-only files, wrapped in the merge commit. Desktop `StartupWMClass` now follows Electron's
  WM class (`dev.trevize.Code`).
- **v0.1.12 (2026-11-25).** 1,092 upstream commits, 34 conflicts. Upstream renamed the
  `side-chat` right-panel surface to `thread` (plus `linked-thread`); `space` sits beside them.
  Telemetry became `Config.option` + `DO_NOT_TRACK`; keep `enabledByDefault = false`. Both sides
  had added `useEnvironmentScopeDenied` (keep upstream's). `remoteOpen` now takes `routes`, so
  `gatewayOnly` derives from them. Web browser tests (CI only) caught fork code under upstream
  mocks: tests mocking `@clerk/react` `useAuth` also need `cloud/trevizeAccount` mocked, tests
  that stub `useAtomValue` need `useSpaces` mocked, and `reactCompilerCoverage` rejects
  `try`/`finally` in fork components. Run `vp test run --project browser` on new upstream
  browser tests that render fork code before pushing.
- **upstream/main `8ec6425010` (2026-12-02).** 2,295 upstream commits (pulled in for multi-repo
  fixes #44399, #46654, #47234), 47 conflicting files (26 code/docs, 20 i18n catalogs, lockfile).
  Upstream migrated `gt-react`, `gt-react-native`, and `gt-i18n` from call syntax `gt("…", {})` /
  `$context` to tagged template literals ``gt`…` `` / ``msg({ context })`…` `` and `MFunctionType`
  to `M`, requiring updates across ~25 fork files and regenerating catalogs (upstream also added
  Polish `pl.json`). Upstream added `workflow-run` right-panel surface beside `space`/`desktop`,
  switched tooltips to `SharedTooltipTrigger`/`ThreadHoverCardTrigger`, added `setLabel` to
  `EnvironmentRegistry`, and added `--github-token` draft preview release lookups that hardcoded
  `pingdotgg/t3code` (`update.ts`) and `v${version}` (`pinnedRuntime.ts`). `SavedEnvironmentRows.browser.test.tsx`
  was a new `@clerk/react` mock needing `~/cloud/trevizeAccount`. On macOS, `packages/ssh/src/tunnel.test.ts`
  `names missing gzip` fails because `bsdtar` uses built-in zlib, and `scripts/build-desktop-artifact.test.ts`
  needs a non-dotfile `TMPDIR` (e.g. `TMPDIR=/tmp`) so `@electron/asar` unpacks native binaries.
- **v0.1.15 (2026-12-09).** 1,310 upstream commits (`8ec6425010..v0.1.15`), 61 conflicting files
  (35 code/test, 22 i18n catalogs, 3 deleted Android splash PNGs, lockfile). PR #46 had been
  squash-merged into `main`, losing `8ec6425010` as a parent; recorded it first with
  `git merge --no-ff -s ours 8ec6425010` before merging `v0.1.15` (merge sync PRs with a real merge
  commit, never squash). Upstream removed `setLabel` from `EnvironmentRegistry` and added
  `followServerLabel`, `relayGeneration`, and `setPinned` (update `trevize/sync.test.ts`), added
  `isElectron` chunk preloading to `apps/web/src/main.tsx`, added `wireTransferBenchmark.integration.test.ts`
  (needs `RemoteDesktopService` mock), added `BranchToolbarEnvironmentSelector.browser.test.tsx`
  (needs `~/trevize/cloudSessions` mock), added Linux `/xdg/<appId>/open-url` wrapper (rebrand
  `DesktopPreReadyPlatform.test.ts`), and redacted `T3_RELEASE_BASE_URL_SHOWN` in
  `packages/ssh/src/tunnel.ts`. Upstream's bulk test pruning removed the last callers of 4
  unused-in-fork upstream items (`clerkAppearance.ts`, `@clerk/electron` in `apps/web`,
  `connectCliSignInRedirectUrl`, `isCiEnvironment`), ignored in `knip.jsonc`. Also update
  `apps/mobile-nitro/src/features/settings/environmentUpdate.logic.test.ts` to use `trevize-v`
  tags. New upstream workflow `mobile-nitro-cd.yml` added.
- **v0.1.17 (2026-12-20).** Skipped v0.1.16: 3,922 upstream commits, 133 conflicting files (22 i18n
  catalogs, lockfile, ~105 code). Catalogs resolved by a key-level three-way JSON merge
  (`git show :1:/:2:/:3:`), then `i18n:generate`. Four agents split the code conflicts by area
  (server/relay, client-runtime/mobile, web shell, web chat); give each its own scratch folder, as
  they overwrote each other's scripts in a shared one. Upstream removed the global `m` from
  `i18n/messages` (use `useMessages()` / `getMessages()`, `mFallback` → `mSource`), moved
  `client-runtime` `threads.ts` into `environmentThreads.ts` with `ThreadSyncError`, moved the
  config stream into `EnvironmentServers`, split `ws.ts` into RPC groups, replaced mobile
  `SettingsAuthRouteScreen` with `features/cloud/AccountView.tsx` (rewritten for Trevize sign-in),
  added `onboarding/DesktopSignInStep.tsx` (`useClerk()`, guarded) and relay `IdentityProvider.ts`
  (uses `verifyAccountToken` with `accountAuth`), and encrypts alchemy state with AWS KMS (dropped;
  `@alchemy.run/aws` ignored in knip). New lint rules `no-mock-soup-in-tests`,
  `require-suppression-reason` and `require-error-cause` flagged ~40 fork spots; two low-value fork
  tests were deleted (`trevizeCloudDriver.test.ts`, `InboxSidebar.browser.test.tsx`).
