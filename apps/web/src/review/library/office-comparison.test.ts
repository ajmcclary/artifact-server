import {expect, test} from "vitest";

import {compareOffice} from "./office-comparison.ts";

const slide = (id: number) => '<section data-review-part="slide-' + id + '" data-review-region="slide-' + id + '" aria-label="Title">';
const grid = '<section data-review-part="sheet-1" data-review-region="sheet-1" aria-label="Costs">';
const value = (formula: string) => '<td data-review-region="sheet-1.b1" data-cell="B1" class="number" data-formula="' + formula + '" tabindex="-1"><span style="width:200px">12</span></td>';

test("DSN-016: compare saved formulas and moved slides by stable location", () => {
  expect(compareOffice(grid + value("A1+1"), grid + value("A1+2"), true)).toMatchObject({
    count: 1, rows: [{label: "Costs · B1", before: "12 · A1+1", after: "12 · A1+2"}],
  });
  expect(compareOffice(slide(1) + slide(2), slide(2) + slide(1), false)?.count).toBe(2);
});
test("DSN-016: unsupported markup, duplicate locations and injected cells cannot claim a match", () => {
  expect(compareOffice("", "", false)).toBeNull();
  expect(compareOffice(slide(1), slide(1) + slide(1), false)).toBeNull();
  expect(compareOffice(grid + value(""), grid + value("") + value(""), true)).toBeNull();
  expect(compareOffice(grid + value(""), grid + value("").replace(">12<", "><img><"), true)).toBeNull();
});
