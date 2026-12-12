const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  api.cache(true);
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    // Trevize: renames T3 Code in the copy, after GT hashed each template from its original text.
    plugins: [precomputeMessages, lowerTaggedTemplates, "../../scripts/lib/trevize-brand.cjs"],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
