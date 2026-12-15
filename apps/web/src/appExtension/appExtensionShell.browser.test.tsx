import { describe, expect, it } from "@effect/vitest";
import {
  TrevizeCloudProjection,
  TrevizeRefs,
  createTrevizeAccount,
  type TrevizeRelayTokenLookup,
} from "@t3tools/client-runtime/trevize";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { useEffect } from "react";
import { page, userEvent } from "vite-plus/test/browser";

import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { requestConfirmDialog, resetConfirmDialogForTests } from "../confirmDialog";
import { cloudProjectWorkspacesRef } from "../connection/runtime";
import * as testAppExtensionModule from "../../test/fixtures/testAppExtension";
import { TEST_EXTENSION_PROJECT_ID } from "../../test/fixtures/testAppExtension";
import { act, render } from "../../test/render";
import {
  createAppHostServices,
  createAuthenticatedUserIdAtom,
  resolveAppExtensionModule,
} from "./activeExtension";
import { appExtension as publicDefaultExtension } from "./defaultExtension";
import {
  AppExtensionShellSwitch,
  AppExtensionWorkspaceRouteView,
  AppHostProvider,
  ExtensionThreadHeaderActions,
  useAppHost,
} from "./hostContext";
import {
  WORKSPACE_ROUTE_PREFIX,
  createModeLocationMemory,
  startModeLocationTracking,
} from "./modeLocation";
import type { AppExtension, AppHostServices } from "./types";

function createTestFixtureExtension(overrides?: Partial<AppHostServices>): AppExtension {
  return resolveAppExtensionModule(testAppExtensionModule, {
    ...createAppHostServices(),
    ...overrides,
  });
}

interface HostLifecycleCounts {
  mounts: number;
  unmounts: number;
}

function createShellTestRouter(
  extension: AppExtension,
  initialPath: string,
  hostCounts?: HostLifecycleCounts,
) {
  const memory = createModeLocationMemory();

  function AppWideHostProbe() {
    useEffect(() => {
      if (!hostCounts) return;
      hostCounts.mounts += 1;
      return () => {
        hostCounts.unmounts += 1;
      };
    }, []);
    return <div data-testid="app-wide-host-probe" />;
  }

  function CodeShellFixture() {
    const host = useAppHost();
    return (
      <div data-testid="code-shell-fixture" data-pathname={host.pathname}>
        <button
          type="button"
          data-testid="code-switch-to-workspace"
          onClick={() => void host.navigation.switchMode("workspace")}
        >
          Open Workspace
        </button>
        <Outlet />
      </div>
    );
  }

  function RootFixture() {
    const pathname = useLocation({ select: (location) => location.pathname });
    return (
      <AppHostProvider
        pathname={pathname}
        isHostedStatic={false}
        primaryEnvironmentAuthenticated={true}
        memory={memory}
      >
        <AppWideHostProbe />
        <ConfirmDialogHost />
        <AppExtensionShellSwitch
          extension={extension}
          pathname={pathname}
          workspaceOutlet={<Outlet />}
          renderCodeShell={() => <CodeShellFixture />}
        />
      </AppHostProvider>
    );
  }

  function ThreadViewFixture() {
    const pathname = useLocation({ select: (location) => location.pathname });
    const segments = pathname.replace(/^\/+/u, "").split("/");
    const environmentId = decodeURIComponent(segments[0] ?? "");
    const threadId = decodeURIComponent(segments[1] ?? "");
    return (
      <div data-testid="code-thread-view">
        <span>{pathname}</span>
        {environmentId.length > 0 && threadId.length > 0 ? (
          <ExtensionThreadHeaderActions
            extension={extension}
            threadRef={{
              environmentId: EnvironmentId.make(environmentId),
              threadId: ThreadId.make(threadId),
            }}
            projectId={TEST_EXTENSION_PROJECT_ID}
            title="Fixture thread"
          />
        ) : null}
      </div>
    );
  }

  function ProjectViewFixture() {
    const pathname = useLocation({ select: (location) => location.pathname });
    return <div data-testid="code-project-view">{pathname}</div>;
  }

  const rootRoute = createRootRoute({ component: RootFixture });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="code-home-view">Code Home</div>,
  });
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$environmentId/$threadId",
    component: ThreadViewFixture,
  });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$projectKey",
    component: ProjectViewFixture,
  });
  const workspaceIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: `${WORKSPACE_ROUTE_PREFIX}/`,
    component: () => (
      <AppExtensionWorkspaceRouteView extension={extension} workspace={null} splat="" />
    ),
  });
  const workspaceSplatRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: `${WORKSPACE_ROUTE_PREFIX}/$workspace/$`,
    component: function WorkspaceFixtureRoute() {
      const params = workspaceSplatRoute.useParams();
      return (
        <AppExtensionWorkspaceRouteView
          extension={extension}
          workspace={params.workspace}
          splat={params._splat ?? ""}
        />
      );
    },
  });

  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      threadRoute,
      projectRoute,
      workspaceIndexRoute,
      workspaceSplatRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    disableGlobalCatchBoundary: true,
  });
  const stopTracking = startModeLocationTracking(router, memory);
  return { router, stopTracking };
}

describe("AppExtension shell selection and mode switching", () => {
  it("renders the public fallback on bare /workspace and /workspace/$workspace/$ without loading an extension shell", async () => {
    for (const initialPath of [WORKSPACE_ROUTE_PREFIX, `${WORKSPACE_ROUTE_PREFIX}/acme/overview`]) {
      const { router, stopTracking } = createShellTestRouter(publicDefaultExtension, initialPath);
      try {
        await router.load();
        // Router is supplied directly by RouterProvider below.
        await using screen = await render(<RouterProvider router={router} />, { router: false });

        await expect.element(screen.getByTestId("code-shell-fixture")).toBeVisible();
        await expect.element(screen.getByText("Not available in this build")).toBeVisible();
        await expect.element(screen.getByTestId("test-extension-shell")).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "Back to Code" }));
        await expect.element(screen.getByTestId("code-home-view")).toBeVisible();
      } finally {
        stopTracking();
      }
    }
  });

  it("mounts the test extension shell under /workspace, redirects bare /workspace to a slug, and preserves locations across mode switches", async () => {
    const { router, stopTracking } = createShellTestRouter(
      createTestFixtureExtension(),
      "/env-1/thread-42",
    );
    try {
      await router.load();
      // Router is supplied directly by RouterProvider below.
      await using screen = await render(<RouterProvider router={router} />, { router: false });

      await expect.element(screen.getByTestId("code-shell-fixture")).toBeVisible();
      await expect
        .element(screen.getByTestId("code-thread-view"))
        .toHaveTextContent("/env-1/thread-42");

      // Bare /workspace is handled by the extension, which redirects to its default workspace slug.
      await userEvent.click(screen.getByTestId("code-switch-to-workspace"));
      await expect.element(screen.getByTestId("test-extension-shell")).toBeVisible();
      await expect.element(screen.getByTestId("code-shell-fixture")).not.toBeInTheDocument();
      await expect
        .element(screen.getByTestId("test-extension-workspace-slug"))
        .toHaveTextContent("acme");
      await expect
        .element(screen.getByTestId("test-extension-splat-value"))
        .toHaveTextContent("root");
      await expect
        .element(screen.getByTestId("test-extension-shell"))
        .toHaveAttribute("data-workspace", "acme");

      await userEvent.click(screen.getByTestId("test-extension-open-space"));
      await expect
        .element(screen.getByTestId("test-extension-workspace-slug"))
        .toHaveTextContent("beacon");
      await expect
        .element(screen.getByTestId("test-extension-splat-value"))
        .toHaveTextContent("spaces/checkout");

      await userEvent.click(screen.getByTestId("test-extension-switch-to-code"));
      await expect.element(screen.getByTestId("code-shell-fixture")).toBeVisible();
      await expect
        .element(screen.getByTestId("code-thread-view"))
        .toHaveTextContent("/env-1/thread-42");

      await userEvent.click(screen.getByTestId("code-switch-to-workspace"));
      await expect
        .element(screen.getByTestId("test-extension-workspace-slug"))
        .toHaveTextContent("beacon");
      await expect
        .element(screen.getByTestId("test-extension-splat-value"))
        .toHaveTextContent("spaces/checkout");

      await userEvent.click(screen.getByTestId("test-extension-open-thread"));
      await expect
        .element(screen.getByTestId("code-thread-view"))
        .toHaveTextContent("/env-fixture/thread-fixture");

      await userEvent.click(screen.getByTestId("code-switch-to-workspace"));
      await userEvent.click(screen.getByTestId("test-extension-open-project"));
      await expect
        .element(screen.getByTestId("code-project-view"))
        .toHaveTextContent("/projects/env-fixture%3Aproject-fixture");
    } finally {
      stopTracking();
    }
  });

  it("keeps app-wide hosts mounted without remounting across Code -> /workspace/acme -> Code transitions", async () => {
    resetConfirmDialogForTests();
    const hostCounts: HostLifecycleCounts = { mounts: 0, unmounts: 0 };
    const { router, stopTracking } = createShellTestRouter(
      createTestFixtureExtension(),
      "/env-1/thread-42",
      hostCounts,
    );
    try {
      await router.load();
      // Router is supplied directly by RouterProvider below.
      await using screen = await render(<RouterProvider router={router} />, { router: false });

      await expect.element(screen.getByTestId("code-shell-fixture")).toBeVisible();
      await expect.element(screen.getByTestId("app-wide-host-probe")).toBeInTheDocument();
      expect(hostCounts).toEqual({ mounts: 1, unmounts: 0 });

      // An in-flight confirmation stays alive if ConfirmDialogHost does not unmount on mode switch.
      let pendingConfirmation: Promise<boolean> | undefined;
      await act(() => {
        pendingConfirmation = requestConfirmDialog("Approve remote action?", {
          initialFocus: "confirm",
        });
      });
      expect(pendingConfirmation).toBeDefined();
      await expect.element(page.getByText("Approve remote action?")).toBeVisible();

      await router.navigate({ href: `${WORKSPACE_ROUTE_PREFIX}/acme` });
      await expect.element(screen.getByTestId("test-extension-shell")).toBeVisible();
      await expect.element(screen.getByTestId("code-shell-fixture")).not.toBeInTheDocument();
      await expect.element(page.getByText("Approve remote action?")).toBeVisible();
      expect(hostCounts).toEqual({ mounts: 1, unmounts: 0 });

      await expect
        .element(page.getByRole("button", { name: "Confirm", exact: true }))
        .toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect(pendingConfirmation).resolves.toBe(true);
      await expect.element(page.getByText("Approve remote action?")).not.toBeInTheDocument();

      await userEvent.click(screen.getByTestId("test-extension-switch-to-code"));
      await expect.element(screen.getByTestId("code-shell-fixture")).toBeVisible();
      await expect
        .element(screen.getByTestId("code-thread-view"))
        .toHaveTextContent("/env-1/thread-42");
      expect(hostCounts).toEqual({ mounts: 1, unmounts: 0 });
    } finally {
      stopTracking();
    }
  });

  it.live(
    "receives host runtime, cloud settings, authenticated user id, and reactive cloud project workspace ownership through the extension interface",
    () =>
      Effect.gen(function* () {
        const relayJwt = (sub: string) =>
          [
            btoa(JSON.stringify({ alg: "EdDSA" })).replace(/=+$/, ""),
            btoa(JSON.stringify({ sub })).replace(/=+$/, ""),
            "c2lnbmF0dXJl",
          ].join(".");
        const lookups: Array<TrevizeRelayTokenLookup> = [
          { _tag: "Known", token: relayJwt("usr_fixture_42") },
          { _tag: "Known", token: null },
        ];
        const account = createTrevizeAccount(async () => lookups.shift() ?? { _tag: "Unknown" });
        const authenticatedUserIdAtom = createAuthenticatedUserIdAtom(account);

        const extension = createTestFixtureExtension({
          getCloudConnectionSettings: () => ({
            cloudServerUrl: "https://cloud.trevize.test",
          }),
          getAuthenticatedUserId: () => account.getSnapshot().userId,
          authenticatedUserIdAtom,
        });
        const { router, stopTracking } = createShellTestRouter(
          extension,
          `${WORKSPACE_ROUTE_PREFIX}/acme/overview`,
        );

        const screen = yield* Effect.promise(async () => {
          await router.load();
          // Router is supplied directly by RouterProvider below.
          return await render(<RouterProvider router={router} />, { router: false });
        });

        return yield* Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await expect
              .element(screen.getByTestId("test-extension-shell"))
              .toHaveAttribute("data-cloud-server-url", "https://cloud.trevize.test");
            await expect
              .element(screen.getByTestId("test-extension-shell"))
              .toHaveAttribute("data-authenticated-user-id", "");
            await expect
              .element(screen.getByTestId("test-extension-shell"))
              .toHaveAttribute("data-has-runtime-atom", "true");
            await expect
              .element(screen.getByTestId("test-extension-shell"))
              .toHaveAttribute("data-has-atom-registry", "true");
            await expect
              .element(screen.getByTestId("test-extension-cloud-server-url"))
              .toHaveTextContent("https://cloud.trevize.test");
            await expect
              .element(screen.getByTestId("test-extension-authenticated-user-id"))
              .toHaveTextContent("none");
            await expect
              .element(screen.getByTestId("test-extension-project-owner-context"))
              .toHaveTextContent("none");
            await expect
              .element(screen.getByTestId("test-extension-project-owner-service"))
              .toHaveTextContent("none");

            await act(async () => {
              await account.readRelayToken();
            });
            await expect
              .element(screen.getByTestId("test-extension-authenticated-user-id"))
              .toHaveTextContent("usr_fixture_42");

            await act(async () => {
              await account.readRelayToken();
            });
            await expect
              .element(screen.getByTestId("test-extension-authenticated-user-id"))
              .toHaveTextContent("none");
          });

          const workspaceId = TrevizeRefs.TrevizeWorkspaceId.make("ws-beacon");
          yield* SubscriptionRef.set(
            cloudProjectWorkspacesRef,
            new Map([
              [
                TEST_EXTENSION_PROJECT_ID,
                {
                  ref: {
                    environmentId: EnvironmentId.make("trevize-cloud"),
                    workspaceId,
                    projectId: TrevizeRefs.TrevizeCloudProjectId.make("cloud-proj-fixture"),
                    runtimeProjectId: TEST_EXTENSION_PROJECT_ID,
                  },
                  workspaceId,
                  workspaceSlug: "beacon",
                  workspaceName: "Beacon Labs",
                  projectId: TEST_EXTENSION_PROJECT_ID,
                  projectName: "Fixture Project",
                },
              ],
            ]),
          );

          yield* Effect.promise(async () => {
            await expect
              .element(screen.getByTestId("test-extension-project-owner-context"))
              .toHaveTextContent("ws-beacon:beacon:Beacon Labs");
            await expect
              .element(screen.getByTestId("test-extension-project-owner-service"))
              .toHaveTextContent("ws-beacon:beacon:Beacon Labs");

            await userEvent.click(screen.getByTestId("test-extension-open-project-workspace"));
            await expect
              .element(screen.getByTestId("test-extension-workspace-slug"))
              .toHaveTextContent("beacon");
          });
        }).pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              await screen[Symbol.asyncDispose]();
              stopTracking();
            }),
          ),
        );
      }).pipe(Effect.ensuring(SubscriptionRef.set(cloudProjectWorkspacesRef, new Map()))),
  );

  it.live(
    "shows the fixture extension's 'Open in workspace' action on a cloud thread and not on a local thread",
    () =>
      Effect.gen(function* () {
        const workspaceId = TrevizeRefs.TrevizeWorkspaceId.make("ws-beacon");
        yield* SubscriptionRef.set(
          cloudProjectWorkspacesRef,
          new Map([
            [
              TEST_EXTENSION_PROJECT_ID,
              {
                ref: {
                  environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
                  workspaceId,
                  projectId: TrevizeRefs.TrevizeCloudProjectId.make("cloud-proj-fixture"),
                  runtimeProjectId: TEST_EXTENSION_PROJECT_ID,
                },
                workspaceId,
                workspaceSlug: "beacon",
                workspaceName: "Beacon Labs",
                projectId: TEST_EXTENSION_PROJECT_ID,
                projectName: "Fixture Project",
              },
            ],
          ]),
        );

        const extension = createTestFixtureExtension();
        const cloudThreadPath = `/${TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID}/thread-beacon-7`;
        const { router, stopTracking } = createShellTestRouter(extension, cloudThreadPath);

        const screen = yield* Effect.promise(async () => {
          await router.load();
          return await render(<RouterProvider router={router} />, { router: false });
        });

        return yield* Effect.promise(async () => {
          // On a cloud thread, "Open in workspace" is rendered and opens that thread in its owning workspace.
          const openAction = screen.getByRole("button", { name: "Open in workspace" });
          await expect.element(openAction).toBeVisible();

          await userEvent.click(openAction);
          await expect.element(screen.getByTestId("test-extension-shell")).toBeVisible();
          await expect
            .element(screen.getByTestId("test-extension-workspace-slug"))
            .toHaveTextContent("beacon");
          await expect
            .element(screen.getByTestId("test-extension-splat-value"))
            .toHaveTextContent("conversations/thread-beacon-7");

          // Navigating to a local thread shows no "Open in workspace" action from the fixture extension.
          await router.navigate({ href: "/env-local/thread-local-1" });
          await expect.element(screen.getByTestId("code-thread-view")).toBeVisible();
          await expect
            .element(screen.getByRole("button", { name: "Open in workspace" }))
            .not.toBeInTheDocument();

          // In the public default build, no action appears even on a cloud thread.
          const publicHarness = createShellTestRouter(publicDefaultExtension, cloudThreadPath);
          try {
            await publicHarness.router.load();
            await using publicScreen = await render(
              <RouterProvider router={publicHarness.router} />,
              { router: false },
            );
            await expect
              .element(publicScreen.getByRole("button", { name: "Open in workspace" }))
              .not.toBeInTheDocument();
          } finally {
            publicHarness.stopTracking();
          }
        }).pipe(
          Effect.ensuring(
            Effect.promise(async () => {
              await screen[Symbol.asyncDispose]();
              stopTracking();
            }),
          ),
        );
      }).pipe(Effect.ensuring(SubscriptionRef.set(cloudProjectWorkspacesRef, new Map()))),
  );
});
