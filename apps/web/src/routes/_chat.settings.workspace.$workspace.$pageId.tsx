import { createFileRoute } from "@tanstack/react-router";
import { T } from "gt-react";
import { Suspense } from "react";

import { getActiveAppExtension } from "../appExtension/activeExtension";
import { useAppHost } from "../appExtension/host";
import { findWorkspaceSettingsPage } from "../appExtension/settingsPages";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useViewWorkspacesPending, useWorkView } from "../trevize/workView";

function WorkspaceSettingsPageRoute() {
  const { workspace: slug, pageId } = Route.useParams();
  const host = useAppHost();
  const workspace = useWorkView().workspaces.find((candidate) => candidate.slug === slug);
  const workspacesPending = useViewWorkspacesPending();
  const page = findWorkspaceSettingsPage(getActiveAppExtension(), pageId);

  if (page !== null && workspace !== undefined) {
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
