import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { TrevizeSync } from "@t3tools/client-runtime/trevize";
import { TAB_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";

import {
  type AppTab,
  type ClosedAppTab,
  buildThreadTabUrl,
  normalizeAppTabUrl,
  parseAppTabTarget,
  useAppTabsStore,
} from "./appTabsStore";
import { isCommandPaletteOpen } from "./commandPaletteBus";
import { useComposerDraftStore } from "./composerDraftStore";
import { environmentCatalog } from "./connection/catalog";
import type { ShortcutMatchContext } from "./keybindings";
import { isMacPlatform } from "./lib/utils";
import { isModelPickerOpen } from "./modelPickerVisibility";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { type CommandHandlers, registerCommands } from "./shortcuts/dispatcher";
import { readThreadShell } from "./state/entities";
import { environmentShell } from "./state/shell";
import * as Trevize from "./trevize/commands";

declare module "@tanstack/react-router" {
  interface HistoryState {
    appTabId?: string;
  }
}

export function readCurrentAppTabUrl(router: AnyRouter): string {
  return normalizeAppTabUrl(`${router.state.location.pathname}${router.state.location.searchStr}`);
}

export function navigateToAppTab(
  router: AnyRouter,
  tab: Pick<AppTab, "id" | "url">,
  options?: { readonly replace?: boolean },
): void {
  void router.navigate({
    href: tab.url,
    state: { appTabId: tab.id },
    ...(options?.replace ? { replace: true } : {}),
  });
}

export function openNewAppTab(router: AnyRouter, url = "/"): AppTab {
  const { tab } = useAppTabsStore.getState().openTab(url, {
    currentUrl: readCurrentAppTabUrl(router),
  });
  navigateToAppTab(router, tab);
  return tab;
}

export function switchToAppTab(router: AnyRouter, tabId: string): void {
  const tab = useAppTabsStore.getState().selectTab(tabId);
  if (!tab) return;
  navigateToAppTab(router, tab);
}

export function closeAppTab(router: AnyRouter, tabId: string): boolean {
  const result = useAppTabsStore.getState().closeTab(tabId);
  if (!result) return false;
  if (result.wasActive && result.nextActiveTab) {
    navigateToAppTab(router, result.nextActiveTab);
  }
  return true;
}

export function closeActiveAppTab(router: AnyRouter): boolean {
  const { activeTabId } = useAppTabsStore.getState();
  if (!activeTabId) return false;
  return closeAppTab(router, activeTabId);
}

function isClosedAppTabValid(entry: ClosedAppTab): boolean {
  const target = parseAppTabTarget(entry.url);
  if (target.kind === "thread") {
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    if (catalog.isReady && !catalog.entries.has(target.environmentId)) {
      return false;
    }
    const ref = scopeThreadRef(target.environmentId, target.threadId);
    const shell = readThreadShell(ref);
    if (shell !== null) {
      return shell.archivedAt === null && shell.deletedAt === null;
    }
    const shellStatus = appAtomRegistry.get(
      environmentShell.stateValueAtom(target.environmentId),
    ).status;
    if (
      shellStatus === "live" &&
      useComposerDraftStore.getState().getDraftThreadByRef(ref) === null
    ) {
      return false;
    }
    return true;
  }
  if (target.kind === "draft") {
    const drafts = useComposerDraftStore.getState();
    return (
      drafts.getDraftSession(target.draftId) !== null ||
      drafts.getPromotedDraftRedirect(target.draftId) !== null
    );
  }
  if (target.kind === "space") {
    const sync = appAtomRegistry.get(Trevize.syncStateValueAtom);
    if (sync.lastSyncedAt === null) return true;
    return (
      TrevizeSync.hasCloudEnvironments(sync) &&
      sync.spaces.some((space) => space.id === target.spaceId)
    );
  }
  return true;
}

export function reopenClosedAppTab(router: AnyRouter): boolean {
  const reopened = useAppTabsStore.getState().reopenClosedTab(isClosedAppTabValid);
  if (!reopened) return false;
  const target = parseAppTabTarget(reopened.url);
  if (target.kind === "draft") {
    const redirect = useComposerDraftStore.getState().getPromotedDraftRedirect(target.draftId);
    if (redirect) {
      const nextUrl = buildThreadTabUrl(redirect);
      useAppTabsStore.getState().replaceTabUrl(reopened.id, nextUrl);
      const updated = useAppTabsStore.getState().tabs.find((tab) => tab.id === reopened.id);
      if (updated) {
        navigateToAppTab(router, updated);
        return true;
      }
    }
  }
  navigateToAppTab(router, reopened);
  return true;
}

function isAppTabModClick(event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): boolean {
  if (event.altKey || event.shiftKey) return false;
  return isMacPlatform(navigator.platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function preventMiddleClickMouseDown(event: {
  readonly button: number;
  preventDefault: () => void;
}): void {
  if (event.button === 1) {
    event.preventDefault();
  }
}

export function openAppTabOnModClick(
  event: {
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
    preventDefault: () => void;
  },
  router: AnyRouter,
  url: string,
): boolean {
  if (!isAppTabModClick(event)) return false;
  event.preventDefault();
  openNewAppTab(router, url);
  return true;
}

export function openAppTabOnAuxClick(
  event: { readonly button: number; preventDefault: () => void },
  router: AnyRouter,
  url: string,
): boolean {
  if (event.button !== 1) return false;
  event.preventDefault();
  openNewAppTab(router, url);
  return true;
}

export function registerAppTabCommands(
  router: AnyRouter,
  readContext: () => Partial<ShortcutMatchContext>,
): () => void {
  const jumpHandlers: CommandHandlers = {};
  for (const [index, command] of TAB_JUMP_KEYBINDING_COMMANDS.entries()) {
    jumpHandlers[command] = (event) => {
      if (isModelPickerOpen() || useAppTabsStore.getState().tabs.length <= 1) return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return true;
      const target = useAppTabsStore.getState().selectTabByNumber(index + 1);
      if (target) navigateToAppTab(router, target);
      return true;
    };
  }

  return registerCommands(
    {
      "tab.new": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openNewAppTab(router, "/");
        return true;
      },
      "tab.close": (event) => {
        if (useAppTabsStore.getState().tabs.length <= 1) return false;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) closeActiveAppTab(router);
        return true;
      },
      "tab.next": (event) => {
        if (useAppTabsStore.getState().tabs.length <= 1) return false;
        event.preventDefault();
        event.stopPropagation();
        const next = useAppTabsStore.getState().selectRelativeTab(1);
        if (next) navigateToAppTab(router, next);
        return true;
      },
      "tab.previous": (event) => {
        if (useAppTabsStore.getState().tabs.length <= 1) return false;
        event.preventDefault();
        event.stopPropagation();
        const previous = useAppTabsStore.getState().selectRelativeTab(-1);
        if (previous) navigateToAppTab(router, previous);
        return true;
      },
      "view.reopenClosed": (event) => {
        if (useAppTabsStore.getState().closedTabs.length === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) reopenClosedAppTab(router);
        return true;
      },
      ...jumpHandlers,
    },
    {
      capture: true,
      when: () => !isCommandPaletteOpen(),
      context: () => ({
        ...readContext(),
        multipleTabsOpen: useAppTabsStore.getState().tabs.length > 1,
      }),
    },
  );
}
