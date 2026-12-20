import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { getActiveAppExtension } from "../../appExtension/activeExtension";
import {
  parseWorkspaceSettingsPath,
  visibleWorkspaceSettingsPages,
  workspaceSettingsPath,
} from "../../appExtension/settingsPages";
import type { AppExtension, AppSettingsPage } from "../../appExtension/types";
import { AppRouteModalBack } from "../AppRouteModal";
import { WorkRail } from "../../trevize/WorkRail";
import { WorkspaceMark } from "../../trevize/WorkspaceMark";
import { useWorkView, workspaceView, type ViewWorkspace } from "../../trevize/workView";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

/** Whose settings the menu lists. Only workspaces with at least one visible settings page appear. */
export function useSettingsWorkspaces(pathname: string, extension: AppExtension) {
  const { workspaces: all } = useWorkView();
  const workspaces = extension.workspaceSettings?.length
    ? all.filter((workspace) => visibleWorkspaceSettingsPages(extension, workspace).length > 0)
    : [];
  const slug = parseWorkspaceSettingsPath(pathname)?.workspaceSlug;
  const opened = workspaces.find((workspace) => workspace.slug === slug) ?? null;
  const takesTurns = workspaces.length > 1;
  return {
    /** Empty when there is nothing to pick between. */
    pickable: takesTurns ? workspaces : [],
    /** All workspaces with visible settings pages (used by settings search). */
    visibleWorkspaces: workspaces,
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
          if (!workspace) {
            void navigate({ href: "/settings/general", replace: true });
            return;
          }
          const visiblePages = visibleWorkspaceSettingsPages(extension, workspace);
          const currentPageId = parseWorkspaceSettingsPath(pathname)?.pageId;
          const matchingPage = visiblePages.find((page) => page.id === currentPageId);
          const targetPage = matchingPage ?? visiblePages[0];
          void navigate({
            href:
              targetPage !== undefined
                ? workspaceSettingsPath(workspace.slug, targetPage.id)
                : "/settings/general",
            replace: true,
          });
        }}
      />
    </div>
  );
}

function WorkspaceSettingsAttentionDot({
  page,
  workspace,
  hidden,
}: {
  readonly page: AppSettingsPage;
  readonly workspace: ViewWorkspace;
  readonly hidden: boolean;
}) {
  const gt = useGT();
  const attentionAtom = page.attentionAtom;
  if (!attentionAtom) return null;
  return (
    <WorkspaceSettingsAttentionDotInner
      attentionAtom={attentionAtom}
      workspace={workspace}
      hidden={hidden}
      label={gt`Needs attention`}
    />
  );
}

function WorkspaceSettingsAttentionDotInner({
  attentionAtom,
  workspace,
  hidden,
  label,
}: {
  readonly attentionAtom: NonNullable<AppSettingsPage["attentionAtom"]>;
  readonly workspace: ViewWorkspace;
  readonly hidden: boolean;
  readonly label: string;
}) {
  const atom = attentionAtom(workspace);
  const needsAttention = useAtomValue(atom);
  if (!needsAttention) return null;
  return (
    <span
      role="status"
      aria-label={label}
      className={cn("ms-auto size-1.5 shrink-0 rounded-full bg-warning", hidden && "max-md:hidden")}
    />
  );
}

/** A workspace's settings pages in the settings menu: "Your account" first, then the workspace group. */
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
  const gt = useGT();
  const navigate = useNavigate();
  const visiblePages = visibleWorkspaceSettingsPages(extension, workspace);
  if (visiblePages.length === 0) return null;

  const accountPages = visiblePages.filter((page) => page.group === "account");
  const workspacePages = visiblePages.filter((page) => page.group !== "account");

  const renderPages = (pages: ReadonlyArray<AppSettingsPage>) => (
    <SidebarMenu>
      {pages.map((page) => {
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
              <WorkspaceSettingsAttentionDot
                page={page}
                workspace={workspace}
                hidden={!compactSearchOpen}
              />
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );

  return (
    <>
      {accountPages.length > 0 ? (
        <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4 max-md:first:border-t-0 max-md:first:pt-0">
          <h3
            id="settings-nav-group-workspace-account"
            className={cn(
              "px-2 text-xs font-medium text-sidebar-muted-foreground/80",
              !compactSearchOpen && "max-md:sr-only",
            )}
          >
            {gt`Your account`}
          </h3>
          <div role="group" aria-labelledby="settings-nav-group-workspace-account">
            {renderPages(accountPages)}
          </div>
        </div>
      ) : null}
      {workspacePages.length > 0 ? (
        <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4 max-md:first:border-t-0 max-md:first:pt-0">
          <h3
            id="settings-nav-group-workspace"
            className={cn(
              "flex items-center gap-1.5 truncate px-2 text-xs font-medium text-sidebar-muted-foreground/80",
              !compactSearchOpen && "max-md:sr-only",
            )}
          >
            <WorkspaceMark workspace={workspace} size="sm" />
            <span className="truncate">{workspace.name}</span>
          </h3>
          <div role="group" aria-labelledby="settings-nav-group-workspace">
            {renderPages(workspacePages)}
          </div>
        </div>
      ) : null}
    </>
  );
}
