import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CloudIcon, LayoutGridIcon, MonitorIcon, SettingsIcon, UsersIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import type { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useRightPanelStore } from "../rightPanelStore";
import { useEnvironmentSupportsRemoteDesktop, useProject } from "../state/entities";
import { remoteDesktopEnvironment } from "../state/remoteDesktop";
import { useCloudSessionRepository } from "./cloudSessions";
import { openSpaceMembers } from "./SpaceMembersDialog";
import { openSpaceSettings } from "./SpaceSettingsDialog";
import { SpaceBadge, openNewSpaceDialog, useSpaces } from "./Spaces";

/** The palette's Trevize actions, each placed by the palette where it belongs in its list. */
export function useTrevizeCommandPaletteItems(input: {
  readonly activeThread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
  } | null;
  readonly contextualProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: ReturnType<typeof useHandleNewThread>["handleNewThread"];
}): {
  readonly newCloudAgent: CommandPaletteActionItem | null;
  readonly openDesktop: CommandPaletteActionItem | null;
  readonly spaces: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
} {
  const { activeThread, contextualProjectRef, handleNewThread } = input;
  const gt = useGT();
  const navigate = useNavigate();
  const { available: spacesAvailable, spaces } = useSpaces();
  const contextualProject = useProject(contextualProjectRef);
  const contextualCloudRepository = useCloudSessionRepository(
    contextualProject?.repositoryIdentity,
  );
  const canPrepareDesktop = useAtomValue(
    remoteDesktopEnvironment.prepare.permissionAtom(activeThread?.environmentId ?? null),
  );
  const supportsDesktop = useEnvironmentSupportsRemoteDesktop(activeThread?.environmentId ?? null);
  const canOpenActiveThreadDesktop = canPrepareDesktop && supportsDesktop;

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
    activeThread !== null && canOpenActiveThreadDesktop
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

  const spaceItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [];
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

  return { newCloudAgent, openDesktop, spaces: spaceItems };
}
