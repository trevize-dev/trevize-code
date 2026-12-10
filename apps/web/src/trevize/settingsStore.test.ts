import { describe, expect, it } from "vite-plus/test";

import { syncSettings } from "./settingsStore";

describe("syncSettings", () => {
  const settings = {
    baseUrl: "https://app.trevize.example.test",
    workspaceId: null,
    autoConnect: true,
    cloudAdapter: false,
    cloudServerUrl: null,
    managedOrigins: [],
  };

  it("never pairs in the background on the hosted web app", () => {
    expect(syncSettings(settings, true).autoConnect).toBe(false);
  });

  it("keeps the user's choice elsewhere", () => {
    expect(syncSettings(settings, false).autoConnect).toBe(true);
  });
});
