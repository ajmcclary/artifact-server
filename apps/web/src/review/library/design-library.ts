import type {LibraryItem} from "@/ui/review-ui";

import type {GalleryIndexItem} from "../workspace/design-gallery.ts";

import type {PageDates} from "./gallery-dates.ts";

export * from "./gallery-dates.ts";

/** One artifact's readable gallery at the version that was current when the library loaded. */
export interface LibrarySource {
  readonly artifactId: string;
  readonly artifactName: string;
  /** Dates per page path, derived from version and comment records. */
  readonly dates: ReadonlyMap<string, PageDates>;
  readonly indexTitle: string;
  readonly items: readonly (GalleryIndexItem & {readonly unresolvedCount?: number | undefined})[];
  readonly projectId: string;
  readonly projectName: string;
  readonly versionId: string;
}

export interface LibraryTarget {
  readonly artifactId: string;
  readonly projectId: string;
  readonly versionId: string;
  readonly path: string;
  readonly title: string;
  readonly itemId?: string;
}

export interface LibraryRecord extends LibraryItem {
  readonly id: string;
  readonly target: LibraryTarget;
  readonly reusable: boolean;
  readonly unresolvedCount: number | undefined;
  readonly references: readonly string[];
}

/** Identities repeat paths across artifacts, so the library keys every item by both. */
export function libraryItemId(artifactId: string, path: string): string {
  return `${artifactId}\u001f${path}`;
}

export function parseLibraryItemId(id: string): {readonly artifactId: string; readonly path: string} | null {
  const separator = id.indexOf("\u001f");
  if (separator <= 0 || separator === id.length - 1) return null;
  return {artifactId: id.slice(0, separator), path: id.slice(separator + 1)};
}

/**
 * Merge every artifact's gallery into one list. Kinds stay authoritative; each tile
 * names its project and its gallery, and carries the dates its source derived.
 */
export function libraryItems(
  sources: readonly LibrarySource[],
  media: (source: LibrarySource, path: string) => string,
): LibraryRecord[] {
  return sources.flatMap((source) => source.items.map((item): LibraryRecord => {
    const dates = source.dates.get(item.path);
    const target = {
      artifactId: source.artifactId,
      projectId: source.projectId,
      versionId: source.versionId,
      path: item.path,
      title: item.title,
    };
    return {
      activityAt: dates?.activityAt ?? Number.NaN,
      createdAt: dates?.createdAt ?? Number.NaN,
      description: item.description,
      gallery: source.artifactName,
      id: libraryItemId(source.artifactId, item.path),
      kind: item.kind,
      target: item.id === undefined ? target : {...target, itemId: item.id},
      unresolvedCount: item.unresolvedCount,
      reusable: item.kind === "template" || item.capabilities?.includes("template") === true,
      references: item.references ?? [],
      related: item.related.map((link) => {
        const entry = {id: JSON.stringify([source.artifactId, item.path, link.path]), path: link.path, title: link.title};
        return link.role === undefined ? entry : {...entry, role: link.role};
      }),
      section: item.section,
      path: item.path,
      project: source.projectName,
      thumbnailUrl: item.thumbnailPath === null ? null : media(source, item.thumbnailPath),
      title: item.title,
      viewport: item.viewport,
    };
  }));
}
