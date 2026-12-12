/** Read only the static location markers emitted by the local Office producer.
 * Never create a document, fetch embedded resources or evaluate a formula. */
const partMarker = /<section data-review-part="((?:sheet|slide)-[1-9]\d{0,9})" data-review-region="([\w-]+)" aria-label="([^"]*)">/gu;
const cellMarker = /<td data-review-region="(sheet-[1-9]\d{0,9})\.([a-z]{1,3}\d{1,4})" data-cell="([A-Z]{1,3}\d{1,4})" class="[^"]*" data-formula="([^"]*)" tabindex="-1">(?:<span style="width:\d+px">)?([^<]*)(?:<\/span>)?<\/td>/gu;

function display(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/[\p{Cc}\p{Cf}]/gu, " ");
}

interface SemanticLocation {
  readonly label: string;
  readonly value: string;
  readonly formula: string;
}

function locations(html: string, sheets: boolean): Map<string, SemanticLocation> | null {
  const parts = new Map<string, string>();
  const entries = new Map<string, SemanticLocation>();
  for (const [, id, region, title] of html.matchAll(partMarker)) {
    if (!id || id !== region || parts.has(id) || parts.size >= 200 || id.startsWith("sheet-") !== sheets) return null;
    const label = display(title ?? "").slice(0, 160);
    parts.set(id, label);
    if (!sheets) entries.set(id, {label, value: String(parts.size), formula: ""});
  }
  if (parts.size === 0 || parts.size !== html.split("<section data-review-part=").length - 1) return null;
  if (sheets) {
    for (const [, part, region, address, formula, value] of html.matchAll(cellMarker)) {
      if (!part || !parts.has(part) || !address || address.toLowerCase() !== region) return null;
      const key = part + "." + address;
      if (entries.has(key) || entries.size >= 30_000) return null;
      entries.set(key, {label: parts.get(part) + " · " + address, value: display(value ?? ""), formula: display(formula ?? "")});
    }
    if (entries.size === 0 || entries.size !== html.split("<td data-review-region=").length - 1) return null;
  }
  return entries;
}

export interface OfficeComparison {
  readonly count: number;
  readonly rows: readonly {readonly id: string; readonly label: string; readonly before: string; readonly after: string}[];
}
function summary(location: SemanticLocation | undefined, sheets: boolean): string {
  if (!location) return "Absent";
  if (!sheets) return "Slide " + location.value + " · " + location.label;
  const value = location.value === "" ? "Blank" : location.value;
  return (location.formula ? value + " · " + location.formula : value).slice(0, 320);
}

export function compareOffice(before: string, after: string, sheets: boolean): OfficeComparison | null {
  const left = locations(before, sheets);
  const right = locations(after, sheets);
  if (!left || !right) return null;
  const rows = [];
  let count = 0;
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key);
    const b = right.get(key);
    if (a?.value === b?.value && a?.formula === b?.formula && (sheets || a?.label === b?.label)) continue;
    count++;
    if (count <= 100) rows.push({
      id: key, label: sheets ? b?.label ?? a?.label ?? key : key,
      before: summary(a, sheets), after: summary(b, sheets),
    });
  }
  return {count, rows};
}
