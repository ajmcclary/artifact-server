import {Effect} from "effect";
import {z} from "zod";

import {AuthorizationService} from "../application/authorization.js";
import {LibraryCatalogService} from "../application/library-catalog.js";
import {ReviewSetService} from "../application/review-sets.js";
import type {Principal} from "../core/identity.js";
import type {ReviewPin} from "../core/review-sets.js";
import {previewKinds} from "../manifest/preview-index.js";
import {sanitizeBundleText} from "./dispatch-bundle-message.js";

const pageFields = {
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(40).default(20),
};
const term = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const librarySearchInput = z.strictObject({
  ...pageFields,
  query: term.optional(),
  reference: term.optional(),
  projectId: term.optional(),
  kind: z.enum(previewKinds).optional(),
  reusable: z.boolean().optional(),
});
const sourceSchema = z.strictObject({
  projectId: z.string(), artifactId: z.string(), versionId: z.string(),
  path: z.string().nullable(), itemId: z.string().nullable(), scenarioId: z.string().nullable(),
});
export const librarySearchOutput = z.strictObject({
  matches: z.array(z.strictObject({
    source: sourceSchema,
    title: z.string(),
    kind: z.string(),
    reusable: z.boolean(),
    references: z.array(z.string()),
    moreReferences: z.boolean(),
    unresolvedCount: z.number().optional(),
  })),
  total: z.number(),
  nextOffset: z.number().nullable(),
  partial: z.boolean(),
});
const header = z.strictObject({id: z.string(), title: z.string(), revision: z.number(), frozen: z.boolean()});
export const listSetsInput = z.strictObject(pageFields);
export const listSetsOutput = z.strictObject({sets: z.array(header), nextOffset: z.number().nullable()});
export const getSetInput = z.strictObject({
  ...pageFields, id: z.uuid(), revision: z.number().int().positive().optional(), pageId: term.optional(),
});
export const getSetOutput = header.extend({
  defaultPageId: z.string(),
  pages: z.array(z.strictObject({id: z.string(), title: z.string(), placements: z.number()})),
  placements: z.array(z.strictObject({
    pageId: z.string(), id: z.string(), title: z.string(), decision: z.string(), source: sourceSchema,
  })),
  nextOffset: z.number().nullable(),
});

function safe(value: string): string {
  return sanitizeBundleText(value).replace(/[\p{Cc}\p{Cf}]/gu, "");
}

function source(pin: ReviewPin) {
  return {
    projectId: pin.projectId, artifactId: pin.artifactId, versionId: pin.versionId,
    // Never turn a hostile filename into a different, apparently usable reference.
    path: safe(pin.path) === pin.path ? pin.path : null,
    itemId: pin.itemId ?? null, scenarioId: pin.scenarioId ?? null,
  };
}

export const searchLibrary = Effect.fn("Mcp.searchLibrary")(function*(principal: Principal, input: z.infer<typeof librarySearchInput>) {
  const catalog = yield* LibraryCatalogService;
  const current = yield* catalog.read(principal);
  const matches: z.infer<typeof librarySearchOutput>["matches"] = [];
  const query = input.query?.toLowerCase();
  let total = 0;
  for (const gallery of current.galleries) {
    const {projectId, artifactId, versionId} = gallery;
    if (input.projectId !== undefined && input.projectId !== projectId) continue;
    for (const item of gallery.items) {
      if (input.kind !== undefined && input.kind !== item.kind) continue;
      const reusable = item.kind === "template" || item.capabilities?.includes("template") === true;
      if (input.reusable !== undefined && input.reusable !== reusable) continue;
      const references = item.references ?? [];
      if (input.reference !== undefined && !references.includes(input.reference)) continue;
      const fields = [gallery.projectName, gallery.artifactName, item.title, item.description, item.section, item.path];
      const matching = query === undefined ? references : references.filter((ref) => ref.toLowerCase().includes(query));
      if (query !== undefined && matching.length === 0 && !fields.some((field) => safe(field).toLowerCase().includes(query))) continue;
      total++;
      if (total <= input.offset || matches.length >= input.limit) continue;
      const ordered = [...new Set([...(input.reference ? [input.reference] : []), ...matching, ...references])];
      matches.push({
        source: source({projectId, artifactId, versionId, path: item.path, itemId: item.id}),
        title: safe(item.title), kind: item.kind, reusable,
        references: ordered.slice(0, 16).map(safe),
        moreReferences: ordered.length > 16 || references.includes("coverage:partial"),
        unresolvedCount: item.unresolvedCount,
      });
    }
  }
  const next = input.offset + matches.length;
  return {matches, total, nextOffset: next < total ? next : null, partial: current.truncated || current.unreadable.length > 0};
});

export const listSets = Effect.fn("Mcp.listReviewSets")(function*(principal: Principal, input: z.infer<typeof listSetsInput>) {
  const authorization = yield* AuthorizationService;
  yield* authorization.requireArtifactDiscovery(principal);
  const service = yield* ReviewSetService;
  const heads = yield* service.list(principal);
  const end = input.offset + input.limit;
  return {
    sets: heads.slice(input.offset, end).map((set) => ({id: set.id, revision: set.revision, frozen: set.frozen, title: safe(set.title)})),
    nextOffset: end < heads.length ? end : null,
  };
});

export const getSet = Effect.fn("Mcp.getReviewSet")(function*(principal: Principal, input: z.infer<typeof getSetInput>) {
  const authorization = yield* AuthorizationService;
  yield* authorization.requireArtifactDiscovery(principal);
  const service = yield* ReviewSetService;
  const record = yield* service.read(principal, input.id, input.revision);
  const {defaultPageId, pages, title} = record.draft;
  const locations = pages.filter((page) => input.pageId === undefined || input.pageId === page.id)
    .flatMap((page) => page.placements.map((placement) => ({pageId: page.id, placement})));
  const end = input.offset + input.limit;
  return {
    id: record.id, revision: record.revision, frozen: record.frozen, title: safe(title), defaultPageId,
    pages: pages.map((page) => ({id: page.id, title: safe(page.title), placements: page.placements.length})),
    placements: locations.slice(input.offset, end).map(({pageId, placement}) => ({
      pageId, id: placement.id, title: safe(placement.title), decision: placement.decision,
      source: source(placement.source),
    })),
    nextOffset: end < locations.length ? end : null,
  };
});
