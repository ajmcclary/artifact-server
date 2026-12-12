import {z} from "zod";
import {api, mutationHeaders, request} from "@/api/client";
import type {LibraryTarget} from "../library/design-library.ts";
import {libraryHref, workspaceHref} from "../review-routes.ts";
import type {LayoutDocument} from "../workspace/imported-layout.ts";
import {maximumPreviewIndexBytes, parsePreviewIndex, previewIndexEntry, type GalleryIndexItem} from "../workspace/preview-index.ts";
import {reviewRevision, type ReviewChange, type ReviewPin, type ReviewRevision} from "./contract.ts";

export type Draft = ReviewChange["draft"];
export type Page = Draft["pages"][number];
export type Tile = Page["placements"][number];
const summary = reviewRevision.pick({id: true, revision: true, frozen: true}).extend({title: z.string()});
export type Summary = z.infer<typeof summary>;
const endpoint = "/api/v1/review-sets";
export const sets = {
  list: () => request(summary.array(), endpoint),
  read: (id: string, revision?: number) => request(reviewRevision,
    endpoint + "/" + z.uuid().parse(id) + (revision === undefined ? "" : "?revision=" + revision)),
  save: (id: string, change: ReviewChange) => request(reviewRevision, endpoint + "/" + z.uuid().parse(id), {
    method: "PUT", body: JSON.stringify(change), headers: mutationHeaders(),
  }),
};

export function link(id = "all", revision?: number, pageId?: string): string {
  const query = new URLSearchParams({sets: id});
  if (revision !== undefined) query.set("revision", String(revision));
  if (pageId !== undefined) query.set("page", pageId);
  return libraryHref() + "?" + query.toString();
}

export function openSource(source: ReviewPin): string {
  return workspaceHref({
    projectId: source.projectId, artifactId: source.artifactId, versionId: source.versionId,
    path: source.path, scenarioId: source.scenarioId ?? null, view: null, threadId: null,
  });
}

export function newPage(title: string): Page {
  return {id: crypto.randomUUID(), title, placements: [], notes: []};
}
export function createDraft(title: string): Draft {
  const page = newPage("Overview");
  return {title, defaultPageId: page.id, pages: [page], editors: [], readers: [], summary: "", reviewer: "", questions: ""};
}

export function addTile(page: Page, target: LibraryTarget, template: boolean): Tile {
  const {title, ...source} = target;
  const index = page.placements.length;
  const tile: Tile = {
    id: crypto.randomUUID(), source, title, decision: "pending", rationale: "",
    x: (index % 3) * 400, y: Math.floor(index / 3) * 300, w: 360, h: 250,
  };
  if (template) tile.template = source;
  page.placements.push(tile);
  return tile;
}

export function copyLayout(layout: LayoutDocument, anchor: Omit<ReviewPin, "path">): Draft {
  const draft = createDraft("Imported review");
  draft.defaultPageId = layout.defaultPageId;
  draft.pages = layout.pages.map((page) => ({
    ...page,
    placements: page.placements.map(({path, scenarioId, ...box}) => ({
      ...box, title: path.split("/").at(-1) ?? path, decision: "pending", rationale: "",
      source: {...anchor, path, scenarioId},
    })),
  }));
  return draft;
}

export async function createReview(draft: Draft): Promise<ReviewRevision> {
  return sets.save(crypto.randomUUID(), {draft, requestId: crypto.randomUUID(), expectedRevision: 0, freeze: false});
}

export async function galleryOf(pin: ReviewPin): Promise<readonly GalleryIndexItem[]> {
  const {projectId, artifactId, versionId} = pin;
  const {manifest} = await api.version(projectId, artifactId, versionId);
  const entry = previewIndexEntry(manifest);
  if (!entry || entry.size > maximumPreviewIndexBytes) return [];
  const result = parsePreviewIndex(await api.versionFile(projectId, artifactId, versionId, entry.path), manifest.entries);
  return result.status === "ready" ? result.items : [];
}

export async function pageImages(page: Page): Promise<Map<string, GalleryIndexItem>> {
  const galleries = new Map<string, readonly GalleryIndexItem[]>();
  const sources = new Map(page.placements.map(({source}) => [source.versionId, source]));
  const queue = [...sources.values()];
  async function load(): Promise<void> {
    const pin = queue.shift();
    if (!pin) return;
    galleries.set(pin.versionId, await galleryOf(pin));
    return load();
  }
  await Promise.all(Array.from({length: Math.min(4, queue.length)}, load));
  const items = new Map<string, GalleryIndexItem>();
  for (const tile of page.placements) {
    const pin = tile.source;
    const item = galleries.get(pin.versionId)?.find((entry) => entry.path === pin.path);
    const image = item?.thumbnailPath;
    items.set(tile.id, {
      kind: item?.kind ?? "artboard", title: item?.title ?? tile.title,
      viewport: item?.viewport ?? {width: tile.w, height: tile.h}, path: tile.id,
      description: item?.description ?? "", related: [], section: tile.section ?? item?.section ?? "",
      thumbnailPath: image ? api.versionMediaUrl(pin.projectId, pin.artifactId, pin.versionId, image) : null,
    });
  }
  return items;
}
