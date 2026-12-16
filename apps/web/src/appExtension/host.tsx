import { Link, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { Suspense } from "react";

import { Button } from "../components/ui/button";
import { setWorkView, workspaceView } from "../trevize/workView";
import { getActiveAppExtension } from "./activeExtension";
import type { AppExtension, AppHostContext } from "./types";

/** The host context Code passes to every component an extension contributes. */
export function useAppHost(): AppHostContext {
  const navigate = useNavigate();
  return {
    navigation: {
      openHome: (options) => navigate({ to: "/", replace: options?.replace ?? false }),
      openWorkspace: (workspaceId, options) => {
        setWorkView(workspaceView(workspaceId));
        return navigate({ to: "/", replace: options?.replace ?? false });
      },
      openThread: (ref, options) =>
        navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: ref.environmentId, threadId: ref.threadId },
          replace: options?.replace ?? false,
        }),
      openSettings: (path, options) => navigate({ href: path, replace: options?.replace ?? false }),
    },
  };
}

/** Hands a `/workspace` link to the extension, or says that this build cannot open it. */
export function AppExtensionWorkspaceRouteView({
  extension = getActiveAppExtension(),
  workspace,
  splat,
}: {
  readonly extension?: AppExtension;
  readonly workspace: string | null;
  readonly splat: string;
}) {
  const host = useAppHost();
  const WorkspaceRoute = extension.WorkspaceRoute;

  if (WorkspaceRoute !== undefined) {
    return (
      <Suspense fallback={null}>
        <WorkspaceRoute host={host} workspace={workspace} splat={splat} />
      </Suspense>
    );
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>This build cannot open workspace links</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>Open the link in the Trevize app instead.</T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go to your threads</T>
        </Button>
      </div>
    </main>
  );
}
