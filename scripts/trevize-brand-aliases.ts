// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot generator; synchronous Node APIs keep it small.
// Trevize: the brand rename (`lib/trevize-brand.cjs`) changes the English of strings GT hashes at
// runtime (`msg("…")`, `<T>`), so they look up a key no catalog has. For each app, this maps each
// catalog key whose English it renames to the key of the renamed English (null where GT hashed
// it at build time, from the original), which `@t3tools/shared/trevizeBrand` adds at load.
// Rerun after the catalogs change: `node scripts/trevize-brand-aliases.ts`.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const require = NodeModule.createRequire(import.meta.url);
const { rebrandTree } = require("./lib/trevize-brand.cjs") as {
  readonly rebrandTree: (value: unknown) => unknown;
};
// The hash GT's runtime and compiler use, from the copy the compiler resolves.
const appRequire = NodeModule.createRequire(NodePath.join(repoRoot, "apps/mobile/package.json"));
const { hashSource } = appRequire(
  appRequire.resolve("generaltranslation/id", {
    paths: [NodePath.dirname(appRequire.resolve("@generaltranslation/compiler/babel"))],
  }),
) as { readonly hashSource: (input: { source: unknown; dataFormat: string }) => string };

export const BRANDED_APPS = ["apps/mobile", "apps/web"] as const;
const RUNTIME_HASHED_FORMATS = ["MESSAGE_TREE", "JSX"];

export function aliasesPath(app: (typeof BRANDED_APPS)[number]): string {
  return NodePath.join(repoRoot, app, "src/i18n/trevizeBrandAliases.json");
}

export function readEnglishCatalog(app: (typeof BRANDED_APPS)[number]): Record<string, unknown> {
  return JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, app, "src/i18n/translations/en.json"), "utf8"),
  );
}

export function computeTrevizeBrandAliases(
  english: Record<string, unknown>,
): Record<string, string | null> {
  const aliases: Record<string, string | null> = {};
  for (const key of Object.keys(english).toSorted()) {
    const source = english[key];
    const renamed = rebrandTree(source);
    if (JSON.stringify(renamed) === JSON.stringify(source)) continue;
    const format = RUNTIME_HASHED_FORMATS.find(
      (dataFormat) => hashSource({ source, dataFormat }) === key,
    );
    aliases[key] =
      format === undefined ? null : hashSource({ source: renamed, dataFormat: format });
  }
  return aliases;
}

if (import.meta.main) {
  for (const app of BRANDED_APPS) {
    const aliases = computeTrevizeBrandAliases(readEnglishCatalog(app));
    NodeFS.writeFileSync(aliasesPath(app), `${JSON.stringify(aliases, null, 2)}\n`);
    console.log(`${app}: ${Object.keys(aliases).length} brand aliases`);
  }
}
