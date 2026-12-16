import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AtSignIcon,
  CheckIcon,
  CircleAlertIcon,
  EyeIcon,
  InboxIcon,
  MessageCircleQuestionIcon,
  SearchIcon,
  ShieldQuestionIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useAppHost } from "../appExtension/host";
import type { AppExtension, AppInboxItemReason } from "../appExtension/types";
import { openNewAppTab } from "~/appTabNavigation";
import { buildThreadTabUrl } from "~/appTabsStore";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { resolveAdjacentThreadId, threadShortcutContext } from "~/components/Sidebar.logic";
import { SidebarChromeFooter } from "~/components/sidebar/SidebarChrome";
import {
  observeSidebarRouteReveal,
  type SidebarRouteReveal,
} from "~/components/sidebar/routeReveal";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import {
  SidebarContent,
  SidebarGroup,
  SidebarInput,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import type { MessageResolver } from "~/i18n/messages";
import {
  resolveShortcutCommand,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "~/keybindings";
import { cn, isMacPlatform } from "~/lib/utils";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "~/shortcuts/dispatcher";
import { useProjects } from "~/state/entities";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { textDirection } from "~/textDirection";
import { formatRelativeTime } from "~/timestampFormat";
import { filterInboxItemsByQuery, type InboxListItem } from "./inbox";
import type { InboxDoneStore } from "./inboxDoneStore";
import { useInboxItems } from "./inboxState";
import { NamedWorkspaceMark } from "./WorkspaceMark";
import { useWorkView, type ViewWorkspace } from "./workView";

const REASON_MESSAGES = {
  approval: msg("Needs approval"),
  question: msg("Agent has a question"),
  failed: msg("Run failed"),
  review: msg("Review requested"),
  mention: msg("Mentioned you"),
} as const satisfies Record<AppInboxItemReason, string>;

const REASON_STYLES = {
  approval: { icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  question: { icon: MessageCircleQuestionIcon, className: "text-indigo-600 dark:text-indigo-300" },
  failed: { icon: CircleAlertIcon, className: "text-error-foreground" },
  review: { icon: EyeIcon, className: "text-info-foreground" },
  mention: { icon: AtSignIcon, className: "text-info-foreground" },
} as const satisfies Record<
  AppInboxItemReason,
  { readonly icon: typeof CircleAlertIcon; readonly className: string }
>;

function compactWaitTimeLabel(timestamp: string, nowMs: number, resolve: MessageResolver): string {
  const parts = formatRelativeTime(timestamp, nowMs, resolve);
  if (parts === null) return "";
  return parts.suffix === null ? resolve(msg({ context: "relative time" })`now`) : parts.value;
}

function InboxWaitTime({ occurredAt }: { readonly occurredAt: string }) {
  const nowMinute = useNowMinute();
  const messages = useMessages();
  return compactWaitTimeLabel(occurredAt, Date.parse(`${nowMinute}:00.000Z`), messages);
}

function InboxRow({
  item,
  project,
  projectName,
  workspace,
  isActive,
  onOpen,
  onMarkDone,
}: {
  readonly item: InboxListItem;
  readonly project: EnvironmentProject | null;
  readonly projectName: string | null;
  readonly workspace: ViewWorkspace | null;
  readonly isActive: boolean;
  readonly onOpen: (event: ReactMouseEvent | null, item: InboxListItem) => void;
  readonly onMarkDone: (item: InboxListItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const reasonLabel = messages(REASON_MESSAGES[item.reason]);
  const { icon: ReasonIcon, className: reasonClassName } = REASON_STYLES[item.reason];

  const handleClick = (event: ReactMouseEvent) => {
    onOpen(event, item);
  };
  const handleAuxClick = (event: ReactMouseEvent) => {
    if (event.button === 1) onOpen(event, item);
  };
  const handleMouseDown = (event: ReactMouseEvent) => {
    if (event.button === 1) event.preventDefault();
  };
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen(null, item);
  };
  const handleMarkDoneClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onMarkDone(item);
  };
  const handleMarkDoneKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.stopPropagation();
    }
  };

  return (
    <li className="list-none py-0.5" data-inbox-item={item.id}>
      <div
        role="button"
        tabIndex={0}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "group/sidebar-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
        )}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        onMouseDown={handleMouseDown}
        onKeyDown={handleKeyDown}
      >
        <div className="px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip">
              {workspace !== null ? <NamedWorkspaceMark workspace={workspace} /> : null}
              {project !== null ? (
                <ProjectFavicon project={project} className="size-3.5 shrink-0" />
              ) : null}
              {projectName !== null ? (
                <span className="min-w-0 truncate text-xs text-secondary-label">{projectName}</span>
              ) : null}
            </div>
            <span className="group/inbox-action-slot relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end text-xs">
              <span className="pointer-events-none flex items-center self-center tabular-nums text-secondary-label group-has-[:focus-visible]/inbox-action-slot:absolute group-has-[:focus-visible]/inbox-action-slot:right-0 group-has-[:focus-visible]/inbox-action-slot:opacity-0 group-any-hover/sidebar-row:absolute group-any-hover/sidebar-row:right-0 group-any-hover/sidebar-row:opacity-0">
                <InboxWaitTime occurredAt={item.occurredAt} />
              </span>
              <span className="pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100">
                <SharedTooltipTrigger
                  side="right"
                  render={
                    <button
                      type="button"
                      aria-label={gt`Mark as done`}
                      onClick={handleMarkDoneClick}
                      onKeyDown={handleMarkDoneKeyDown}
                      className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={gt`Mark as done`}
                >
                  <CheckIcon aria-hidden className="size-3.5" />
                  <T>Done</T>
                </SharedTooltipTrigger>
              </span>
            </span>
          </div>
          <div className="mt-0.5 flex min-w-0 items-center">
            <span
              className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
              dir={textDirection(item.title)}
            >
              {item.title}
            </span>
          </div>
          <div className={cn("mt-0.5 flex min-w-0 items-center gap-1.5 text-xs", reasonClassName)}>
            <ReasonIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{reasonLabel}</span>
          </div>
        </div>
      </div>
    </li>
  );
}

/**
 * Separate sidebar view listing only items that currently need the user, across every workspace.
 * Opening an item never switches away from Inbox.
 */
export function InboxSidebar({
  routeReveal,
  extension,
  doneStore,
}: {
  readonly routeReveal: SidebarRouteReveal;
  readonly extension?: AppExtension;
  readonly doneStore?: InboxDoneStore;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const host = useAppHost();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { workspaces } = useWorkView();
  const projects = useProjects();
  const routeTarget = useThreadRouteTarget();
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const activeThreadKey =
    routeTarget?.kind === "server" ? scopedThreadKey(routeTarget.threadRef) : null;
  observeSidebarRouteReveal(routeReveal, activeThreadKey);

  const inbox = useInboxItems({
    ...(extension === undefined ? {} : { extension }),
    ...(doneStore === undefined ? {} : { doneStore }),
  });

  const projectByKey = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project,
    ]),
  );
  const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const showWorkspaceMark = workspaces.length > 1;

  const projectNameOf = (item: InboxListItem): string | null =>
    item.kind === "thread" ? (projectByKey.get(item.projectKey)?.title ?? null) : item.projectName;
  const workspaceOf = (item: InboxListItem): ViewWorkspace | null =>
    item.workspaceId === null ? null : (workspaceById.get(item.workspaceId) ?? null);

  const isSearching = searchQuery.trim().length > 0;
  const visibleItems = filterInboxItemsByQuery(inbox.items, searchQuery, {
    projectName: projectNameOf,
    workspaceName: (item) => workspaceOf(item)?.name ?? null,
    reasonLabel: (reason) => messages(REASON_MESSAGES[reason]),
  });

  const openThreadRef = (event: ReactMouseEvent | null, threadRef: ScopedThreadRef) => {
    const isMiddleClick = event?.button === 1;
    const isModClick =
      event !== null && (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey);
    if (isMiddleClick || isModClick) {
      event.preventDefault();
      openNewAppTab(router, buildThreadTabUrl(threadRef));
      if (isMobile) setOpenMobile(false);
      return;
    }
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
    });
  };

  const handleOpenItem = (event: ReactMouseEvent | null, item: InboxListItem) => {
    if (item.kind === "thread") {
      openThreadRef(event, item.threadRef);
      return;
    }
    if (item.threadRef !== null && event !== null) {
      const isMiddleClick = event.button === 1;
      const isModClick = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
      if (isMiddleClick || isModClick) {
        event.preventDefault();
        openNewAppTab(router, buildThreadTabUrl(item.threadRef));
        if (isMobile) setOpenMobile(false);
        return;
      }
    }
    if (isMobile) setOpenMobile(false);
    void item.open(host);
  };

  // The thread list owns these shortcuts, and Inbox takes its place.
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const handleThreadShortcut = useEffectEvent((event: KeyboardEvent, capture: boolean) => {
    if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
      return;
    }
    if (isInsideKeybindingCapture(event.target)) return;
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      matchCommand: (candidate) =>
        capture
          ? threadTraversalDirectionFromCommand(candidate) !== null
          : threadJumpIndexFromCommand(candidate) !== null,
      readContext: () =>
        threadShortcutContext(routeTarget?.kind === "server" ? routeTarget.threadRef : null),
    });
    const direction = capture ? threadTraversalDirectionFromCommand(command) : null;
    const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
    if (direction === null && jumpIndex === null) return;
    if (blockConfirmationShortcut(event)) return;
    const openItem = visibleItems.find(
      ({ threadRef }) => threadRef !== null && scopedThreadKey(threadRef) === activeThreadKey,
    );
    const target =
      direction === null
        ? visibleItems[jumpIndex ?? 0]
        : resolveAdjacentThreadId({
            threadIds: visibleItems,
            currentThreadId: openItem ?? null,
            direction,
          });
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    handleOpenItem(null, target);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts while Inbox is the list on screen
  useEffect(() => {
    // Traversal runs before a focused editor can take the key; jumps wait for it.
    const onCapture = (event: KeyboardEvent) => handleThreadShortcut(event, true);
    const onBubble = (event: KeyboardEvent) => handleThreadShortcut(event, false);
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble);
    };
  }, []);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between px-2 pt-0.5">
                <h2 className="text-xs font-medium text-sidebar-muted-foreground">
                  <T>Inbox</T>
                </h2>
                {inbox.items.length > 0 ? (
                  <span className="text-xs tabular-nums text-secondary-label">
                    {inbox.items.length}
                  </span>
                ) : null}
              </div>
              <div className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
                <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                <SidebarInput
                  ref={searchInputRef}
                  nativeInput
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && searchQuery.length > 0) {
                      event.preventDefault();
                      setSearchQuery("");
                    }
                  }}
                  placeholder={gt`Search inbox`}
                  aria-label={gt`Search inbox`}
                  className="min-w-0 flex-1"
                />
                {isSearching ? (
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    className="shrink-0"
                    aria-label={gt`Clear inbox search`}
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <XIcon className="size-3" />
                  </Button>
                ) : null}
              </div>
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {inbox.extensionError ? (
            <p
              role="status"
              className="mb-1 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground"
            >
              <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
              <span className="min-w-0 truncate">
                <T>Some items could not be loaded.</T>
              </span>
            </p>
          ) : null}
          {visibleItems.length > 0 ? (
            <ul aria-label={gt`Inbox items`} className="flex flex-col">
              {visibleItems.map((item) => {
                const itemThreadKey =
                  item.threadRef === null ? null : scopedThreadKey(item.threadRef);
                return (
                  <InboxRow
                    key={item.id}
                    item={item}
                    project={
                      item.kind === "thread" ? (projectByKey.get(item.projectKey) ?? null) : null
                    }
                    projectName={projectNameOf(item)}
                    workspace={showWorkspaceMark ? workspaceOf(item) : null}
                    isActive={itemThreadKey !== null && itemThreadKey === activeThreadKey}
                    onOpen={handleOpenItem}
                    onMarkDone={inbox.markDone}
                  />
                );
              })}
            </ul>
          ) : isSearching ? (
            <p
              role="status"
              className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
            >
              <T>No matching items</T>
            </p>
          ) : inbox.isLoading ? (
            <p
              role="status"
              className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
            >
              <T>Loading inbox…</T>
            </p>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-4 py-8 text-center">
              <InboxIcon aria-hidden className="size-5 text-sidebar-muted-foreground/60" />
              <p className="text-sm font-medium text-sidebar-foreground">
                <T>All caught up</T>
              </p>
              <p className="text-xs text-sidebar-muted-foreground">
                <T>Questions, approvals, and failed runs that need you show up here.</T>
              </p>
            </div>
          )}
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter />
    </div>
  );
}
