import {Schema} from "effect";

import {stableId} from "./preview-index.js";

export const layoutPath = "artifactserver.layout.json";
const coordinate = Schema.Finite.check(Schema.isBetween({minimum: -1_000_000, maximum: 1_000_000}));
const size = Schema.Finite.check(Schema.isBetween({minimum: 1, maximum: 100_000}));
const label = (limit: number) => Schema.String.check(
  Schema.isPattern(/^(?=.*\S)[^\p{Cc}\p{Cf}]+$/u), Schema.isMaxLength(limit),
);
const rect = {id: stableId, x: coordinate, y: coordinate, w: size};
const placement = Schema.Struct({
  ...rect,
  h: size,
  path: label(1_024),
  scenarioId: Schema.optional(stableId),
  section: Schema.optional(label(120)),
});
const note = Schema.Struct({
  ...rect,
  text: Schema.String.check(Schema.isMaxLength(8_192), Schema.isPattern(/^(?:[^\p{Cc}\p{Cf}]|\n)*$/u)),
});
export const layoutSchema = Schema.Struct({
  format: Schema.Literal("artifact-server.layout"),
  version: Schema.Literal(1),
  defaultPageId: stableId,
  pages: Schema.Array(Schema.Struct({
    id: stableId,
    title: label(200),
    placements: Schema.Array(placement).check(Schema.isMaxLength(2_000)),
    notes: Schema.Array(note).check(Schema.isMaxLength(2_000)),
  })).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});

export function parseLayout(text: string, paths: ReadonlySet<string>): typeof layoutSchema.Type {
  const document = Schema.decodeUnknownSync(layoutSchema)(JSON.parse(text), {onExcessProperty: "error", reportInput: false});
  const pages = new Set(document.pages.map((page) => page.id));
  if (pages.size !== document.pages.length || !pages.has(document.defaultPageId)) throw new Error("Invalid layout page IDs.");
  let count = 0;
  let notes = 0;
  for (const page of document.pages) {
    const objects = [...page.placements, ...page.notes];
    if (new Set(objects.map((item) => item.id)).size !== objects.length) throw new Error("Duplicate layout object ID.");
    count += page.placements.length;
    notes += page.notes.length;
    if (count > 2_000 || notes > 2_000) throw new Error("Layout exceeds item limit.");
    if (page.placements.some((item) => !paths.has(item.path))) throw new Error("Layout references an unknown preview.");
  }
  return document;
}
