import {z} from "zod";

import type {ReviewView} from "../../api/views.ts";
import type {PageProps, PageRegion} from "../../review-frame/page-protocol.ts";

const location = z.object({
  partId: z.string().regex(/^(sheet|page|slide)-[1-9]\d{0,9}$/u),
  edition: z.enum(["print", "text"]),
  zoom: z.number().min(10).max(400),
  range: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,3}(:[A-Z]{1,3}[1-9]\d{0,3})?$/u).optional(),
}).strict();

/** Ordinary views still accept only their enumerated parameter values. */
export function isOfficeView(view: ReviewView): boolean {
  return view.interactive === true && view.viewId.startsWith("office/") && view.parameters.length === 0;
}

/** Keep the location in the existing, versioned anchor parameter block. */
export function officeLocation(
  view: ReviewView,
  props: PageProps,
  region: PageRegion | null = null,
): PageProps | null {
  const parsed = location.safeParse(props);
  if (!parsed.success || !isOfficeView(view)) return null;
  const {partId, range, edition} = parsed.data;
  const options = view.scenarios.filter(option => option.scenarioId === partId);
  if (options.length !== 1 || options[0]?.props["partId"] !== partId) return null;
  const sheet = partId.startsWith("sheet-");
  if (sheet !== (range !== undefined) || (sheet && edition !== "text")) return null;
  if (region === null || region.regionId === partId) return props;
  if (edition !== "text" || !region.regionId.startsWith(partId + ".")) return null;
  const suffix = region.regionId.slice(partId.length + 1);
  if (!sheet) {
    const pattern = partId.startsWith("page-") ? /^p-[1-9]\d*$/u : /^object-[1-9]\d*$/u;
    return pattern.test(suffix) ? props : null;
  }
  const cell = suffix.toUpperCase();
  if (!/^[A-Z]{1,3}[1-9]\d{0,3}$/u.test(cell)) return null;
  // A pin outside a selection belongs to the clicked cell, never a prior range.
  const [start, finish] = range?.split(":") ?? [];
  if (start && finish && withinRange(cell, start, finish)) return props;
  return {...props, range: cell};
}

function withinRange(cell: string, start: string, finish: string): boolean {
  return row(cell) >= row(start) && row(cell) <= row(finish)
    && col(cell) >= col(start) && col(cell) <= col(finish);
}

const row = (ref: string) => Number(ref.replace(/^[A-Z]+/u, ""));
const col = (ref: string) => ref.replace(/\d+$/u, "").padStart(3, " ");
