import type {Version} from "@/api/client";

import type {GalleryIndexItem} from "../workspace/preview-index.ts";
import type {LibraryTarget} from "./design-library.ts";

/** Candidate ancestry is explicit. Never infer a candidate's base from proximity. */
export function previousVersion(versions: readonly Version[], versionId: string): Version | undefined {
  const selected = versions.find((version) => version.id === versionId);
  if (selected === undefined) return undefined;
  if (selected.baseVersionId !== null) return versions.find((v) => v.id === selected.baseVersionId);
  if (selected.state !== "mainline") return undefined;
  return versions.filter((v) => v.number < selected.number && (v.state === "mainline" || v.state === "promoted"))
    .toSorted((a, b) => b.number - a.number)[0];
}

/** Old indexes have only a path. A conflicting stable ID is never a match. */
export function previousItem(items: readonly GalleryIndexItem[], target: LibraryTarget): GalleryIndexItem | undefined {
  return items.find((item) => {
    if (target.itemId !== undefined && item.id !== undefined) return item.id === target.itemId;
    return item.path === target.path;
  });
}
