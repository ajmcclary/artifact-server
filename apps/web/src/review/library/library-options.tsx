import {useState} from "react";

import {ActiveFilters, Alert, Button, FilterMenu, Input, Modal, SearchField, Tag, type ActiveFilter, type MenuItem} from "@/arkcase";
import {filterLibrary} from "@/arkcase/review-ui/page-model.js";
import {usDateTime} from "@/ui/activity-model";

import {libraryHref, navigateReview} from "../review-routes.ts";
import type {LibraryRecord} from "./design-library.ts";
import {
  clearAdditional, facetCounts, facetMenuOptions, facets, filterRecords, needsReview, readViews, referenceGroup, saveSelection,
  type Facet, type LibraryViewState, type SavedView,
} from "./library-filters.ts";

interface LibraryOptionsProps {
  readonly items: readonly LibraryRecord[];
  readonly phone: boolean;
  readonly principalId: string;
  readonly view: LibraryViewState;
  readonly onChange: (patch: Partial<LibraryViewState>) => void;
}

const reviews = {unresolved: "Unresolved threads", missing: "Missing evidence", stale: "Stale evidence"};
const labels = {owner: "Owner", system: "Design system", status: "Status", requirement: "Requirement", adoption: "Component usage"};
const row = {display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8} as const;
function facetLabel(group: string): string {
  const facet = facets.find((entry) => entry === group);
  return facet === undefined ? group : labels[facet];
}

/** Options a facet lists in the menu before "Choose from all" takes over. */
export const facetMenuLimit = 8;
const truncated = {display: "block", maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"} as const;


function toggle(values: readonly string[], value: string): string[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

export function ReviewSetsButton() {
  return <Button size="sm" variant="outline-secondary" icon="bi-collection" style={{marginInlineStart: "auto"}}
    onClick={() => navigateReview(libraryHref() + "?sets=all")}>Review sets</Button>;
}

function FacetPicker({facet, options, counts, applied, onToggle, onClose}: {
  readonly facet: Facet;
  readonly options: readonly string[];
  readonly counts: ReadonlyMap<string, number>;
  readonly applied: readonly string[];
  readonly onToggle: (value: string) => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = options.filter((value) => value.toLowerCase().includes(needle));
  return <Modal title={labels[facet]} subtitle={`${options.length} options · ${applied.length} applied`} icon="bi-funnel"
    size="md" onClose={onClose} primaryAction={{label: "Done", onClick: onClose}} cancelLabel="Close">
    <SearchField label={"Find " + labels[facet].toLowerCase()} value={query} onChange={setQuery} suggest={false} autoFocus size="md" />
    <p role="status" style={{margin: "10px 0", color: "var(--text-secondary, #5a6268)", fontSize: 13}}>
      {shown.length === options.length ? `${options.length} options` : `${shown.length} of ${options.length} options`}
    </p>
    <div style={{...row, gap: 6}}>
      {shown.map((value) => {
        const count = counts.get(value) ?? 0;
        const on = applied.includes(value);
        return <Tag key={value} size="sm" title={value} pressed={on} count={count} disabled={count === 0 && !on}
          onClick={() => onToggle(value)}>{value.slice(facet.length + 1)}</Tag>;
      })}
    </div>
  </Modal>;
}

export function LibraryOptions({items, phone, principalId, view, onChange}: LibraryOptionsProps) {
  const key = "artifact-server.library.v1." + principalId;
  const [views, setViews] = useState<SavedView[]>(() => {
    try {
      return readViews(window.localStorage.getItem(key));
    } catch {
      return [];
    }
  });
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState<Facet | null>(null);
  const persist = (next: SavedView[]) => {
    const raw = JSON.stringify(next);
    if (next.length > 32 || raw.length > 100_000) {
      setError("Remove an older saved view to make space.");
      return;
    }
    try {
      window.localStorage.setItem(key, raw);
      setViews(next);
      setName("");
      setError("");
      setSaving(false);
    } catch {
      setError("This browser could not save your changes. Check site storage and try again.");
    }
  };
  const save = () => {
    const saved = saveSelection(name, view);
    if (saved === null) setError("Choose a name of up to 80 characters and shorten long filters.");
    else if (views.some((entry) => entry.name === saved.name)) setError("Choose a different name for this view.");
    else persist([...views, saved]);
  };
  const scope = filterLibrary(items, view.query, view.types, view.projects);
  const priorities = filterRecords(scope, {...view, priority: null});
  const presentation = phone ? "sheet" : "popover";
  const onlyTemplates = view.reusable;
  const applied: ActiveFilter[] = [
    ...(view.priority ? [{id: "priority", label: reviews[view.priority], onRemove: () => onChange({priority: null})}] : []),
    ...(view.since === null ? [] : [{id: "since", label: "Activity since " + usDateTime(view.since), onRemove: () => onChange({since: null})}]),
    ...view.references.map((value) => ({
      id: "reference:" + value,
      label: <span title={value}>{facetLabel(referenceGroup(value)) + " · " + value.slice(referenceGroup(value).length + 1)}</span>,
      removeLabel: "Remove " + value + " filter",
      onRemove: () => onChange({references: toggle(view.references, value)}),
    })),
  ];
  return (
    <div style={{display: "flex", flexDirection: "column", gap: 8}}>
      <div style={row}>
        <Button variant="outline-secondary" size="sm" pressed={onlyTemplates} onClick={() => onChange({reusable: !onlyTemplates})}>
          Can use as template
        </Button>
        <FilterMenu label="More filters" presentation={presentation} items={[
          {heading: "Review priorities"},
          ...(["unresolved", "missing", "stale"] as const).map((option) => ({
            label: reviews[option],
            checked: view.priority === option,
            type: "checkbox" as const,
            meta: priorities.filter((item) => needsReview(item, option)).length,
            onClick: () => onChange({priority: view.priority === option ? null : option}),
          })),
          ...facets.flatMap((facet) => {
            const counts = facetCounts(scope, view, facet);
            const options = new Set(items.flatMap((item) => item.references.filter((value) => referenceGroup(value) === facet)));
            if (options.size === 0) return [];
            const choices: MenuItem[] = [{heading: labels[facet]}];
            const ranked = facetMenuOptions([...options], counts, view.references);
            const listed = ranked.slice(0, Math.max(facetMenuLimit, ranked.filter((value) => view.references.includes(value)).length));
            return choices.concat(listed.map((value) => ({
              checked: view.references.includes(value),
              disabled: !counts.has(value) && !view.references.includes(value),
              keepOpen: true,
              label: <span title={value} style={truncated}>{value.slice(facet.length + 1)}</span>,
              meta: counts.get(value) ?? 0,
              onClick: () => onChange({references: toggle(view.references, value)}),
              type: "checkbox" as const,
            }))).concat(ranked.length > listed.length ? [{
              label: `Choose from all ${ranked.length}…`,
              icon: "bi-search",
              onClick: () => setPicking(facet),
            }] : []);
          }),
          {heading: "Activity"},
          {label: "Past 24 hours", onClick: () => onChange({since: Date.now() - 86_400_000})},
          {label: "Past seven days", onClick: () => onChange({since: Date.now() - 7 * 86_400_000})},
          {label: "Track changes from now", onClick: () => onChange({since: Date.now()})},
        ]} />
        <FilterMenu label="Saved views" presentation={presentation} items={[
          {label: "Save current view", onClick: () => setSaving(true)},
          ...views.map((entry) => ({
            label: entry.name,
            onClick: () => onChange({...entry.selection, collapsed: [], focusPath: null, scrollTop: 0}),
          })),
        ]} />
        <ReviewSetsButton />
        {picking && <FacetPicker facet={picking} counts={facetCounts(scope, view, picking)} applied={view.references}
          options={[...new Set(items.flatMap((item) => item.references.filter((value) => referenceGroup(value) === picking)))].toSorted()}
          onToggle={(value) => onChange({references: toggle(view.references, value)})} onClose={() => setPicking(null)} />}
        {saving && <Modal title="Saved views" icon="bi-bookmark-check" size="sm" onClose={() => setSaving(false)}
          primaryAction={{label: "Save view", disabled: name.trim() === "", onClick: save}}>
          <Input label="View name" helper="Saves filters, sort and layout in this browser for your account."
            value={name} onChange={(event) => setName(event.target.value)} />
          {error && <Alert variant="warning">{error}</Alert>}
          {views.map((entry) => <div key={entry.name} style={{...row, justifyContent: "space-between", marginTop: 12}}>
            <span>{entry.name}</span>
            <Button size="sm" variant="ghost" danger onClick={() => persist(views.filter((saved) => saved !== entry))}>Remove</Button>
          </div>)}
        </Modal>}
      </div>
      <ActiveFilters filters={applied} filtered={applied.length > 0 || onlyTemplates} clearLabel="Reset extra filters" onClear={() => onChange(clearAdditional)} />
    </div>
  );
}
