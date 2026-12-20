// oxlint-disable effecttsgo/node-builtin-import -- Node unit test exercising Vite build-time file resolution.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  APP_EXTENSION_ENV_VAR,
  APP_EXTENSION_SPECIFIER,
  appExtensionPlugin,
  resolveAppExtensionTarget,
} from "../../vite/appExtension";

const WEB_ROOT_DIR = NodePath.resolve(import.meta.dirname, "../..");

describe("resolveAppExtensionTarget", () => {
  it("resolves to the public empty default when no override is configured", () => {
    const target = resolveAppExtensionTarget({ webRootDir: WEB_ROOT_DIR });
    expect(target).toEqual({
      kind: "default",
      filePath: NodePath.join(WEB_ROOT_DIR, "src/appExtension/defaultExtension.ts"),
    });
  });

  it("treats whitespace-only overrides as unset", () => {
    const target = resolveAppExtensionTarget({
      modulePath: "   ",
      webRootDir: WEB_ROOT_DIR,
    });
    expect(target.kind).toBe("default");
  });

  it("resolves a relative file override against apps/web", () => {
    const target = resolveAppExtensionTarget({
      modulePath: "./test/fixtures/testAppExtension.tsx",
      webRootDir: WEB_ROOT_DIR,
    });
    expect(target).toEqual({
      kind: "file",
      configured: "./test/fixtures/testAppExtension.tsx",
      filePath: NodePath.join(WEB_ROOT_DIR, "test/fixtures/testAppExtension.tsx"),
    });
  });

  it("resolves extensionless relative file overrides", () => {
    const target = resolveAppExtensionTarget({
      modulePath: "./test/fixtures/testAppExtension",
      webRootDir: WEB_ROOT_DIR,
    });
    expect(target).toEqual({
      kind: "file",
      configured: "./test/fixtures/testAppExtension",
      filePath: NodePath.join(WEB_ROOT_DIR, "test/fixtures/testAppExtension.tsx"),
    });
  });

  it("resolves an absolute file override", () => {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "trevize-app-ext-"));
    try {
      const customEntry = NodePath.join(tempDir, "commercialExtension.ts");
      NodeFS.writeFileSync(customEntry, "export const appExtension = {};\n", "utf8");
      const target = resolveAppExtensionTarget({
        modulePath: customEntry,
        webRootDir: WEB_ROOT_DIR,
      });
      expect(target).toEqual({
        kind: "file",
        configured: customEntry,
        filePath: customEntry,
      });
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails loudly when a configured file override does not exist", () => {
    expect(() =>
      resolveAppExtensionTarget({
        modulePath: "./test/fixtures/missingExtension.tsx",
        webRootDir: WEB_ROOT_DIR,
      }),
    ).toThrow(/Failed to resolve #app-extension override/);
  });

  it("classifies bare package specifiers for Vite resolver lookup", () => {
    const target = resolveAppExtensionTarget({
      modulePath: "@trevize/ui/app-extension",
      webRootDir: WEB_ROOT_DIR,
    });
    expect(target).toEqual({
      kind: "package",
      configured: "@trevize/ui/app-extension",
    });
  });
});

describe("appExtensionPlugin", () => {
  it("resolves #app-extension to the configured file override and ignores other specifiers", async () => {
    const plugin = appExtensionPlugin({
      modulePath: "./test/fixtures/testAppExtension.tsx",
      webRootDir: WEB_ROOT_DIR,
    });
    const resolveIdHook =
      typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler;
    expect(resolveIdHook).toBeTypeOf("function");

    const fakeContext = {
      resolve: async () => null,
      error: (message: string): never => {
        throw new Error(message);
      },
    };

    const resolvedExtension = await Reflect.apply(resolveIdHook!, fakeContext, [
      APP_EXTENSION_SPECIFIER,
      undefined,
      {},
    ]);
    expect(resolvedExtension).toBe(
      NodePath.join(WEB_ROOT_DIR, "test/fixtures/testAppExtension.tsx"),
    );

    const unrelated = await Reflect.apply(resolveIdHook!, fakeContext, ["./other", undefined, {}]);
    expect(unrelated).toBeNull();
  });

  it("fails loudly in buildStart and resolveId when a package override cannot be resolved", async () => {
    const plugin = appExtensionPlugin({
      modulePath: "@trevize/nonexistent-extension-pkg",
      webRootDir: WEB_ROOT_DIR,
    });
    const buildStartHook =
      typeof plugin.buildStart === "function" ? plugin.buildStart : plugin.buildStart?.handler;
    const resolveIdHook =
      typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler;

    const fakeContext = {
      resolve: async () => null,
      error: (message: string): never => {
        throw new Error(message);
      },
    };

    await expect(
      Promise.resolve(Reflect.apply(buildStartHook!, fakeContext, [{}])),
    ).rejects.toThrow(
      /Failed to resolve #app-extension override "@trevize\/nonexistent-extension-pkg"/,
    );

    await expect(
      Promise.resolve(
        Reflect.apply(resolveIdHook!, fakeContext, [APP_EXTENSION_SPECIFIER, undefined, {}]),
      ),
    ).rejects.toThrow(
      /Failed to resolve #app-extension override "@trevize\/nonexistent-extension-pkg"/,
    );
  });

  it("reads TREVIZE_APP_EXTENSION from process.env when modulePath is omitted", async () => {
    const previous = process.env[APP_EXTENSION_ENV_VAR];
    process.env[APP_EXTENSION_ENV_VAR] = "./test/fixtures/testAppExtension.tsx";
    try {
      const plugin = appExtensionPlugin({ webRootDir: WEB_ROOT_DIR });
      const resolveIdHook =
        typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler;
      const fakeContext = {
        resolve: async () => null,
        error: (message: string): never => {
          throw new Error(message);
        },
      };
      const resolved = await Reflect.apply(resolveIdHook!, fakeContext, [
        APP_EXTENSION_SPECIFIER,
        undefined,
        {},
      ]);
      expect(resolved).toBe(NodePath.join(WEB_ROOT_DIR, "test/fixtures/testAppExtension.tsx"));
    } finally {
      if (previous === undefined) {
        delete process.env[APP_EXTENSION_ENV_VAR];
      } else {
        process.env[APP_EXTENSION_ENV_VAR] = previous;
      }
    }
  });
});
