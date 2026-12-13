import {describe, expect, it} from "vitest";

import {filterLibrary} from "@/arkcase/review-ui/page-model.js";
import type {Version} from "@/api/client";

import {previewKinds, type GalleryIndexItem} from "../workspace/preview-index.ts";
import {libraryItems, type LibrarySource} from "./design-library.ts";
import {
  clearAdditional, facetCounts, facetMenuOptions, filterRecords, readViews, referenceGroups, saveSelection, type LibraryViewState,
} from "./library-filters.ts";
import {previousItem, previousVersion} from "./library-comparison.ts";

const fixtures: GalleryIndexItem[] = previewKinds.map((kind) => ({
  id: kind, title: kind, path: kind + ".html", description: "", kind, section: "Reports", thumbnailPath: null,
  viewport: {width: 1000, height: 700}, capabilities: ["template", "document"].includes(kind) ? ["template"] : [],
  references: kind === "template" ? ["system:One", "system:One", "status:Draft"] : ["system:Two", "status:Ready"],
  related: kind === "document" ? [{path: "report.docx", role: "original", title: "Word"}] : [],
}));
const source: LibrarySource = {
  artifactId: "art", artifactName: "Gallery", projectId: "prj", projectName: "Cases", indexTitle: "Forms", versionId: "ver",
  dates: new Map([["document.html", {activityAt: 3, createdAt: 1}]]), items: fixtures,
};
const records = libraryItems([source], () => "");
const view: LibraryViewState = {
  ...clearAdditional, collapsed: [], focusPath: "private", groupBy: "project", projects: ["Cases"], query: "",
  scrollTop: 20, sortBy: "name", sortDir: "asc", types: ["document"], view: "grid", reusable: true,
};

describe("Library review filters", () => {
  it("DSN-016-B: filters remaining facets and search across all nine primary kinds and restores only saved choices", () => {
    const scoped = filterLibrary(records, view.query, view.types, view.projects);
    expect(scoped.map((r) => r.target)).toEqual([{artifactId: "art", projectId: "prj", versionId: "ver",
      itemId: "document", path: "document.html", title: "document"}]);
    expect(scoped[0]?.related?.[0]?.role).toBe("original");
    expect(new Set(records.map((item) => item.kind))).toEqual(new Set(previewKinds));
    expect(filterLibrary(records, "system:One")).toHaveLength(1);
    expect(facetCounts(records, {...view, references: ["system:One"]}, "system")).toEqual(new Map([["system:One", 1], ["system:Two", 1]]));
    const saved = saveSelection("Documents", view);
    expect(readViews(JSON.stringify([saved]))[0]?.selection).toMatchObject({types: ["document"], reusable: true});
    expect(JSON.stringify(saved)).not.toContain("private");
  });

  it("DSN-016-F: counts each reusable item once, recovers from zero matches and discards malformed saved views", () => {
    expect(filterRecords(records, view).map((r) => r.kind)).toEqual(["template", "document"]);
    expect(filterRecords(records, {...view, references: ["status:Draft", "system:Two"]})).toEqual([]);
    expect(filterRecords(records, {...view, since: 2}).map((r) => r.kind)).toEqual(["document"]);
    expect(filterRecords(records, clearAdditional)).toHaveLength(9);
    expect(readViews("bad")).toEqual([]);
    expect(readViews(JSON.stringify([{selection: {...view, types: ["unavailable"]}, name: "Bogus"}]))).toEqual([]);
  });

  it("DSN-016: missing evidence, stale evidence and unresolved threads are distinct review priorities", () => {
    const [first, second, third] = records;
    if (!first || !second || !third) throw new Error("Missing gallery fixture");
    const cases = [
      {...first, references: ["requirement:12", "evidence:stale"]},
      {...second, references: ["requirement:22"]},
      {...third, unresolvedCount: 3},
    ];
    expect(filterRecords(cases, {...clearAdditional, priority: "missing"})).toEqual([cases[1]]);
    expect(filterRecords(cases, {...clearAdditional, priority: "stale"})).toEqual([cases[0]]);
    expect(filterRecords(cases, {...clearAdditional, priority: "unresolved"})).toEqual([cases[2]]);
  });

  it("DSN-016: compares a renamed item by stable ID, including a candidate against its exact base", () => {
    const versions = [revision(1), revision(2), {...revision(3), state: "candidate" as const, baseVersionId: "1"}];
    expect(previousVersion(versions, "3")?.id).toBe("1");
    expect(previousVersion(versions.slice(1), "3")).toBeUndefined();
    const target = {artifactId: "art", projectId: "prj", versionId: "v", title: "New", path: "renamed.html", itemId: "document"};
    expect(previousItem(fixtures, target)?.path).toBe("document.html");
    expect(previousItem(fixtures, {...target, path: "document.html", itemId: "new"})).toBeUndefined();
  });
});

const revision = (number: number): Version => ({
  number, id: String(number), artifactId: "art", projectId: "prj", baseVersionId: null, state: "mainline",
  entryPath: "index.html", routingMode: "static", contentToken: "", createdAt: "", manifestDigest: "", publisherPrincipalId: "p",
});

describe("details and filter menu grouping", () => {
  it("groups references under their prefix in first-seen order", () => {
    expect(referenceGroups(["component:Button", "token:--text-body", "component:Alert", "bare"])).toEqual([
      {group: "component", values: ["component:Button", "component:Alert"]},
      {group: "token", values: ["token:--text-body"]},
      {group: "", values: ["bare"]},
    ]);
  });

  it("lists applied facet options first, then the most used, so a capped menu keeps them", () => {
    const counts = new Map([["adoption:A", 1], ["adoption:B", 9], ["adoption:C", 4]]);
    expect(facetMenuOptions(["adoption:A", "adoption:B", "adoption:C", "adoption:D"], counts, ["adoption:D"]))
      .toEqual(["adoption:D", "adoption:B", "adoption:C", "adoption:A"]);
  });
});
