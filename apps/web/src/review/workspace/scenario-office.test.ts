import {expect, test} from "vitest";

import type {ReviewView} from "../../api/views.ts";
import type {PageProps, PageState} from "../../review-frame/page-protocol.ts";
import {reviewAnchorSchema} from "../../review-frame/protocol.ts";
import {restorePropsFor, viewAnchorFrom} from "./scenario-model.ts";

function viewFor(partId: string): ReviewView {
  return {
    defaultScenarioId: partId, interactive: true, label: "Example", parameters: [], path: "example/index.html",
    scenarios: [{label: "Review", props: {partId}, scenarioId: partId}],
    sourceRef: {path: "example/original"}, viewId: "office/example",
  };
}

function capture(scenarioId: string, props: PageProps, regionId: string) {
  const state: PageState = {direction: "ltr", locale: "en", pageVersion: 1, scenarioId, theme: "light", viewport: {height: 768, width: 1024}, props};
  return {region: {label: "Review location", regionId, tagName: "section"}, state};
}

test("DSN-018-B: stored Office anchors restore exact sheet ranges, slide objects and document pages", () => {
  const locations: ReadonlyArray<readonly [string, PageProps, string]> = [
    ["sheet-3", {partId: "sheet-3", range: "Z2:AA9", zoom: 120, edition: "text"}, "sheet-3.aa4"],
    ["slide-256", {partId: "slide-256", zoom: 82, edition: "text"}, "slide-256.object-7"],
    ["page-4", {partId: "page-4", zoom: 91, edition: "print"}, "page-4"],
    ["page-3", {partId: "page-3", zoom: 120, edition: "text"}, "page-3.p-34"],
  ];
  for (const [partId, props, regionId] of locations) {
    const view = viewFor(partId);
    const located = viewAnchorFrom(view, capture(partId, props, regionId));
    const anchor = reviewAnchorSchema.parse({htmlAnchor: null, originalText: "", view: located});
    expect(anchor.view?.regionId).toBe(regionId);
    expect(restorePropsFor(view, partId, anchor.view?.state.parameters ?? {})).toEqual(props);
  }
  const props = {partId: "sheet-3", range: "A1", zoom: 100, edition: "text"};
  expect(viewAnchorFrom(viewFor("sheet-3"), capture("sheet-3", props, "sheet-3.b2"))?.state.parameters["range"]).toBe("B2");
});

test("DSN-018-F: missing, ambiguous and cross-part Office locations are unavailable", () => {
  const view = viewFor("sheet-3");
  const props = {partId: "sheet-3", range: "A1:B2", zoom: 100, edition: "text"};
  expect(restorePropsFor(view, "sheet-4", props)).toBeNull();
  expect(restorePropsFor({...view, scenarios: [...view.scenarios, ...view.scenarios]}, "sheet-3", props)).toBeNull();
  expect(restorePropsFor(view, "sheet-3", {...props, partId: "sheet-4"})).toBeNull();
  expect(restorePropsFor(view, "sheet-3", {...props, range: "A1://host"})).toBeNull();
  expect(restorePropsFor(view, "sheet-3", {...props, zoom: 500})).toBeNull();
  expect(viewAnchorFrom(view, capture("sheet-3", props, "sheet-2.a1"))).toBeUndefined();
  expect(viewAnchorFrom(view, capture("sheet-3", props, "sheet-3.object-12"))).toBeUndefined();
});
