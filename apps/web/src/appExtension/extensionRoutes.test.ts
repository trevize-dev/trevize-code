import { describe, expect, it } from "vite-plus/test";

import { extensionSettingsPagePath, resolveExtensionSettingsPage } from "./settingsPages";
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

describe("extension settings pages", () => {
  const page = {
    id: "workspace",
    label: "Workspace",
    icon: () => null,
    Component: () => null,
  };

  it("resolves only pages the extension contributes", () => {
    const extension = { settingsSection: { heading: "Trevize", pages: [page] } };
    expect(resolveExtensionSettingsPage(extension, extensionSettingsPagePath("workspace"))).toBe(
      page,
    );
    expect(resolveExtensionSettingsPage(extension, "/settings/extension/workspace/")).toBe(page);
    expect(resolveExtensionSettingsPage(extension, "/settings/extension/billing")).toBeNull();
    expect(resolveExtensionSettingsPage(extension, "/settings/general")).toBeNull();
    expect(resolveExtensionSettingsPage(extension, "/settings/extension/%E0%A4%A")).toBeNull();
    expect(resolveExtensionSettingsPage({}, extensionSettingsPagePath("workspace"))).toBeNull();
  });
});
