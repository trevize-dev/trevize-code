// oxlint-disable effecttsgo/node-builtin-import -- Test reads the generated alias files from disk.
import * as NodeFS from "node:fs";
import { expect, it } from "vite-plus/test";

import {
  aliasesPath,
  BRANDED_APPS,
  computeTrevizeBrandAliases,
  readEnglishCatalog,
} from "./trevize-brand-aliases.ts";

it.each(BRANDED_APPS)(
  "%s aliases match its catalogs, so renamed strings stay translated",
  (app) => {
    const committed = JSON.parse(NodeFS.readFileSync(aliasesPath(app), "utf8"));
    // On failure, run `node scripts/trevize-brand-aliases.ts`.
    expect(computeTrevizeBrandAliases(readEnglishCatalog(app))).toEqual(committed);
  },
);
