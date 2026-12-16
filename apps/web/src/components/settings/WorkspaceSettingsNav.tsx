import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { getActiveAppExtension } from "../../appExtension/activeExtension";
import {
  parseWorkspaceSettingsPath,
  workspaceSettingsPath,
} from "../../appExtension/settingsPages";
import type { AppExtension } from "../../appExtension/types";
import { AppRouteModalBack } from "../AppRouteModal";
import { WorkRail } from "../../trevize/WorkRail";
import { useWorkView, workspaceView, type ViewWorkspace } from "../../trevize/workView";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

/** Whose settings the menu lists. Several workspaces take turns with Code's own pages, one joins them. */
export function useSettingsWorkspaces(pathname: string, extension: AppExtension) {
  const { workspaces: all } = useWorkView();
  const workspaces = extension.workspaceSettings?.length ? all : [];
  const slug = parseWorkspaceSettingsPath(pathname)?.workspaceSlug;
  const opened = workspaces.find((workspace) => workspace.slug === slug) ?? null;
  const takesTurns = workspaces.length > 1;
  return {
    /** Empty when there is nothing to pick between. */
    pickable: takesTurns ? workspaces : [],
    opened,
    listed: takesTurns ? opened : (workspaces[0] ?? null),
    listsOwnPages: !takesTurns || opened === null,
  };
}

/** The work rail inside settings, where it picks whose settings show and leaves the sidebar's view alone. */
export function SettingsWorkRail({
  pathname,
  extension = getActiveAppExtension(),
}: {
  readonly pathname: string;
  readonly extension?: AppExtension;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { pickable, opened } = useSettingsWorkspaces(pathname, extension);
  if (pickable.length === 0) return null;
  return (
    <div className="flex shrink-0 text-sidebar-foreground">
      <WorkRail
        label={gt`Whose settings`}
        leading={<AppRouteModalBack className="size-9" />}
        includeAllWork={false}
        workspaces={pickable}
        value={opened ? workspaceView(opened.id) : "personal"}
        onValueChange={(view) => {
          const workspace = pickable.find((candidate) => workspaceView(candidate.id) === view);
          const pageId =
            parseWorkspaceSettingsPath(pathname)?.pageId ?? extension.workspaceSettings?.[0]?.id;
          void navigate({
            href:
              workspace && pageId !== undefined
                ? workspaceSettingsPath(workspace.slug, pageId)
                : "/settings/general",
            replace: true,
          });
        }}
      />
    </div>
  );
}

/** A workspace's settings pages in the settings menu. */
export function WorkspaceSettingsLinks({
  extension,
  workspace,
  activePath,
  compactSearchOpen,
}: {
  readonly extension: AppExtension;
  readonly workspace: ViewWorkspace;
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-1">
      <h3
        id="settings-nav-group-workspace"
        className={cn(
          "truncate px-2 text-xs font-medium text-sidebar-muted-foreground/80",
          !compactSearchOpen && "max-md:sr-only",
        )}
      >
        {workspace.name}
      </h3>
      <div role="group" aria-labelledby="settings-nav-group-workspace">
        <SidebarMenu>
          {extension.workspaceSettings?.map((page) => {
            const path = workspaceSettingsPath(workspace.slug, page.id);
            const isActive = activePath === path;
            const Icon = page.icon;
            return (
              <SidebarMenuItem key={page.id}>
                <SidebarMenuButton
                  data-settings-section={path}
                  aria-current={isActive ? "page" : undefined}
                  isActive={isActive}
                  onClick={() => void navigate({ href: path, replace: true })}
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
