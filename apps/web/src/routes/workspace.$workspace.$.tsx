import { createFileRoute, redirect } from "@tanstack/react-router";

import { AppExtensionWorkspaceRouteView } from "../appExtension/hostContext";

function WorkspaceSplatRoute() {
  const { workspace, _splat } = Route.useParams();
  return <AppExtensionWorkspaceRouteView workspace={workspace} splat={_splat ?? ""} />;
}

export const Route = createFileRoute("/workspace/$workspace/$")({
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WorkspaceSplatRoute,
});
