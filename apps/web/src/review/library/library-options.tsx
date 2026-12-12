import {useState} from "react";

import {Alert, Button, FilterMenu, Input, Modal, type MenuItem} from "@/arkcase";
import {filterLibrary} from "@/arkcase/review-ui/page-model.js";
import {usDateTime} from "@/ui/activity-model";

import {libraryHref, navigateReview} from "../review-routes.ts";
import type {LibraryRecord} from "./design-library.ts";
import {
  clearAdditional, facetCounts, facets, filterRecords, needsReview, readViews, referenceGroup, saveSelection,
  type LibraryViewState, type SavedView,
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

function toggle(values: readonly string[], value: string): string[] {
  return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
}

export function ReviewSetsButton() {
  return <Button size="sm" variant="primary" onClick={() => navigateReview(libraryHref() + "?sets=all")}>Review sets</Button>;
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
  return (
    <div style={row}>
      <ReviewSetsButton />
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
          return choices.concat([...options].toSorted().map((value) => ({
            checked: view.references.includes(value),
            disabled: !counts.has(value) && !view.references.includes(value),
            keepOpen: true,
            label: value.slice(facet.length + 1),
            meta: counts.get(value) ?? 0,
            onClick: () => onChange({references: toggle(view.references, value)}),
            type: "checkbox" as const,
          })));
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
      {view.priority && <Button variant="ghost" size="sm" iconRight="bi-x" onClick={() => onChange({priority: null})}>
        {reviews[view.priority]}
      </Button>}
      {view.since !== null && <Button variant="ghost" size="sm" iconRight="bi-x" onClick={() => onChange({since: null})}>
        Activity since {usDateTime(view.since)}
      </Button>}
      {view.references.map((value) => <Button variant="ghost" size="sm" iconRight="bi-x" key={value}
        onClick={() => onChange({references: toggle(view.references, value)})}>{value}</Button>)}
      {(onlyTemplates || view.since !== null || view.references.length > 0) &&
        <Button variant="link" size="sm" onClick={() => onChange(clearAdditional)}>Reset extra filters</Button>}
      {saving && <Modal title="Saved views" onClose={() => setSaving(false)}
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
  );
}
