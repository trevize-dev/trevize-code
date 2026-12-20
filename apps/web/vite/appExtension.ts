// oxlint-disable effecttsgo/node-builtin-import -- Vite build plugin runs in Node outside an Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { Plugin } from "vite-plus";

export const APP_EXTENSION_SPECIFIER = "#app-extension";
export const APP_EXTENSION_ENV_VAR = "TREVIZE_APP_EXTENSION";
const DEFAULT_APP_EXTENSION_RELATIVE_PATH = "./src/appExtension/defaultExtension.ts";

const RESOLVABLE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx"] as const;

export type AppExtensionTarget =
  | { readonly kind: "default"; readonly filePath: string }
  | { readonly kind: "file"; readonly configured: string; readonly filePath: string }
  | { readonly kind: "package"; readonly configured: string };

export interface ResolveAppExtensionOptions {
  readonly modulePath?: string | undefined;
  readonly webRootDir: string;
}

function isFilePathSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith(".") || specifier.startsWith("/") || /^[A-Za-z]:[\\/]/.test(specifier)
  );
}

function isExistingFile(filePath: string): boolean {
  return NodeFS.statSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
}

function resolveFileCandidate(candidatePath: string): string | null {
  if (isExistingFile(candidatePath)) {
    return candidatePath;
  }
  for (const ext of RESOLVABLE_EXTENSIONS) {
    const withExt = `${candidatePath}${ext}`;
    if (isExistingFile(withExt)) {
      return withExt;
    }
  }
  if (NodeFS.statSync(candidatePath, { throwIfNoEntry: false })?.isDirectory() === true) {
    for (const ext of RESOLVABLE_EXTENSIONS) {
      const indexFile = NodePath.join(candidatePath, `index${ext}`);
      if (isExistingFile(indexFile)) {
        return indexFile;
      }
    }
  }
  return null;
}

/**
 * Resolves the configured `#app-extension` module target for a web build.
 * Empty/unset values use the public no-op default; invalid file overrides throw loudly.
 */
export function resolveAppExtensionTarget(options: ResolveAppExtensionOptions): AppExtensionTarget {
  const defaultFilePath = NodePath.resolve(options.webRootDir, DEFAULT_APP_EXTENSION_RELATIVE_PATH);
  const configured = options.modulePath?.trim() ?? "";

  if (configured.length === 0) {
    if (!isExistingFile(defaultFilePath)) {
      throw new Error(
        `Default ${APP_EXTENSION_SPECIFIER} module is missing at "${defaultFilePath}".`,
      );
    }
    return { kind: "default", filePath: defaultFilePath };
  }

  if (isFilePathSpecifier(configured)) {
    const candidatePath = NodePath.isAbsolute(configured)
      ? configured
      : NodePath.resolve(options.webRootDir, configured);
    const resolvedFilePath = resolveFileCandidate(candidatePath);
    if (resolvedFilePath === null) {
      throw new Error(
        `Failed to resolve ${APP_EXTENSION_SPECIFIER} override "${configured}" (checked "${candidatePath}"): file does not exist.`,
      );
    }
    return { kind: "file", configured, filePath: resolvedFilePath };
  }

  return { kind: "package", configured };
}

export interface AppExtensionPluginOptions {
  /** Explicit override module path or package specifier. Defaults to `process.env.TREVIZE_APP_EXTENSION`. */
  readonly modulePath?: string | undefined;
  /** Root directory of `apps/web`. Defaults to the parent of this `vite/` directory. */
  readonly webRootDir?: string | undefined;
}

/**
 * Resolves `#app-extension` at build, dev, and test time.
 * Commercial builds pass `TREVIZE_APP_EXTENSION` (or `modulePath`); unresolved overrides fail loudly.
 */
export function appExtensionPlugin(options: AppExtensionPluginOptions = {}): Plugin {
  const webRootDir = options.webRootDir ?? NodePath.resolve(import.meta.dirname, "..");
  const configuredOverride =
    options.modulePath !== undefined ? options.modulePath : process.env[APP_EXTENSION_ENV_VAR];
  const target = resolveAppExtensionTarget({
    modulePath: configuredOverride,
    webRootDir,
  });
  const defaultImporter = NodePath.join(webRootDir, "package.json");

  return {
    name: "trevize:app-extension",
    enforce: "pre",
    async buildStart() {
      if (target.kind !== "package") {
        return;
      }
      const resolved = await this.resolve(target.configured, defaultImporter, {
        skipSelf: true,
      });
      if (resolved === null) {
        this.error(
          `Failed to resolve ${APP_EXTENSION_SPECIFIER} override "${target.configured}": module could not be resolved from "${webRootDir}".`,
        );
      }
    },
    resolveId: {
      filter: { id: /^#app-extension$/ },
      async handler(source, importer) {
        if (source !== APP_EXTENSION_SPECIFIER) {
          return null;
        }
        if (target.kind === "default" || target.kind === "file") {
          return target.filePath;
        }
        const resolved = await this.resolve(target.configured, importer ?? defaultImporter, {
          skipSelf: true,
        });
        if (resolved === null) {
          this.error(
            `Failed to resolve ${APP_EXTENSION_SPECIFIER} override "${target.configured}": module could not be resolved.`,
          );
        }
        return resolved;
      },
    },
  };
}
