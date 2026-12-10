import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ChartNoAxesColumnIcon,
  HomeIcon,
  LayoutGridIcon,
  LinkIcon,
  MessageSquareIcon,
  PlusIcon,
  SettingsIcon,
  SquarePenIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  closeAppTab,
  navigateToAppTab,
  openNewAppTab,
  preventMiddleClickMouseDown,
  readCurrentAppTabUrl,
  switchToAppTab,
} from "../appTabNavigation";
import {
  type AppTab,
  type AppTabRouteTarget,
  buildThreadTabUrl,
  parseAppTabTarget,
  useAppTabsStore,
} from "../appTabsStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { isElectron } from "../env";
import { shortcutLabelForCommand } from "../keybindings";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readThreadShell,
  useAllEnvironmentShellsBootstrapped,
  useProject,
  useQuietThreadShell,
  useQuietThreadShells,
} from "../state/entities";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentShell } from "../state/shell";
import { useSpaces } from "../trevize/Spaces";
import { shouldShowInstanceBadge } from "../providerInstances";
import { useEnvironmentIdentities, useEnvironmentMachines } from "../state/environments";
import type { SidebarThreadSummary } from "../types";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";
import { IssueGlyph } from "./issue/issuePresentation";
import { ProjectFavicon } from "./ProjectFavicon";
import { sidebarProviderEntriesAtom } from "./Sidebar";
import { type SidebarProviderEntry, SidebarThreadTooltip } from "./sidebar/SidebarThreadRow";
import { ThreadHoverCardTrigger } from "./ThreadHoverCard";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { Button } from "./ui/button";
import { ScrollArea } from "./ui/scroll-area";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/** Keeps the persisted tabs store in sync with router navigation and closes tabs whose target disappears. */
export function AppTabLifecycle() {
  const router = useRouter();
  const hasMultipleTabs = useAppTabsStore((state) => state.tabs.length > 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to router location and history actions so the active tab tracks navigation
  useEffect(() => {
    let lastActionType: string | null = null;
    const sync = () => {
      const url = readCurrentAppTabUrl(router);
      const stateTabId = router.state.location.state.appTabId;
      const isHistoryTraversal =
        lastActionType !== null && lastActionType !== "PUSH" && lastActionType !== "REPLACE";
      lastActionType = null;
      useAppTabsStore.getState().syncLocation(url, {
        ...(stateTabId ? { stateTabId } : {}),
        isHistoryTraversal,
      });
    };
    sync();
    const unsubscribeHistory = router.history.subscribe(({ action }) => {
      lastActionType = action.type;
    });
    const unsubscribeResolved = router.subscribe("onResolved", sync);
    return () => {
      unsubscribeHistory();
      unsubscribeResolved();
    };
  }, [router]);

  return hasMultipleTabs ? <AppTabDisappearanceWatcher /> : null;
}

function AppTabDisappearanceWatcher() {
  const router = useRouter();
  const tabs = useAppTabsStore((state) => state.tabs);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const threadShells = useQuietThreadShells();
  const allShellsBootstrapped = useAllEnvironmentShellsBootstrapped();
  const draftThreadsByThreadKey = useComposerDraftStore((state) => state.draftThreadsByThreadKey);
  const promotedDraftRedirects = useComposerDraftStore((state) => state.promotedDraftRedirects);
  const spacesState = useSpaces();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes tabs whose thread, draft, space, or environment disappeared and updates promoted draft tabs
  useEffect(() => {
    const store = useAppTabsStore.getState();
    const draftsHydrated = useComposerDraftStore.persist.hasHydrated();
    const drafts = useComposerDraftStore.getState();
    const shellByKey = new Map(
      threadShells.map((shell) => [
        scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)),
        shell,
      ]),
    );

    for (const tab of tabs) {
      const target = parseAppTabTarget(tab.url);
      if (target.kind !== "draft") continue;
      if (draftThreadsByThreadKey[target.draftId]) continue;
      const redirect = promotedDraftRedirects[target.draftId];
      if (redirect) {
        store.replaceTabUrl(tab.id, buildThreadTabUrl(redirect));
      }
    }

    const { nextActiveTab } = store.closeMissingTabs((tab) => {
      const target = parseAppTabTarget(tab.url);
      if (target.kind === "thread") {
        if (catalog.isReady && !catalog.entries.has(target.environmentId)) {
          return true;
        }
        const ref = scopeThreadRef(target.environmentId, target.threadId);
        const shell = shellByKey.get(scopedThreadKey(ref)) ?? readThreadShell(ref);
        if (shell !== null) {
          return shell.archivedAt !== null || shell.deletedAt !== null;
        }
        const shellLive =
          allShellsBootstrapped ||
          appAtomRegistry.get(environmentShell.stateValueAtom(target.environmentId)).status ===
            "live";
        return shellLive && drafts.getDraftThreadByRef(ref) === null;
      }
      if (target.kind === "draft") {
        if (!draftsHydrated) return false;
        return (
          draftThreadsByThreadKey[target.draftId] === undefined &&
          promotedDraftRedirects[target.draftId] === undefined
        );
      }
      if (target.kind === "space") {
        if (!spacesState.loaded) return false;
        return !spacesState.spaces.some((space) => space.id === target.spaceId);
      }
      return false;
    });

    if (nextActiveTab) {
      navigateToAppTab(router, nextActiveTab, { replace: true });
    }
  }, [
    allShellsBootstrapped,
    catalog,
    draftThreadsByThreadKey,
    promotedDraftRedirects,
    router,
    spacesState.loaded,
    spacesState.spaces,
    tabs,
    threadShells,
  ]);

  return null;
}

function firstPromptLine(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.replace(/\s+/g, " ").trim();
  return firstLine ?? "";
}

function AppTabIcon({ kind }: { readonly kind: AppTabRouteTarget["kind"] }) {
  switch (kind) {
    case "thread":
      return <MessageSquareIcon className="size-3" />;
    case "draft":
      return <SquarePenIcon className="size-3" />;
    case "space":
      return <LayoutGridIcon className="size-3" />;
    case "linked-thread":
      return <LinkIcon className="size-3" />;
    case "pull-requests":
      return <PullRequestGlyph.pullRequest className="size-3" />;
    case "issues":
      return <IssueGlyph.issue className="size-3" />;
    case "workflows":
      return <WorkflowIcon className="size-3" />;
    case "settings":
      return <SettingsIcon className="size-3" />;
    case "usage":
      return <ChartNoAxesColumnIcon className="size-3" />;
    case "home":
    case "other":
      return <HomeIcon className="size-3" />;
  }
}

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

function AppTabThreadCard({ thread }: { readonly thread: SidebarThreadSummary }) {
  const project = useProject(scopeProjectRef(thread.environmentId, thread.projectId));
  const providerEntryByInstanceId =
    useAtomValue(sidebarProviderEntriesAtom).get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES;
  const environmentLabel =
    useEnvironmentIdentities().find(
      (environment) => environment.environmentId === thread.environmentId,
    )?.label ?? null;
  const environmentMachine = useEnvironmentMachines().get(thread.environmentId) ?? "server";
  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  return (
    <SidebarThreadTooltip
      thread={thread}
      project={project}
      projectIconFallbacks={[]}
      projectDisplayName={project?.title ?? null}
      environmentLabel={environmentLabel}
      environmentMachine={environmentMachine}
      providerEntry={providerEntry}
      providerEntryByInstanceId={providerEntryByInstanceId}
      showInstanceBadge={
        providerEntry !== null &&
        shouldShowInstanceBadge(providerEntry, providerEntryByInstanceId.values())
      }
      modelInstanceId={modelInstanceId}
      modelLabel={
        selectedModel
          ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
          : thread.modelSelection.model
      }
      branchMismatch={null}
      terminalStatus={null}
      terminalProcessCount={0}
    />
  );
}

function AppTabItem({
  tab,
  active,
  onActivate,
  onClose,
}: {
  readonly tab: AppTab;
  readonly active: boolean;
  readonly onActivate: (tabId: string) => void;
  readonly onClose: (tabId: string) => void;
}) {
  const gt = useGT();
  const itemRef = useRef<HTMLDivElement | null>(null);
  const target = parseAppTabTarget(tab.url);
  const threadRef =
    target.kind === "thread" ? scopeThreadRef(target.environmentId, target.threadId) : null;
  const threadShell = useQuietThreadShell(threadRef);
  const draftSession = useComposerDraftStore((state) =>
    target.kind === "draft" ? state.getDraftSession(target.draftId) : null,
  );
  const draftPrompt = useComposerDraftStore((state) =>
    target.kind === "draft" ? (state.draftsByThreadKey[target.draftId]?.prompt ?? "") : "",
  );
  const draftProject = useProject(
    draftSession ? scopeProjectRef(draftSession.environmentId, draftSession.projectId) : null,
  );
  const spacesState = useSpaces();
  const threadProject = useProject(
    threadShell ? scopeProjectRef(threadShell.environmentId, threadShell.projectId) : null,
  );
  const leadingProject = threadProject ?? draftProject;

  let title: string;
  switch (target.kind) {
    case "thread":
      title = threadShell?.title.trim() || tab.title || gt`Thread`;
      break;
    case "draft": {
      const promptLine = firstPromptLine(draftPrompt);
      title = promptLine || draftProject?.title.trim() || tab.title || gt`New thread`;
      break;
    }
    case "space": {
      const space = spacesState.spaces.find((candidate) => candidate.id === target.spaceId);
      title = space?.name.trim() || tab.title || gt`Space`;
      break;
    }
    case "pull-requests":
      title = gt`Pull requests`;
      break;
    case "issues":
      title = gt({ context: "sidebar link to the list of issues" })`Issues`;
      break;
    case "workflows":
      title = gt`Workflows`;
      break;
    case "settings":
      title = gt`Settings`;
      break;
    case "usage":
      title = gt`Usage`;
      break;
    case "home":
      title = gt({ context: "the home screen" })`Home`;
      break;
    case "linked-thread":
      title = tab.title || gt`Linked thread`;
      break;
    case "other":
      title = tab.title || gt({ context: "browser-style app tab" })`Tab`;
      break;
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- caches the last resolved tab title in the persisted tabs store
  useEffect(() => {
    if (!title || title === tab.title) return;
    useAppTabsStore.getState().updateTabTitles(new Map([[tab.id, title]]));
  }, [tab.id, tab.title, title]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the newly activated tab into view when the strip overflows
  useEffect(() => {
    if (!active) return;
    itemRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const label = (
    <button
      type="button"
      className="cursor-pointer flex min-w-0 flex-1 items-center gap-2 before:absolute before:inset-0 before:-z-10 before:rounded-md"
      onClick={() => onActivate(tab.id)}
    >
      {leadingProject ? (
        <ProjectFavicon project={leadingProject} className="size-4 shrink-0" />
      ) : (
        <span className="flex size-4 shrink-0 items-center justify-center">
          <AppTabIcon kind={target.kind} />
        </span>
      )}
      <span className="truncate">{title}</span>
    </button>
  );
  let trigger: ReactNode;
  if (threadShell) {
    trigger = (
      <ThreadHoverCardTrigger
        card={<AppTabThreadCard thread={threadShell} />}
        side="bottom"
        render={label}
      />
    );
  } else {
    trigger = <SharedTooltipTrigger render={label} label={title} side="bottom" />;
  }

  return (
    <div
      ref={itemRef}
      role="tab"
      aria-selected={active}
      data-app-tab={tab.id}
      data-active-tab={active ? "true" : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onActivate(tab.id);
      }}
      onMouseDown={preventMiddleClickMouseDown}
      onMouseUp={preventMiddleClickMouseDown}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        onClose(tab.id);
      }}
      className={cn(
        "cursor-pointer group/tab relative isolate flex h-8 w-56 shrink-0 items-center gap-1 rounded-md pr-1 pl-2.5 text-sm",
        isElectron && "[-webkit-app-region:no-drag]",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {trigger}
      <button
        type="button"
        aria-label={gt`Close ${{ title }}`}
        className={cn(
          "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/tab:opacity-100",
          active && "opacity-100",
        )}
        onClick={() => onClose(tab.id)}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}

export function AppTabBar() {
  const gt = useGT();
  const router = useRouter();
  const tabs = useAppTabsStore((state) => state.tabs);
  const activeTabId = useAppTabsStore((state) => state.activeTabId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [hasOverflow, setHasOverflow] = useState(false);

  const visible = tabs.length > 1;
  const newTabShortcutLabel = shortcutLabelForCommand(keybindings, "tab.new", {
    context: { rightPanelOpen: false, terminalFocus: false },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks horizontal overflow on the tab scroll viewport for Electron drag-region clipping
  useEffect(() => {
    if (!visible) return;
    const root = scrollAreaRef.current;
    const list = tabListRef.current;
    const viewport = root?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;
    if (!viewport || !list) return;
    const update = () => {
      setHasOverflow(viewport.scrollWidth > viewport.clientWidth + 1);
    };
    update();
    const stopViewport = observeResize(viewport, update);
    const stopList = observeResize(list, update);
    return () => {
      stopViewport();
      stopList();
    };
  }, [visible]);

  if (!visible) return null;

  const newTabLabel = newTabShortcutLabel
    ? gt`New tab (${{ shortcut: newTabShortcutLabel }})`
    : gt`New tab`;

  return (
    <div
      data-app-tab-bar=""
      className={cn(
        "fixed top-0 right-0 left-(--app-tabs-left) z-40 flex h-(--app-tabs-height) items-center border-b border-border/70 bg-background pr-2 pl-(--app-tabs-padding-left) select-none",
        isElectron && "drag-region",
        isElectron && "wco:pr-(--workspace-native-controls-inset)",
      )}
    >
      <div className="flex h-full min-w-0 flex-1 items-center gap-1">
        <ScrollArea
          ref={scrollAreaRef}
          radius="none"
          hideScrollbars
          scrollFade
          focusRing={false}
          className="h-full w-auto min-w-0 max-w-full"
          data-drag-region-clipped-no-drag={isElectron && hasOverflow ? "" : undefined}
          onWheel={(event) => {
            const viewport = scrollAreaRef.current?.querySelector<HTMLElement>(
              '[data-slot="scroll-area-viewport"]',
            );
            if (!viewport || viewport.scrollWidth <= viewport.clientWidth) return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              viewport.scrollLeft += event.deltaY;
            }
          }}
        >
          <div
            ref={tabListRef}
            role="tablist"
            aria-label={gt`Open tabs`}
            className="flex h-full w-max items-center gap-1"
          >
            {tabs.map((tab) => (
              <AppTabItem
                key={tab.id}
                tab={tab}
                active={tab.id === activeTabId}
                onActivate={(tabId) => switchToAppTab(router, tabId)}
                onClose={(tabId) => closeAppTab(router, tabId)}
              />
            ))}
          </div>
        </ScrollArea>
        <span className="shrink-0">
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                className={cn(isElectron && "[-webkit-app-region:no-drag]")}
                aria-label={gt`New tab`}
                onClick={() => openNewAppTab(router, "/")}
              >
                <PlusIcon />
              </Button>
            }
            label={newTabLabel}
            side="bottom"
          />
        </span>
      </div>
    </div>
  );
}
