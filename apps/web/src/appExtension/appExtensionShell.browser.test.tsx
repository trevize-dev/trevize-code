import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { appExtension as testFixtureExtension } from "../../test/fixtures/testAppExtension";
import { render } from "../../test/render";
import { appExtension as publicDefaultExtension } from "./defaultExtension";
import {
  AppExtensionShellSwitch,
  AppExtensionWorkspaceRouteView,
  AppHostProvider,
  useAppHost,
} from "./hostContext";
import {
  WORKSPACE_ROUTE_PREFIX,
  createModeLocationMemory,
  startModeLocationTracking,
} from "./modeLocation";
import type { AppExtension } from "./types";

function createShellTestRouter(extension: AppExtension, initialPath: string) {
  const memory = createModeLocationMemory();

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
    return <div data-testid="code-thread-view">{pathname}</div>;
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
      testFixtureExtension,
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
});
