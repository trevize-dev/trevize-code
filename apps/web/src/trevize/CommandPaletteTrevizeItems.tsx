import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  CloudIcon,
  LayoutGridIcon,
  MonitorIcon,
  PlusIcon,
  RotateCcwIcon,
  SettingsIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";

import { closeActiveAppTab, openNewAppTab, reopenClosedAppTab } from "../appTabNavigation";
import { useAppTabsStore } from "../appTabsStore";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import type { NewThreadHandler } from "../hooks/useHandleNewThread";
import { useRightPanelStore } from "../rightPanelStore";
import { useEnvironmentSupportsRemoteDesktop, useProject } from "../state/entities";
import { remoteDesktopEnvironment } from "../state/remoteDesktop";
import { useCloudSessionRepository } from "./cloudSessions";
import { openSpaceMembers } from "./SpaceMembersDialog";
import { openSpaceSettings } from "./SpaceSettingsDialog";
import { SpaceBadge, openNewSpaceDialog, useSpaces } from "./Spaces";
import { projectGroupsByView, useWorkView } from "./workView";

type PaletteItem = CommandPaletteActionItem | CommandPaletteSubmenuItem;

/** The palette's Trevize actions, each placed by the palette where it belongs in its list. */
export function useTrevizeCommandPaletteItems(input: {
  readonly activeThread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
  } | null;
  readonly contextualProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}) {
  const { activeThread, contextualProjectRef, handleNewThread } = input;
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const { available: spacesAvailable, spaces } = useSpaces();
  const hasMultipleTabs = useAppTabsStore((state) => state.tabs.length > 1);
  const hasClosedTabs = useAppTabsStore((state) => state.closedTabs.length > 0);
  const contextualProject = useProject(contextualProjectRef);
  const contextualCloudRepository = useCloudSessionRepository(
    contextualProject?.repositoryIdentity,
  );
  const { projectKeys: viewProjectKeys } = useWorkView();
  const canPrepareDesktop = useAtomValue(
    remoteDesktopEnvironment.prepare.permissionAtom(activeThread?.environmentId ?? null),
  );
  const supportsDesktop = useEnvironmentSupportsRemoteDesktop(activeThread?.environmentId ?? null);

  /** The work view lists its own projects first, and prefers one only when it is in the view. */
  const inWorkView = <
    TGroup extends { readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef> },
  >(picker: {
    readonly groups: TGroup[];
    readonly preferredProjectRef: ScopedProjectRef | null;
  }) => ({
    groups: projectGroupsByView(picker.groups, viewProjectKeys),
    preferredProjectRef:
      picker.preferredProjectRef === null ||
      viewProjectKeys === null ||
      viewProjectKeys.has(scopedProjectKey(picker.preferredProjectRef))
        ? picker.preferredProjectRef
        : null,
  });

  const newCloudAgent: CommandPaletteActionItem | null =
    contextualProjectRef !== null && contextualProject && contextualCloudRepository !== null
      ? {
          kind: "action",
          value: "action:new-cloud-agent",
          searchTerms: ["new cloud agent", "cloud", "sandbox", "remote", "trevize", "agent"],
          title: (
            <T>
              New cloud agent in{" "}
              <span className="font-semibold">
                <Var>{contextualProject.title}</Var>
              </span>
            </T>
          ),
          icon: <CloudIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            // A cloud draft runs in a fresh sandbox, never in a local worktree.
            await handleNewThread(contextualProjectRef, { envMode: "cloud", worktreePath: null });
          },
        }
      : null;

  const openDesktop: CommandPaletteActionItem | null =
    activeThread !== null && canPrepareDesktop && supportsDesktop
      ? {
          kind: "action",
          value: "action:open-desktop",
          searchTerms: ["desktop", "remote desktop", "screen", "gui", "x11"],
          title: gt`Open desktop`,
          icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
          shortcutCommand: "desktop.toggle",
          run: async () => {
            useRightPanelStore
              .getState()
              .open(scopeThreadRef(activeThread.environmentId, activeThread.id), "desktop");
          },
        }
      : null;

  const spaceItems: PaletteItem[] = [];
  if (spacesAvailable) {
    if (spaces.length > 0) {
      spaceItems.push({
        kind: "submenu",
        value: "action:open-space",
        searchTerms: ["space", "spaces", "orchestrator", "trevize", "open space"],
        title: gt`Open space`,
        icon: <LayoutGridIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <LayoutGridIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "spaces",
            label: gt`Spaces`,
            items: spaces.map((space) => ({
              kind: "action",
              value: `space:${space.id}`,
              title: space.name,
              timestamp: space.updatedAt,
              searchTerms: [space.name, "space"],
              icon: <SpaceBadge space={space} />,
              run: async () => {
                await navigate({ to: "/spaces/$spaceId", params: { spaceId: space.id } });
              },
            })),
          },
        ],
      });
    }
    const editableSpaces = spaces.filter(TrevizeSpaces.canOperateSpace);
    if (editableSpaces.length > 0) {
      spaceItems.push({
        kind: "submenu",
        value: "action:space-settings",
        searchTerms: ["space settings", "rename space", "space icon", "space color", "space"],
        title: gt`Space settings`,
        icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <SettingsIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "space-settings",
            label: gt`Spaces`,
            items: editableSpaces.map((space) => ({
              kind: "action",
              value: `space-settings:${space.id}`,
              title: space.name,
              searchTerms: [space.name, "space settings"],
              icon: <SpaceBadge space={space} />,
              run: async () => {
                openSpaceSettings(space.id);
              },
            })),
          },
        ],
      });
    }
    const memberSpaces = spaces.filter(TrevizeSpaces.spaceHasMembers);
    if (memberSpaces.length > 0) {
      spaceItems.push({
        kind: "submenu",
        value: "action:space-members",
        searchTerms: ["space members", "invite", "share space", "leave space", "space"],
        title: gt`Space members`,
        icon: <UsersIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <UsersIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "space-members",
            label: gt`Spaces`,
            items: memberSpaces.map((space) => ({
              kind: "action",
              value: `space-members:${space.id}`,
              title: space.name,
              searchTerms: [space.name, "space members"],
              icon: <SpaceBadge space={space} />,
              run: async () => {
                openSpaceMembers(space.id);
              },
            })),
          },
        ],
      });
    }
    spaceItems.push({
      kind: "action",
      value: "action:new-space",
      searchTerms: ["new space", "create space", "space", "orchestrator", "trevize"],
      title: gt`New space`,
      icon: <LayoutGridIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openNewSpaceDialog();
      },
    });
  }

  const tabItems: PaletteItem[] = [
    {
      kind: "action",
      value: "action:new-tab",
      searchTerms: ["new tab", "tab", "open tab"],
      title: gt`New tab`,
      icon: <PlusIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "tab.new",
      run: async () => {
        openNewAppTab(router, "/");
      },
    },
  ];
  if (hasMultipleTabs) {
    tabItems.push({
      kind: "action",
      value: "action:close-tab",
      searchTerms: ["close tab", "tab"],
      title: gt`Close tab`,
      icon: <XIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "tab.close",
      run: async () => {
        closeActiveAppTab(router);
      },
    });
  }
  if (hasClosedTabs) {
    tabItems.push({
      kind: "action",
      value: "action:reopen-closed-tab",
      searchTerms: ["reopen closed tab", "reopen tab", "tab"],
      title: gt`Reopen closed tab`,
      icon: <RotateCcwIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "view.reopenClosed",
      run: async () => {
        reopenClosedAppTab(router);
      },
    });
  }

  return { inWorkView, newCloudAgent, openDesktop, spaces: spaceItems, tabs: tabItems };
}
