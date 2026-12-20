import { withTrevizeBrand } from "@t3tools/shared/trevizeBrand";
import { initializeGT } from "gt-react-native";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import BRAND_ALIASES from "./trevizeBrandAliases.json";

// Committed catalogs, so forks and offline installs never reach GT's CDN. English is the source.
// Required on demand: Metro runs every statically imported module at startup, and only one
// locale's catalog is ever used.
const CATALOGS: Readonly<Record<string, () => unknown>> = {
  es: () => require("./translations/es.json"),
  zh: () => require("./translations/zh.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  fr: () => require("./translations/fr.json"),
  de: () => require("./translations/de.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  pl: () => require("./translations/pl.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
};

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  // Trevize: renames T3 Code in the translations, as the brand Babel plugin does in the source.
  loadTranslations: async (locale: string) => withTrevizeBrand(CATALOGS[locale]?.(), BRAND_ALIASES),
});
