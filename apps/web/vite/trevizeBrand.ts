import * as NodeModule from "node:module";
import type { Plugin } from "vite-plus";

const { rebrandSource } = NodeModule.createRequire(import.meta.url)(
  "../../../scripts/lib/trevize-brand.cjs",
) as { readonly rebrandSource: (text: string) => string };

const SCRIPT_MODULE = /\.[cm]?[jt]sx?$/;

/**
 * Trevize: renames T3 Code in the app's copy, after GT's build plugin hashed each message from
 * its original text. The names only ever appear in strings, JSX text, and comments. Tests keep
 * upstream's English.
 */
export function trevizeBrandPlugin(): Plugin {
  return {
    name: "trevize-brand",
    apply: (_config, env) => env.mode !== "test",
    transform(code, id) {
      const path = id.split("?", 1)[0]!;
      if (path.includes("/node_modules/") || !SCRIPT_MODULE.test(path) || !code.includes("T3")) {
        return;
      }
      const branded = rebrandSource(code);
      return branded === code ? undefined : { code: branded, map: null };
    },
  };
}
