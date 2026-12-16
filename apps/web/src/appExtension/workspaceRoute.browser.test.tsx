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

import * as testAppExtensionModule from "../../test/fixtures/testAppExtension";
import { render } from "../../test/render";
import { createAppHostServices, resolveAppExtensionModule } from "./activeExtension";
import { appExtension as publicDefaultExtension } from "./defaultExtension";
import { AppExtensionWorkspaceRouteView } from "./host";
import type { AppExtension } from "./types";

function createWorkspaceRouter(extension: AppExtension, initialPath: string) {
  const rootRoute = createRootRoute({ component: Outlet });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div data-testid="home">Home</div>,
  });
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$environmentId/$threadId",
    component: function ThreadFixture() {
      return <div data-testid="thread">{useLocation({ select: ({ pathname }) => pathname })}</div>;
    },
  });
  const workspaceIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workspace/",
    component: () => (
      <AppExtensionWorkspaceRouteView extension={extension} workspace={null} splat="" />
    ),
  });
  const workspaceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workspace/$workspace/$",
    component: function WorkspaceFixture() {
      const { workspace, _splat } = workspaceRoute.useParams();
      return (
        <AppExtensionWorkspaceRouteView
          extension={extension}
          workspace={workspace}
          splat={_splat ?? ""}
        />
      );
    },
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      threadRoute,
      workspaceIndexRoute,
      workspaceRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
    disableGlobalCatchBoundary: true,
  });
}

describe("/workspace links", () => {
  it("says the public build cannot open them, and leads back to your threads", async () => {
    const router = createWorkspaceRouter(publicDefaultExtension, "/workspace/acme/overview");
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    await expect.element(screen.getByText("This build cannot open workspace links")).toBeVisible();
    await userEvent.click(screen.getByRole("link", { name: "Go to your threads" }));
    await expect.element(screen.getByTestId("home")).toBeVisible();
  });

  it("hands the link to the extension, which can replace it with the thread", async () => {
    const extension = resolveAppExtensionModule(testAppExtensionModule, createAppHostServices());
    const router = createWorkspaceRouter(extension, "/workspace/acme/conversations/t-1");
    await router.load();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    await expect
      .element(screen.getByTestId("test-extension-workspace-slug"))
      .toHaveTextContent("acme");
    await expect
      .element(screen.getByTestId("test-extension-splat-value"))
      .toHaveTextContent("conversations/t-1");
    await userEvent.click(screen.getByRole("button", { name: "Open fixture thread" }));
    await expect
      .element(screen.getByTestId("thread"))
      .toHaveTextContent("/env-fixture/thread-fixture");
    expect(router.history.length).toBe(1);
  });
});
