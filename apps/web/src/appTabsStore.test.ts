import { describe, expect, it } from "vite-plus/test";

import { appTabDedupeKey, parseAppTabTarget, useAppTabsStore } from "./appTabsStore";

function resetStore() {
  useAppTabsStore.setState({ tabs: [], activeTabId: null, closedTabs: [] });
}

describe("appTabsStore", () => {
  it("parses route targets and deduplicates threads and spaces only", () => {
    expect(parseAppTabTarget("/local/thread-1?focus=1")).toEqual({
      kind: "thread",
      environmentId: "local",
      threadId: "thread-1",
    });
    expect(parseAppTabTarget("/spaces/space-1?tab=agent-2")).toEqual({
      kind: "space",
      spaceId: "space-1",
    });
    expect(parseAppTabTarget("/draft/draft-1")).toEqual({
      kind: "draft",
      draftId: "draft-1",
    });
    expect(parseAppTabTarget("/settings/general")).toEqual({ kind: "settings" });
    expect(parseAppTabTarget("/pull-requests?state=open")).toEqual({ kind: "pull-requests" });

    expect(appTabDedupeKey("/local/thread-1?foo=bar")).toBe("thread:local/thread-1");
    expect(appTabDedupeKey("/spaces/space-1?tab=agent-2")).toBe("space:space-1");
    expect(appTabDedupeKey("/draft/draft-1")).toBeNull();
    expect(appTabDedupeKey("/")).toBeNull();
    expect(appTabDedupeKey("/settings")).toBeNull();
  });

  it("switches to an existing tab instead of duplicating a thread or space", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/local/thread-1");
    const { tab: second, created } = store.openTab("/spaces/space-1");
    expect(created).toBe(true);
    expect(useAppTabsStore.getState().tabs).toHaveLength(2);
    expect(useAppTabsStore.getState().activeTabId).toBe(second.id);

    // Opening the first thread again switches back instead of creating a third tab.
    const reopened = store.openTab("/local/thread-1");
    expect(reopened.created).toBe(false);
    expect(useAppTabsStore.getState().tabs).toHaveLength(2);
    expect(useAppTabsStore.getState().activeTabId).toBe(useAppTabsStore.getState().tabs[0]!.id);

    // Navigating normally to the space already open in tab 2 switches to tab 2 and keeps tab 1's URL.
    store.syncLocation("/spaces/space-1?tab=agent-9");
    const state = useAppTabsStore.getState();
    expect(state.activeTabId).toBe(second.id);
    expect(state.tabs[0]!.url).toBe("/local/thread-1");
    expect(state.tabs[1]!.url).toBe("/spaces/space-1?tab=agent-9");
  });

  it("tracks back/forward traversal via stateTabId or matching URL", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/pull-requests");
    const firstId = useAppTabsStore.getState().tabs[0]!.id;
    const { tab: second } = store.openTab("/issues");
    expect(useAppTabsStore.getState().activeTabId).toBe(second.id);

    // History back to an unstamped initial entry matches tab 1 by URL.
    store.syncLocation("/pull-requests", { isHistoryTraversal: true });
    expect(useAppTabsStore.getState().activeTabId).toBe(firstId);

    // History forward stamped with stateTabId activates tab 2.
    store.syncLocation("/issues", { stateTabId: second.id, isHistoryTraversal: true });
    expect(useAppTabsStore.getState().activeTabId).toBe(second.id);
  });

  it("closes tabs, picks the adjacent tab, and reopens closed tabs while skipping invalid ones", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/local/thread-1");
    const firstId = useAppTabsStore.getState().tabs[0]!.id;
    const { tab: second } = store.openTab("/local/thread-2");
    const { tab: third } = store.openTab("/local/thread-3");

    // Closing the active last tab activates tab 2.
    const closeThird = store.closeTab(third.id);
    expect(closeThird?.wasActive).toBe(true);
    expect(closeThird?.nextActiveTab?.id).toBe(second.id);

    // Closing tab 2 activates tab 1.
    const closeSecond = store.closeTab(second.id);
    expect(closeSecond?.nextActiveTab?.id).toBe(firstId);

    // Cannot close the last remaining tab.
    expect(store.closeTab(firstId)).toBeNull();

    // Reopen skips an invalid entry (thread-2 deleted) and restores thread-3.
    const restored = store.reopenClosedTab((entry) => entry.url !== "/local/thread-2");
    expect(restored?.url).toBe("/local/thread-3");
    expect(useAppTabsStore.getState().tabs).toHaveLength(2);
    expect(useAppTabsStore.getState().activeTabId).toBe(restored?.id);
  });

  it("closes missing tabs when threads or spaces disappear", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/local/thread-1");
    const { tab: second } = store.openTab("/local/thread-2");
    const { tab: third } = store.openTab("/spaces/space-1");
    store.selectTab(second.id);

    // Background missing tab closes silently without navigation.
    const bgResult = store.closeMissingTabs((tab) => tab.id === third.id);
    expect(bgResult.nextActiveTab).toBeNull();
    expect(useAppTabsStore.getState().tabs.map((tab) => tab.url)).toEqual([
      "/local/thread-1",
      "/local/thread-2",
    ]);

    // Active missing tab closes and returns the remaining tab to navigate to.
    const activeResult = store.closeMissingTabs((tab) => tab.id === second.id);
    expect(activeResult.nextActiveTab?.url).toBe("/local/thread-1");
    expect(useAppTabsStore.getState().tabs).toHaveLength(1);
    expect(useAppTabsStore.getState().closedTabs).toHaveLength(0);
  });

  it("navigates relative tabs and tab numbers 1-9", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/local/thread-1");
    const { tab: second } = store.openTab("/local/thread-2");
    const { tab: third } = store.openTab("/local/thread-3");

    expect(store.selectRelativeTab(1)?.url).toBe("/local/thread-1");
    expect(store.selectRelativeTab(-1)?.id).toBe(third.id);
    expect(store.selectTabByNumber(2)?.id).toBe(second.id);
    expect(store.selectTabByNumber(9)?.id).toBe(third.id);
    expect(store.selectTabByNumber(5)).toBeNull();
  });

  it("ignores /workspace extension routes so Code tabs stay intact across mode switches", () => {
    resetStore();
    const store = useAppTabsStore.getState();
    store.syncLocation("/local/thread-1");
    store.syncLocation("/workspace");
    store.syncLocation("/workspace/acme");
    store.syncLocation("/workspace/acme/spaces/checkout");

    expect(parseAppTabTarget("/workspace/acme")).toEqual({
      kind: "other",
      pathname: "/workspace/acme",
    });
    expect(useAppTabsStore.getState().tabs).toHaveLength(1);
    expect(useAppTabsStore.getState().tabs[0]?.url).toBe("/local/thread-1");
  });
});
