// Trevize: renames T3 Code in the clients' copy at build time (mobile Babel, web Vite), after GT
// hashed what it hashes at build time from the original text, so upstream merges unchanged.
// Strings GT hashes at runtime get new keys: `scripts/trevize-brand-aliases.ts` maps them.

const SOURCE_RULES = [
  [/\bT3\s+Code\b/g, "Trevize"],
  [/\bT3(\s+)(Connect|Account|team)\b/g, "Trevize$1$2"],
  [/\bOpen(\s+)T3\b/g, "Open$1Trevize"],
  [/\bin(\s+)T3(?=$|[^\w\s-])/g, "in$1Trevize"],
];

function rebrandSource(text) {
  let result = text;
  for (const [pattern, replacement] of SOURCE_RULES) result = result.replace(pattern, replacement);
  return result;
}

function rebrandTree(value) {
  if (typeof value === "string") return rebrandSource(value);
  if (Array.isArray(value)) return value.map(rebrandTree);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rebrandTree(item)]));
  }
  return value;
}

function isBrandValue(path) {
  // `${{ app: "T3" }}` in the widget copy.
  const parent = path.parentPath;
  return (
    path.node.value === "T3" &&
    parent.isObjectProperty({ value: path.node }) &&
    !parent.node.computed &&
    (parent.node.key.name === "app" || parent.node.key.value === "app")
  );
}

function trevizeBrand() {
  return {
    name: "trevize-brand",
    visitor: {
      Program: {
        exit(program, state) {
          const filename = state.filename ?? "";
          if (filename.includes("/node_modules/")) return;
          program.traverse({
            StringLiteral(path) {
              if (path.parentPath.isImportDeclaration() || path.parentPath.isExportDeclaration()) {
                return;
              }
              const value = isBrandValue(path) ? "Trevize" : rebrandSource(path.node.value);
              if (value === path.node.value) return;
              path.node.value = value;
              delete path.node.extra;
            },
            TemplateElement(path) {
              const { raw, cooked } = path.node.value;
              const next = rebrandSource(raw);
              if (next === raw) return;
              path.node.value = {
                raw: next,
                cooked: cooked == null ? cooked : rebrandSource(cooked),
              };
            },
            JSXText(path) {
              const value = rebrandSource(path.node.value);
              if (value === path.node.value) return;
              path.node.value = value;
              if (path.node.extra)
                path.node.extra = { ...path.node.extra, raw: value, rawValue: value };
            },
          });
        },
      },
    },
  };
}

module.exports = trevizeBrand;
module.exports.rebrandSource = rebrandSource;
module.exports.rebrandTree = rebrandTree;
