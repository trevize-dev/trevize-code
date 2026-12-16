import { describe, expect, it } from "vite-plus/test";

import { parseWorkspaceSettingsPath, workspaceSettingsPath } from "./settingsPages";
import { isWorkspacePathname } from "./workspaceRoute";

describe("isWorkspacePathname", () => {
  it("matches workspace links, with or without a query, and nothing else", () => {
    expect(isWorkspacePathname("/workspace")).toBe(true);
    expect(isWorkspacePathname("/workspace?openThread=t-1")).toBe(true);
    expect(isWorkspacePathname("/workspace/acme/conversations/t-1")).toBe(true);
    expect(isWorkspacePathname("/workspaces/acme")).toBe(false);
    expect(isWorkspacePathname("/env-1/workspace")).toBe(false);
  });
});

describe("workspace settings paths", () => {
  it("carries the workspace and page in the path, and leaves Code's own pages alone", () => {
    expect(parseWorkspaceSettingsPath(workspaceSettingsPath("acme", "members"))).toEqual({
      workspaceSlug: "acme",
      pageId: "members",
    });
    expect(parseWorkspaceSettingsPath("/settings/workspace/acme/members/")).not.toBeNull();
    expect(parseWorkspaceSettingsPath("/settings/workspace/acme")).toBeNull();
    expect(parseWorkspaceSettingsPath("/settings/general")).toBeNull();
    expect(parseWorkspaceSettingsPath("/settings/workspace/%E0%A4%A/members")).toBeNull();
  });
});
