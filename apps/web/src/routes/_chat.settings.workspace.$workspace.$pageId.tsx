import { createFileRoute, Navigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { Suspense } from "react";

import { getActiveAppExtension } from "../appExtension/activeExtension";
import { useAppHost } from "../appExtension/host";
import {
  findWorkspaceSettingsPage,
  isWorkspaceSettingsPageVisible,
  visibleWorkspaceSettingsPages,
} from "../appExtension/settingsPages";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useViewWorkspacesPending, useWorkView } from "../trevize/workView";

function WorkspaceSettingsPageRoute() {
  const { workspace: slug, pageId } = Route.useParams();
  const host = useAppHost();
  const extension = getActiveAppExtension();
  const workspace = useWorkView().workspaces.find((candidate) => candidate.slug === slug);
  const workspacesPending = useViewWorkspacesPending();
  const page = findWorkspaceSettingsPage(extension, pageId);

  if (page !== null && workspace !== undefined) {
    if (!isWorkspaceSettingsPageVisible(page, workspace)) {
      const firstVisible = visibleWorkspaceSettingsPages(extension, workspace)[0];
      if (firstVisible !== undefined) {
        return (
          <Navigate
            to="/settings/workspace/$workspace/$pageId"
            params={{ workspace: workspace.slug, pageId: firstVisible.id }}
            replace
          />
        );
      }
      return <Navigate to="/settings/general" replace />;
    }

    const Page = page.Component;
    return (
      <Suspense fallback={null}>
        {/* Another workspace starts over, so nothing typed for one can be saved to the other. */}
        <Page key={workspace.id} host={host} workspace={workspace} />
      </Suspense>
    );
  }
  if (page !== null && workspacesPending) return null;

  return (
    <SettingsPageContainer>
      <p className="text-sm text-muted-foreground">
        {page === null ? (
          <T>This settings page is not available in this build.</T>
        ) : (
          <T>You can't open this workspace's settings. Sign in with an account that has access.</T>
        )}
      </p>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/workspace/$workspace/$pageId")({
  component: WorkspaceSettingsPageRoute,
});
