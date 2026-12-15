import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isCloudSession: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("offers Archive in place of Settle on a cloud session, even without permission", () => {
    for (const isSettled of [false, true]) {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isCloudSession: true,
        isSettled,
      });
      const ids = items.map((item) => item.id);
      expect(ids).toContain("archive-session");
      expect(ids).not.toContain("settle");
      expect(ids).not.toContain("unsettle");
      expect(items.find((item) => item.id === "archive-session")?.disabled).toBeUndefined();
    }
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it("includes extension resource actions and keeps them enabled for read-only connections", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      extensionActions: [{ id: "open-in-trevize", label: "Open in Trevize" }],
    });
    const extensionItem = items.find((item) => item.id === "extension-resource:open-in-trevize");
    expect(extensionItem).toMatchObject({
      id: "extension-resource:open-in-trevize",
      label: "Open in Trevize",
    });
    expect(extensionItem?.disabled).toBeUndefined();
  });
});
