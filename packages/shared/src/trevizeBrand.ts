// Trevize: translations name T3 Code in their own grammar ("T3-Team", "T3チーム"); T3 Chat stays.
const TRANSLATED_BRAND_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/T3 Code/g, "Trevize"],
  [/\bT3\b(?![\s-]?Chat)/g, "Trevize"],
];

function rebrandTranslation(value: unknown): unknown {
  if (typeof value === "string") {
    return TRANSLATED_BRAND_RULES.reduce((text, [rule, name]) => text.replace(rule, name), value);
  }
  if (Array.isArray(value)) return value.map(rebrandTranslation);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rebrandTranslation(item)]),
    );
  }
  return value;
}

/**
 * Renames T3 Code in a locale's catalog, as `scripts/lib/trevize-brand.cjs` does in the source,
 * and files each renamed message under the key of its renamed English too: the key GT looks up
 * for a string it hashes at runtime. `aliases` is the app's `trevizeBrandAliases.json`.
 */
export function withTrevizeBrand(
  catalog: unknown,
  aliases: Readonly<Record<string, string | null>>,
): Record<string, unknown> {
  const source = (catalog ?? {}) as Record<string, unknown>;
  const branded = { ...source };
  for (const [key, alias] of Object.entries(aliases)) {
    if (!(key in source)) continue;
    const renamed = rebrandTranslation(source[key]);
    branded[key] = renamed;
    if (alias !== null) branded[alias] = renamed;
  }
  return branded;
}
