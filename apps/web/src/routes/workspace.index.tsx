import { createFileRoute, redirect } from "@tanstack/react-router";

import { AppExtensionWorkspaceRouteView } from "../appExtension/hostContext";

function WorkspaceIndexRoute() {
  return <AppExtensionWorkspaceRouteView workspace={null} splat="" />;
}

export const Route = createFileRoute("/workspace/")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WorkspaceIndexRoute,
});
