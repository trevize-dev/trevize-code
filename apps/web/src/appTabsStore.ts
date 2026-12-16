import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { isWorkspacePathname, WORKSPACE_ROUTE_SEGMENT } from "./appExtension/workspaceRoute";
import { DraftId } from "./composerDraftStore";
import { GUEST_PAGE_PATH } from "./guestPage";
import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";

const APP_TABS_STORAGE_KEY = "t3code:app-tabs:v1";
const MAX_CLOSED_APP_TABS = 20;

const IGNORED_TAB_PATHS = new Set([
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
  "/welcome",
  GUEST_PAGE_PATH,
]);

const RESERVED_TWO_SEGMENT_PREFIXES = new Set([
  "draft",
  "spaces",
  "settings",
  "projects",
  "linked",
  WORKSPACE_ROUTE_SEGMENT,
]);

export interface AppTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
}

export interface ClosedAppTab {
  readonly url: string;
  readonly title: string;
  readonly index: number;
}

export type AppTabRouteTarget =
  | { readonly kind: "home" }
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "draft"; readonly draftId: DraftId }
  | { readonly kind: "space"; readonly spaceId: string }
  | {
      readonly kind: "linked-thread";
      readonly viaEnvironmentId: string;
      readonly linkedEnvironmentId: string;
      readonly linkedThreadId: string;
    }
  | { readonly kind: "pull-requests" }
  | { readonly kind: "issues" }
  | { readonly kind: "workflows" }
  | { readonly kind: "settings" }
  | { readonly kind: "usage" }
  | { readonly kind: "other"; readonly pathname: string };

interface SyncLocationOptions {
  readonly stateTabId?: string;
  readonly isHistoryTraversal?: boolean;
}

interface OpenTabOptions {
  readonly title?: string;
  readonly currentUrl?: string;
}

interface CloseTabOptions {
  readonly remember?: boolean;
}

interface CloseTabResult {
  readonly closed: AppTab;
  readonly nextActiveTab: AppTab | null;
  readonly wasActive: boolean;
}

interface AppTabsStoreState {
  tabs: AppTab[];
  activeTabId: string | null;
  closedTabs: ClosedAppTab[];
  syncLocation: (url: string, options?: SyncLocationOptions) => void;
  openTab: (
    url: string,
    options?: OpenTabOptions,
  ) => { readonly tab: AppTab; readonly created: boolean };
  selectTab: (id: string) => AppTab | null;
  selectRelativeTab: (delta: 1 | -1) => AppTab | null;
  selectTabByNumber: (number: number) => AppTab | null;
  closeTab: (id: string, options?: CloseTabOptions) => CloseTabResult | null;
  closeMissingTabs: (isMissing: (tab: AppTab) => boolean) => {
    readonly nextActiveTab: AppTab | null;
  };
  reopenClosedTab: (isValid?: (entry: ClosedAppTab) => boolean) => AppTab | null;
  replaceTabUrl: (id: string, url: string) => void;
  updateTabTitles: (titlesById: ReadonlyMap<string, string>) => void;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function splitAppTabUrl(url: string): { readonly pathname: string; readonly search: string } {
  const withoutHash = url.split("#", 1)[0] ?? "";
  const queryIndex = withoutHash.indexOf("?");
  const rawPathname = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const search = queryIndex === -1 ? "" : withoutHash.slice(queryIndex);
  const ensuredLeadingSlash = rawPathname.startsWith("/") ? rawPathname : `/${rawPathname}`;
  const pathname =
    ensuredLeadingSlash.length > 1 && ensuredLeadingSlash.endsWith("/")
      ? ensuredLeadingSlash.slice(0, -1)
      : ensuredLeadingSlash;
  return { pathname, search };
}

export function normalizeAppTabUrl(url: string): string {
  const { pathname, search } = splitAppTabUrl(url);
  return `${pathname}${search}`;
}

function isIgnoredAppTabPathname(pathname: string): boolean {
  const normalized = splitAppTabUrl(pathname).pathname;
  return IGNORED_TAB_PATHS.has(normalized) || isWorkspacePathname(normalized);
}

export function buildThreadTabUrl(ref: ScopedThreadRef): string {
  return `/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`;
}

export function buildSpaceTabUrl(spaceId: string): string {
  return `/spaces/${encodeURIComponent(spaceId)}`;
}

export function parseAppTabTarget(url: string): AppTabRouteTarget {
  const { pathname } = splitAppTabUrl(url);
  if (pathname === "/" || pathname === "/new") {
    return { kind: "home" };
  }
  if (pathname === "/pull-requests") {
    return { kind: "pull-requests" };
  }
  if (pathname === "/issues") {
    return { kind: "issues" };
  }
  if (pathname === "/workflows") {
    return { kind: "workflows" };
  }
  if (pathname === "/settings" || pathname.startsWith("/settings/")) {
    return { kind: "settings" };
  }
  if (pathname === "/usage") {
    return { kind: "usage" };
  }

  const segments = pathname.slice(1).split("/");
  if (segments.length === 2 && segments[0] && segments[1]) {
    if (segments[0] === "draft") {
      return { kind: "draft", draftId: DraftId.make(decodeSegment(segments[1])) };
    }
    if (segments[0] === "spaces") {
      return { kind: "space", spaceId: decodeSegment(segments[1]) };
    }
    if (!RESERVED_TWO_SEGMENT_PREFIXES.has(segments[0])) {
      return {
        kind: "thread",
        environmentId: EnvironmentId.make(decodeSegment(segments[0])),
        threadId: ThreadId.make(decodeSegment(segments[1])),
      };
    }
  }

  if (
    segments.length === 4 &&
    segments[0] === "linked" &&
    segments[1] &&
    segments[2] &&
    segments[3]
  ) {
    return {
      kind: "linked-thread",
      viaEnvironmentId: decodeSegment(segments[1]),
      linkedEnvironmentId: decodeSegment(segments[2]),
      linkedThreadId: decodeSegment(segments[3]),
    };
  }

  return { kind: "other", pathname };
}

/** Deduplication identity for threads and spaces so they never open in two tabs. */
export function appTabDedupeKey(url: string): string | null {
  const target = parseAppTabTarget(url);
  if (target.kind === "thread") {
    return `thread:${target.environmentId}/${target.threadId}`;
  }
  if (target.kind === "space") {
    return `space:${target.spaceId}`;
  }
  return null;
}

function sameClosedEntry(left: ClosedAppTab, right: ClosedAppTab): boolean {
  const leftKey = appTabDedupeKey(left.url);
  const rightKey = appTabDedupeKey(right.url);
  if (leftKey !== null || rightKey !== null) {
    return leftKey === rightKey;
  }
  return left.url === right.url;
}

function resolveActiveTabIndex(tabs: readonly AppTab[], activeTabId: string | null): number {
  if (tabs.length === 0) return -1;
  if (activeTabId !== null) {
    const index = tabs.findIndex((tab) => tab.id === activeTabId);
    if (index !== -1) return index;
  }
  return 0;
}

function isPersistedAppTab(value: unknown): value is AppTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AppTab>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.url === "string" &&
    candidate.url.length > 0 &&
    typeof candidate.title === "string"
  );
}

function isPersistedClosedAppTab(value: unknown): value is ClosedAppTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ClosedAppTab>;
  return (
    typeof candidate.url === "string" &&
    candidate.url.length > 0 &&
    typeof candidate.title === "string" &&
    typeof candidate.index === "number" &&
    Number.isSafeInteger(candidate.index) &&
    candidate.index >= 0
  );
}

function sanitizePersistedState(
  persisted: unknown,
): Pick<AppTabsStoreState, "tabs" | "activeTabId" | "closedTabs"> {
  const raw = persisted as Partial<
    Pick<AppTabsStoreState, "tabs" | "activeTabId" | "closedTabs">
  > | null;
  const seenIds = new Set<string>();
  const seenDedupeKeys = new Set<string>();
  const tabs: AppTab[] = [];
  if (Array.isArray(raw?.tabs)) {
    for (const candidate of raw.tabs) {
      if (!isPersistedAppTab(candidate)) continue;
      const url = normalizeAppTabUrl(candidate.url);
      if (isIgnoredAppTabPathname(url)) continue;
      if (seenIds.has(candidate.id)) continue;
      const dedupeKey = appTabDedupeKey(url);
      if (dedupeKey !== null && seenDedupeKeys.has(dedupeKey)) continue;
      seenIds.add(candidate.id);
      if (dedupeKey !== null) seenDedupeKeys.add(dedupeKey);
      tabs.push({ id: candidate.id, url, title: candidate.title });
    }
  }
  const activeTabId =
    typeof raw?.activeTabId === "string" && tabs.some((tab) => tab.id === raw.activeTabId)
      ? raw.activeTabId
      : (tabs[0]?.id ?? null);
  const closedTabs: ClosedAppTab[] = [];
  if (Array.isArray(raw?.closedTabs)) {
    for (const candidate of raw.closedTabs) {
      if (!isPersistedClosedAppTab(candidate)) continue;
      const url = normalizeAppTabUrl(candidate.url);
      if (isIgnoredAppTabPathname(url)) continue;
      const entry: ClosedAppTab = { url, title: candidate.title, index: candidate.index };
      if (!closedTabs.some((existing) => sameClosedEntry(existing, entry))) {
        closedTabs.push(entry);
      }
      if (closedTabs.length >= MAX_CLOSED_APP_TABS) break;
    }
  }
  return { tabs, activeTabId, closedTabs };
}

function updateTabAt(
  tabs: readonly AppTab[],
  index: number,
  url: string,
  title?: string,
): AppTab[] {
  const current = tabs[index];
  if (!current) return [...tabs];
  const sameResource =
    current.url === url ||
    (appTabDedupeKey(current.url) !== null &&
      appTabDedupeKey(current.url) === appTabDedupeKey(url));
  const nextTitle = title !== undefined ? title : sameResource ? current.title : "";
  if (current.url === url && current.title === nextTitle) return [...tabs];
  const next = [...tabs];
  next[index] = { ...current, url, title: nextTitle };
  return next;
}

export const useAppTabsStore = create<AppTabsStoreState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      closedTabs: [],

      syncLocation: (rawUrl, options) => {
        const url = normalizeAppTabUrl(rawUrl);
        if (isIgnoredAppTabPathname(url)) return;
        const state = get();
        if (state.tabs.length === 0) {
          const tab: AppTab = { id: randomUUID(), url, title: "" };
          set({ tabs: [tab], activeTabId: tab.id });
          return;
        }

        const activeIndex = resolveActiveTabIndex(state.tabs, state.activeTabId);
        const activeTab = state.tabs[activeIndex];
        if (!activeTab) return;

        const dedupeKey = appTabDedupeKey(url);
        const stateTabIndex = options?.stateTabId
          ? state.tabs.findIndex((tab) => tab.id === options.stateTabId)
          : -1;
        const dedupeTabIndex =
          dedupeKey !== null
            ? state.tabs.findIndex((tab) => appTabDedupeKey(tab.url) === dedupeKey)
            : -1;

        if (options?.isHistoryTraversal) {
          if (stateTabIndex !== -1) {
            const target = state.tabs[stateTabIndex]!;
            const nextTabs = updateTabAt(state.tabs, stateTabIndex, url);
            set({ tabs: nextTabs, activeTabId: target.id });
            return;
          }
          if (dedupeTabIndex !== -1) {
            const target = state.tabs[dedupeTabIndex]!;
            const nextTabs = updateTabAt(state.tabs, dedupeTabIndex, url);
            set({ tabs: nextTabs, activeTabId: target.id });
            return;
          }
          if (url !== activeTab.url) {
            const exactIndex = state.tabs.findIndex(
              (tab, index) => index !== activeIndex && tab.url === url,
            );
            if (exactIndex !== -1) {
              set({ activeTabId: state.tabs[exactIndex]!.id });
              return;
            }
          }
        } else {
          if (dedupeTabIndex !== -1) {
            const target = state.tabs[dedupeTabIndex]!;
            const nextTabs = updateTabAt(state.tabs, dedupeTabIndex, url);
            set({ tabs: nextTabs, activeTabId: target.id });
            return;
          }
          if (stateTabIndex !== -1) {
            const target = state.tabs[stateTabIndex]!;
            const nextTabs = updateTabAt(state.tabs, stateTabIndex, url);
            set({ tabs: nextTabs, activeTabId: target.id });
            return;
          }
        }

        const nextTabs = updateTabAt(state.tabs, activeIndex, url);
        if (nextTabs[activeIndex] !== activeTab || state.activeTabId !== activeTab.id) {
          set({ tabs: nextTabs, activeTabId: activeTab.id });
        }
      },

      openTab: (rawUrl, options) => {
        const url = normalizeAppTabUrl(rawUrl);
        const state = get();
        let tabs = state.tabs;
        if (tabs.length === 0 && options?.currentUrl) {
          const seedUrl = normalizeAppTabUrl(options.currentUrl);
          if (!isIgnoredAppTabPathname(seedUrl)) {
            tabs = [{ id: randomUUID(), url: seedUrl, title: "" }];
          }
        }

        const dedupeKey = appTabDedupeKey(url);
        if (dedupeKey !== null) {
          const existing = tabs.find((tab) => appTabDedupeKey(tab.url) === dedupeKey);
          if (existing) {
            set({ tabs, activeTabId: existing.id });
            return { tab: existing, created: false };
          }
        }

        const tab: AppTab = {
          id: randomUUID(),
          url,
          title: options?.title ?? "",
        };
        set({
          tabs: [...tabs, tab],
          activeTabId: tab.id,
        });
        return { tab, created: true };
      },

      selectTab: (id) => {
        const state = get();
        const tab = state.tabs.find((candidate) => candidate.id === id) ?? null;
        if (!tab) return null;
        if (state.activeTabId !== tab.id) {
          set({ activeTabId: tab.id });
        }
        return tab;
      },

      selectRelativeTab: (delta) => {
        const state = get();
        if (state.tabs.length <= 1) return null;
        const activeIndex = resolveActiveTabIndex(state.tabs, state.activeTabId);
        const nextIndex = (activeIndex + delta + state.tabs.length) % state.tabs.length;
        const nextTab = state.tabs[nextIndex] ?? null;
        if (!nextTab) return null;
        set({ activeTabId: nextTab.id });
        return nextTab;
      },

      selectTabByNumber: (number) => {
        const state = get();
        if (state.tabs.length <= 1 || number < 1 || number > 9) return null;
        const target =
          number === 9 ? (state.tabs.at(-1) ?? null) : (state.tabs[number - 1] ?? null);
        if (!target) return null;
        if (state.activeTabId !== target.id) {
          set({ activeTabId: target.id });
        }
        return target;
      },

      closeTab: (id, options) => {
        const state = get();
        if (state.tabs.length <= 1) return null;
        const index = state.tabs.findIndex((tab) => tab.id === id);
        if (index === -1) return null;
        const closed = state.tabs[index]!;
        const nextTabs = state.tabs.filter((tab) => tab.id !== id);
        const wasActive = state.activeTabId === id;
        const nextActiveTab = wasActive
          ? (nextTabs[Math.min(index, nextTabs.length - 1)] ?? nextTabs[0] ?? null)
          : (nextTabs.find((tab) => tab.id === state.activeTabId) ?? nextTabs[0] ?? null);
        const nextClosedEntry: ClosedAppTab = {
          url: closed.url,
          title: closed.title,
          index,
        };
        const nextClosedTabs =
          options?.remember === false
            ? state.closedTabs
            : [
                nextClosedEntry,
                ...state.closedTabs.filter((entry) => !sameClosedEntry(entry, nextClosedEntry)),
              ].slice(0, MAX_CLOSED_APP_TABS);

        set({
          tabs: nextTabs,
          activeTabId: nextActiveTab?.id ?? null,
          closedTabs: nextClosedTabs,
        });
        return { closed, nextActiveTab, wasActive };
      },

      closeMissingTabs: (isMissing) => {
        const state = get();
        if (state.tabs.length <= 1) return { nextActiveTab: null };
        const activeIndex = resolveActiveTabIndex(state.tabs, state.activeTabId);
        const activeTab = state.tabs[activeIndex] ?? null;
        const remaining = state.tabs.filter((tab) => !isMissing(tab));
        if (remaining.length === state.tabs.length) {
          return { nextActiveTab: null };
        }
        if (remaining.length === 0) {
          const fallback: AppTab = { id: randomUUID(), url: "/", title: "" };
          set({ tabs: [fallback], activeTabId: fallback.id });
          return { nextActiveTab: fallback };
        }
        const activeStillOpen =
          activeTab !== null && remaining.some((tab) => tab.id === activeTab.id);
        if (activeStillOpen) {
          set({ tabs: remaining });
          return { nextActiveTab: null };
        }
        const nextActiveTab =
          remaining[Math.min(activeIndex, remaining.length - 1)] ?? remaining[0]!;
        set({ tabs: remaining, activeTabId: nextActiveTab.id });
        return { nextActiveTab };
      },

      reopenClosedTab: (isValid) => {
        const state = get();
        if (state.closedTabs.length === 0) return null;
        const nextClosedTabs = [...state.closedTabs];
        while (nextClosedTabs.length > 0) {
          const entry = nextClosedTabs.shift()!;
          if (isValid && !isValid(entry)) {
            continue;
          }
          const dedupeKey = appTabDedupeKey(entry.url);
          if (dedupeKey !== null) {
            const existing = state.tabs.find((tab) => appTabDedupeKey(tab.url) === dedupeKey);
            if (existing) {
              set({ activeTabId: existing.id, closedTabs: nextClosedTabs });
              return existing;
            }
          }
          const reopened: AppTab = {
            id: randomUUID(),
            url: entry.url,
            title: entry.title,
          };
          const insertAt = Math.min(entry.index, state.tabs.length);
          const nextTabs = [...state.tabs];
          nextTabs.splice(insertAt, 0, reopened);
          set({
            tabs: nextTabs,
            activeTabId: reopened.id,
            closedTabs: nextClosedTabs,
          });
          return reopened;
        }
        set({ closedTabs: nextClosedTabs });
        return null;
      },

      replaceTabUrl: (id, rawUrl) => {
        const url = normalizeAppTabUrl(rawUrl);
        const state = get();
        const index = state.tabs.findIndex((tab) => tab.id === id);
        if (index === -1) return;
        const dedupeKey = appTabDedupeKey(url);
        if (dedupeKey !== null) {
          const duplicate = state.tabs.find(
            (tab, tabIndex) => tabIndex !== index && appTabDedupeKey(tab.url) === dedupeKey,
          );
          if (duplicate) {
            const nextTabs = state.tabs.filter((tab) => tab.id !== id);
            set({
              tabs: nextTabs,
              activeTabId: state.activeTabId === id ? duplicate.id : state.activeTabId,
            });
            return;
          }
        }
        const nextTabs = updateTabAt(state.tabs, index, url);
        set({ tabs: nextTabs });
      },

      updateTabTitles: (titlesById) => {
        const state = get();
        let changed = false;
        const nextTabs = state.tabs.map((tab) => {
          const nextTitle = titlesById.get(tab.id);
          if (nextTitle === undefined || nextTitle === tab.title) return tab;
          changed = true;
          return { ...tab, title: nextTitle };
        });
        if (changed) {
          set({ tabs: nextTabs });
        }
      },
    }),
    {
      name: APP_TABS_STORAGE_KEY,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      migrate: (persisted) => sanitizePersistedState(persisted),
      partialize: ({ tabs, activeTabId, closedTabs }) => ({ tabs, activeTabId, closedTabs }),
    },
  ),
);
