# Corro package schemas

These JSON Schema 2020-12 documents provide editor completion and catch basic shape/type mistakes:

- `manifest.schema.json` covers common fields and all twelve family rule blocks;
- `board.schema.json` contains a definition for each board-based family;
- `cards.schema.json` contains one deck definition per card family;
- `questions.schema.json` covers locale-specific trivia decks;
- `words.schema.json` covers locale-specific forbidden-word decks;
- `categories.schema.json` covers locale-specific categories decks (prompts and letters);
- `i18n.schema.json` accepts nested translation objects with string leaves.

`corro-package new` copies the schemas locally and writes family-specific VS Code associations using schema fragments such as `#/$defs/journeyDeck`. This avoids applying journey fields to an assembly deck even though both files are named `cards.json`.

For every card object, the `id` completion/hover documents the optional sibling-art convention:
`assets/cards/<id>.svg` (fixed `viewBox="0 0 64 64"`, path geometry only) or a strict static
256×256 RGB/RGBA `assets/cards/<id>.png`. Exactly one format may exist per card. Art is intentionally
**not** a JSON property, so `additionalProperties: false` flags that mistake in the editor. The actual
asset is checked by the production validator; JSON Schema cannot validate sibling-file contents.
The optional `artColor` property is the one visual field that does belong in JSON: completion
requires a safe `#RRGGBB` value used for the frame/silhouette, never as the sole semantic channel.

The schemas state the format's size limits (locale tags, list lengths, card `count`, board sizes, colour grammars) with the same numbers the loader enforces; a test in the engine compares the two, and [CORRO_FORMAT.md](../../../CORRO_FORMAT.md#package-limits) lists them all.

Schemas are intentionally not the final authority. Some constraints depend on relationships between files or engine behavior: referenced groups, sufficient deck size, exact board topology, known house-rule codes and complete translation keys. Always run `corro-package validate`, which uses the production loader and current family validators.
