import { describe, expect, it } from "@effect/vitest";
import {
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  DEFAULT_TREVIZE_CLOUD_SERVER_URL,
  cloudApiConfigFromPrepared,
  makeCloudAdapterUnsupportedError,
  makeTrevizeCloudAdapterClient,
  normalizeCloudServerUrl,
  resolveTrevizeCloudServerUrl,
} from "./cloudSession.ts";

describe("cloudSession adapter-only helpers", () => {
  it("resolves unset cloudServerUrl to build default or DEFAULT_TREVIZE_CLOUD_SERVER_URL while preserving explicit overrides", () => {
    expect(resolveTrevizeCloudServerUrl()).toBe(DEFAULT_TREVIZE_CLOUD_SERVER_URL);
    expect(resolveTrevizeCloudServerUrl({ configuredUrl: null })).toBe(
      DEFAULT_TREVIZE_CLOUD_SERVER_URL,
    );
    expect(
      resolveTrevizeCloudServerUrl({
        configuredUrl: null,
        buildDefaultUrl: "  https://cloud-pr.trevize.example.test  ",
      }),
    ).toBe("https://cloud-pr.trevize.example.test");
    expect(
      resolveTrevizeCloudServerUrl({
        configuredUrl: "https://custom.trevize.example.test",
        buildDefaultUrl: "https://cloud-pr.trevize.example.test",
      }),
    ).toBe("https://custom.trevize.example.test");
    // Explicit empty or invalid strings are preserved so the driver can surface an actionable error.
    expect(resolveTrevizeCloudServerUrl({ configuredUrl: "" })).toBe("");
    expect(resolveTrevizeCloudServerUrl({ configuredUrl: "   " })).toBe("   ");
    expect(resolveTrevizeCloudServerUrl({ configuredUrl: "not-a-url" })).toBe("not-a-url");
  });

  it("normalizes HTTP/HTTPS cloud server URLs into httpBaseUrl and wsBaseUrl", () => {
    expect(normalizeCloudServerUrl("https://cloud.trevize.example.test///")).toEqual({
      httpBaseUrl: "https://cloud.trevize.example.test",
      wsBaseUrl: "wss://cloud.trevize.example.test",
    });
    expect(normalizeCloudServerUrl("  http://localhost:8787/t3/  ")).toEqual({
      httpBaseUrl: "http://localhost:8787/t3",
      wsBaseUrl: "ws://localhost:8787/t3",
    });
    expect(normalizeCloudServerUrl("")).toBeNull();
    expect(normalizeCloudServerUrl(null)).toBeNull();
    expect(normalizeCloudServerUrl("ftp://cloud.trevize.example.test")).toBeNull();
    expect(normalizeCloudServerUrl("not a url")).toBeNull();
  });

  it("builds TrevizeApiConfig from a prepared bearer route", () => {
    expect(
      cloudApiConfigFromPrepared({
        httpBaseUrl: "https://trevize.example.test",
        token: "tvz_secret_token",
      }),
    ).toEqual({
      baseUrl: "https://trevize.example.test",
      apiKey: "tvz_secret_token",
    });
  });

  it("builds distinct unsupported errors for attachments vs other methods", () => {
    const attachmentErr = makeCloudAdapterUnsupportedError(WS_METHODS.attachmentsCreateUploadUrl);
    expect(attachmentErr.message).toContain("Attachments are not supported in Trevize Cloud");

    const diffErr = makeCloudAdapterUnsupportedError(ORCHESTRATION_V2_WS_METHODS.getTurnDiff);
    expect(diffErr.message).toContain(ORCHESTRATION_V2_WS_METHODS.getTurnDiff);
  });
});

describe("makeTrevizeCloudAdapterClient", () => {
  it.effect("returns empty runtime mode limits for server.getProviderRuntimeModeLimits", () =>
    Effect.gen(function* () {
      const adapter = makeTrevizeCloudAdapterClient();
      const result = yield* adapter[WS_METHODS.serverGetProviderRuntimeModeLimits]({
        instanceId: ProviderInstanceId.make("codex"),
        cwd: TrimmedNonEmptyString.make("/trevize/proj_1"),
      });
      expect(result).toEqual({ limits: [] });
    }),
  );

  it.effect(
    "fails cleanly on adapter-only attachment, settings, diff, and stream RPC methods",
    () =>
      Effect.gen(function* () {
        const adapter = makeTrevizeCloudAdapterClient();

        const uploadExit = yield* Effect.exit(
          adapter[WS_METHODS.attachmentsCreateUploadUrl]({
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 256,
          }),
        );
        expect(Exit.isFailure(uploadExit)).toBe(true);
        if (Exit.isFailure(uploadExit)) {
          const err = Cause.findErrorOption(uploadExit.cause);
          expect(Option.isSome(err)).toBe(true);
          if (Option.isSome(err)) {
            expect(err.value.message).toContain("Attachments are not supported");
          }
        }

        const settingsExit = yield* Effect.exit(adapter[WS_METHODS.serverGetSettings]({}));
        expect(Exit.isFailure(settingsExit)).toBe(true);

        const diffExit = yield* Effect.exit(
          adapter[ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]({
            threadId: ThreadId.make("rt_thr_1"),
            toTurnCount: 1,
          }),
        );
        expect(Exit.isFailure(diffExit)).toBe(true);

        const streamExit = yield* Effect.exit(
          adapter[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({}).pipe(Stream.runCollect),
        );
        expect(Exit.isFailure(streamExit)).toBe(true);
      }),
  );
});
