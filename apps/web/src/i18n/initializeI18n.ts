import { withTrevizeBrand } from "@t3tools/shared/trevizeBrand";
import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import BRAND_ALIASES from "./trevizeBrandAliases.json";

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: unknown } = await import(`./translations/${locale}.json`);
  // Trevize: renames T3 Code in the translations, as the Vite brand transform does in the source.
  return withTrevizeBrand(module.default, BRAND_ALIASES);
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}
