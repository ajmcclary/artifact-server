import {describe, expect, it} from "vitest";

import {fitBounds, maximumLayoutBytes, pageBounds, readLayout, selectedPlacement, visible, zoomAt} from "./imported-layout.ts";

const first = {id: "phone", path: "project/Search.html", scenarioId: "results", x: -15, y: -100, w: 390, h: 844};
const second = {...first, scenarioId: "empty", x: 300};
const page = {id: "results", title: "Results", placements: [first], notes: [{id: "note", x: -54, y: -220, w: 300, text: "Check focus.\nThen return."}]};
const other = {...page, id: "empty", title: "No matches", placements: [second], notes: []};
const source = {format: "artifact-server.layout", version: 1, defaultPageId: page.id, pages: [page, other]};
const paths = new Set([first.path]);

describe("Read-only published pages", () => {
  it("DSN-014-B imports ordered pages and opens the exact placed scenario, including a repeated path and placement ID on another page", () => {
    const layout = readLayout(JSON.stringify(source), paths);
    expect(layout).toEqual(source);
    if (layout === null) throw new Error("Expected the published layout.");
    expect(selectedPlacement(layout, layout.defaultPageId, first.id)).toEqual(first);
    expect(selectedPlacement(layout, other.id, second.id)).toEqual(second);
    expect(selectedPlacement(layout, "missing", first.id)).toBeUndefined();
    expect(selectedPlacement(layout, other.id, "removed")).toBeUndefined();
    const viewport = {width: 390, height: 640};
    const bounds = pageBounds(page);
    expect(bounds.x).toBe(-54);
    expect(bounds.y).toBe(-220);
    const camera = fitBounds(bounds, viewport);
    expect(visible(first, camera, viewport)).toBe(true);
    expect(visible({...first, x: 5000}, camera, viewport)).toBe(false);
    const zoom = zoomAt(camera, 2, 195, 320);
    expect((195 - zoom.x) / zoom.zoom).toBeCloseTo((195 - camera.x) / camera.zoom);
    expect((320 - zoom.y) / zoom.zoom).toBeCloseTo((320 - camera.y) / camera.zoom);
  });

  it("DSN-014-F keeps the gallery fallback for corrupt layouts and unlisted paths without partially exposing notes", () => {
    const invalidPlacement = (patch: Partial<typeof first>) => ({...source, pages: [{...page, placements: [{...first, ...patch}]}]});
    for (const bad of [
      {...source, version: 2}, {...source, extra: true}, {...source, defaultPageId: "deleted"},
      {...source, pages: [page, page]}, {...source, pages: [{...page, placements: [first, first]}]},
      {...source, pages: [{...page, notes: [{...page.notes[0], id: first.id}]}]},
      {...source, pages: [{...page, notes: [{...page.notes[0], text: "unsafe\u202e"}]}]},
      {...source, pages: [{...page, notes: [{...page.notes[0], text: "unsafe\u200b"}]}]},
      ...[{h: 0}, {w: 100_001}, {x: -1_000_001}, {scenarioId: "../"}, {path: "outside.html"}, {path: "../project/Search.html"}]
        .map(invalidPlacement),
      {...source, pages: [page, {...other, placements: Array.from({length: 2000}, (_, i) => ({...first, id: "id-" + i}))}]},
    ]) expect(readLayout(JSON.stringify(bad), paths)).toBeNull();
    expect(readLayout(JSON.stringify(source), new Set())).toBeNull();
    expect(readLayout(JSON.stringify(source).replace("-100", "1e999"), paths)).toBeNull();
    expect(readLayout("{", paths)).toBeNull();
    expect(readLayout(JSON.stringify(source).padEnd(maximumLayoutBytes + 1), paths)).toBeNull();
  });
});
