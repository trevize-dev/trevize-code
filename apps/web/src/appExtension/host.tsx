import { Link, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { Suspense } from "react";

import { Button } from "../components/ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import { getActiveAppExtension } from "./activeExtension";
import { extensionSettingsPagePath } from "./settingsPages";
import type { AppExtension, AppHostContext } from "./types";

/** The host context Code passes to every component an extension contributes. */
export function useAppHost(): AppHostContext {
  const navigate = useNavigate();
  return {
    navigation: {
      openHome: (options) => navigate({ to: "/", replace: options?.replace ?? false }),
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

/** The extension's settings pages, after Code's own groups. Null in the public build. */
export function ExtensionSettingsLinks({
  extension = getActiveAppExtension(),
  activePath,
  compactSearchOpen,
}: {
  readonly extension?: AppExtension;
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const navigate = useNavigate();
  const section = extension.settingsSection;
  if (!section || section.pages.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4">
      <h3
        id="settings-nav-group-extension-section"
        className={cn(
          "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
          !compactSearchOpen && "max-md:sr-only",
        )}
      >
        {section.heading}
      </h3>
      <div role="group" aria-labelledby="settings-nav-group-extension-section">
        <SidebarMenu>
          {section.pages.map((page) => {
            const path = extensionSettingsPagePath(page.id);
            const isActive = activePath === path;
            const Icon = page.icon;
            return (
              <SidebarMenuItem key={page.id}>
                <SidebarMenuButton
                  data-settings-section={path}
                  aria-current={isActive ? "page" : undefined}
                  isActive={isActive}
                  onClick={() =>
                    void navigate({
                      to: "/settings/extension/$pageId",
                      params: { pageId: page.id },
                      hash: "",
                      replace: true,
                      hashScrollIntoView: false,
                    })
                  }
                >
                  <Icon />
                  <span className={cn("truncate", !compactSearchOpen && "max-md:sr-only")}>
                    {page.label}
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </div>
    </div>
  );
}
