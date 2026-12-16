import { createFileRoute } from "@tanstack/react-router";
import { T } from "gt-react";
import { Suspense } from "react";

import { getActiveAppExtension } from "../appExtension/activeExtension";
import { useAppHost } from "../appExtension/host";
import {
  extensionSettingsPagePath,
  resolveExtensionSettingsPage,
} from "../appExtension/settingsPages";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ExtensionSettingsPageRoute() {
  const { pageId } = Route.useParams();
  const host = useAppHost();
  const page = resolveExtensionSettingsPage(
    getActiveAppExtension(),
    extensionSettingsPagePath(pageId),
  );

  if (page !== null) {
    const Page = page.Component;
    return (
      <Suspense fallback={null}>
        <Page host={host} />
      </Suspense>
    );
  }

  return (
    <SettingsPageContainer>
      <p className="text-sm text-muted-foreground">
        <T>This settings page is not available in this build.</T>
      </p>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/extension/$pageId")({
  component: ExtensionSettingsPageRoute,
});
