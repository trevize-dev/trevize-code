import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  defaultTrevizeCloudServerUrl,
  defaultTrevizeSettings,
  syncSettings,
} from "./settingsStore";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("defaultTrevizeSettings", () => {
  it("keeps cloudServerUrl null even when VITE_TREVIZE_CLOUD_SERVER_URL is set", () => {
    vi.stubEnv("VITE_TREVIZE_CLOUD_SERVER_URL", "  https://cloud-pr.trevize.example.test  ");

    expect(defaultTrevizeCloudServerUrl()).toBe("https://cloud-pr.trevize.example.test");
    expect(defaultTrevizeSettings().cloudServerUrl).toBeNull();
  });
});

describe("syncSettings", () => {
  const settings = {
    baseUrl: "https://app.trevize.example.test",
    workspaceId: null,
    autoConnect: true,
    cloudAdapter: false,
    cloudServerUrl: null,
    cloudAdapterOverrides: [],
    managedOrigins: [],
  };

  it("never pairs in the background on the hosted web app", () => {
    expect(syncSettings(settings, true).autoConnect).toBe(false);
  });

  it("keeps the user's choice elsewhere", () => {
    expect(syncSettings(settings, false).autoConnect).toBe(true);
  });
});
