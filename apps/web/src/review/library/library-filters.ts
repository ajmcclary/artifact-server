import {z} from "zod";

import type {GalleryKind, LibraryGrouping, LibrarySort} from "@/ui/review-ui";

import {previewKinds} from "../workspace/preview-index.ts";
import type {LibraryRecord} from "./design-library.ts";

export const facets = ["owner", "system", "status", "requirement", "adoption"] as const;
export type Facet = typeof facets[number];

export type ReviewPriority = "unresolved" | "missing" | "stale";

export function needsReview(item: LibraryRecord, priority: ReviewPriority): boolean {
  if (priority === "unresolved") return (item.unresolvedCount ?? 0) > 0;
  if (priority === "stale") return item.references.some((value) => /^(?:status|evidence):stale$/iu.test(value));
  return item.references.some((value) => value.startsWith("requirement:"))
    && !item.references.some((value) => value.startsWith("evidence:") && value !== "evidence:missing");
}

export interface AdditionalFilters {
  readonly priority: ReviewPriority | null;
  readonly reusable: boolean;
  readonly since: number | null;
  readonly references: readonly string[];
}
export const clearAdditional: AdditionalFilters = {priority: null, references: [], reusable: false, since: null};

export function referenceGroup(reference: string): string {
  return reference.split(":", 1)[0] ?? "";
}

export function filterRecords(items: readonly LibraryRecord[], filters: AdditionalFilters): LibraryRecord[] {
  const groups = new Map<string, string[]>();
  for (const reference of filters.references) {
    const key = referenceGroup(reference);
    groups.set(key, [...(groups.get(key) ?? []), reference]);
  }
  return items.filter((item) => {
    if (filters.priority && !needsReview(item, filters.priority)) return false;
    if (filters.reusable && !item.reusable) return false;
    if (filters.since !== null && !(item.activityAt > filters.since)) return false;
    for (const values of groups.values()) {
      if (!values.some((value) => item.references.includes(value))) return false;
    }
    return true;
  });
}

export function facetCounts(items: readonly LibraryRecord[], filters: AdditionalFilters, facet: Facet): Map<string, number> {
  const counts = new Map<string, number>();
  const rest = filters.references.filter((value) => referenceGroup(value) !== facet);
  for (const item of filterRecords(items, {...filters, references: rest})) {
    for (const value of new Set(item.references)) {
      if (referenceGroup(value) === facet) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

/** Every choice the library's toolbar makes, plus where the reader was. */
export interface LibraryViewState extends AdditionalFilters {
  readonly collapsed: readonly string[];
  readonly focusPath: string | null;
  readonly groupBy: LibraryGrouping;
  readonly projects: readonly string[];
  readonly query: string;
  readonly scrollTop: number;
  readonly sortBy: LibrarySort;
  readonly sortDir: "asc" | "desc";
  readonly types: readonly GalleryKind[];
  readonly view: "grid" | "list";
}

const selection = z.object({
  groupBy: z.enum(["date", "project", "type", "none", "section"]),
  priority: z.enum(["unresolved", "missing", "stale"]).nullable().default(null),
  projects: z.array(z.string().max(256)).max(256),
  query: z.string().max(1024),
  references: z.array(z.string().max(160)).max(256),
  reusable: z.boolean(),
  since: z.number().int().nonnegative().nullable(),
  sortBy: z.enum(["name", "created", "activity"]),
  sortDir: z.enum(["asc", "desc"]),
  types: z.array(z.enum(previewKinds)).max(previewKinds.length),
  view: z.enum(["grid", "list"]),
});
const savedView = z.object({name: z.string().trim().min(1).max(80), selection});
export type SavedView = z.infer<typeof savedView>;

/** Persist only choices, never returned rows, exact-version URLs or permissions. */
export function readViews(raw: string | null): SavedView[] {
  if (raw === null || raw.length > 100_000) return [];
  try {
    const result = z.array(savedView).max(32).safeParse(JSON.parse(raw));
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

export function saveSelection(name: string, view: LibraryViewState): SavedView | null {
  const parsed = savedView.safeParse({name, selection: view});
  return parsed.success ? parsed.data : null;
}

/** Applied options first, then the most used, so the short menu list always shows what matters. */
export function facetMenuOptions(options: readonly string[], counts: ReadonlyMap<string, number>, applied: readonly string[]): string[] {
  return [...options].toSorted((left, right) =>
    Number(applied.includes(right)) - Number(applied.includes(left)) ||
    (counts.get(right) ?? 0) - (counts.get(left) ?? 0) || left.localeCompare(right));
}

/** Group `prefix:value` references under their prefix, in first-seen order. */
export function referenceGroups(references: readonly string[]): {readonly group: string; readonly values: readonly string[]}[] {
  const groups = new Map<string, string[]>();
  for (const reference of references) {
    const split = reference.indexOf(":");
    const group = split > 0 ? reference.slice(0, split) : "";
    groups.set(group, [...(groups.get(group) ?? []), reference]);
  }
  return [...groups].map(([group, values]) => ({group, values}));
}
