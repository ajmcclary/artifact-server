import {useMemo, useState, type JSX, type ReactNode} from "react";

import {Button, IconButton, SegmentedControl, Select} from "@/arkcase";

import {selectedPlacement, type Camera, type LayoutDocument} from "./imported-layout.ts";
import {PageCanvas, PageOutline} from "./layout-canvas.tsx";
import type {GalleryIndexItem} from "./preview-index.ts";

interface SavedPage {
  readonly camera: Camera | null;
  readonly focusId: string | null;
  readonly scrollTop: number;
}
export interface SavedLayout {
  readonly mode: "Gallery" | "Canvas" | "Outline";
  readonly pageId: string;
  readonly pages: ReadonlyMap<string, SavedPage>;
}
const initialPage = {camera: null, focusId: null, scrollTop: 0};

interface PagesProps {
  readonly children: ReactNode;
  readonly document: LayoutDocument;
  readonly items: readonly GalleryIndexItem[];
  readonly media: (path: string | null) => string | null;
  readonly onCopyLayout: ((layout: LayoutDocument) => void) | undefined;
  readonly onNavigate: (path: string | null, scenarioId?: string) => void;
  readonly phone: boolean;
  readonly saved: SavedLayout | undefined;
  readonly save: (state: SavedLayout) => void;
}

/** The parent retains these preferences per exact version across an excursion into Review. */
export function ImportedPages(props: PagesProps): JSX.Element {
  const {document, items, media, onCopyLayout, onNavigate, phone, save} = props;
  const [state, setState] = useState<SavedLayout>(() => props.saved ?? {
    mode: phone ? "Outline" : "Canvas", pageId: document.defaultPageId, pages: new Map(),
  });
  const byPath = useMemo(() => new Map(items.map((item) => [item.path, item])), [items]);
  const pageIndex = document.pages.findIndex((candidate) => candidate.id === state.pageId);
  const page = document.pages[pageIndex];
  if (page === undefined) return <>{props.children}</>;
  const current = state.pages.get(page.id) ?? initialPage;
  const update = (next: SavedLayout): void => {
    save(next);
    setState(next);
  };
  const change = (patch: Partial<SavedPage>): void => update({
    ...state, pages: new Map(state.pages).set(page.id, {...current, ...patch}),
  });
  const selectPage = (index: number): void => {
    const next = document.pages[index];
    if (next !== undefined) update({...state, pageId: next.id});
  };
  const viewProps = {
    ...current, page, items: byPath, media,
    move: (camera: Camera | null) => change({camera}),
    select: (focusId: string) => change({focusId}),
    scroll: (scrollTop: number) => change({scrollTop}),
    open: (id: string) => {
      const pin = selectedPlacement(document, page.id, id);
      if (pin === undefined) return;
      change({focusId: pin.id});
      onNavigate(pin.path, pin.scenarioId);
    },
  };
  return <>
    <div style={{display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", padding: "8px 12px",
      background: "var(--surface-card, #fff)", borderBottom: "1px solid var(--list-divider, #e9ecef)"}}>
      <SegmentedControl label="Preview layout" size="sm" mode="radio" options={["Gallery", "Canvas", "Outline"]} value={state.mode}
        onChange={(mode) => { if (mode === "Gallery" || mode === "Canvas" || mode === "Outline") update({...state, mode}); }} />
      {state.mode !== "Gallery" && <>
        <div style={{display: "flex", alignItems: "center", flex: "1 1 248px", minWidth: 0, gap: 4}}>
          <IconButton size="sm" icon="bi-chevron-left" ariaLabel="Previous layout page" disabled={pageIndex === 0} onClick={() => selectPage(pageIndex - 1)} />
          <Select size="sm" aria-label="Pages" value={page.id} style={{flex: 1, minWidth: 0, maxWidth: 320}}
            options={document.pages.map((entry) => ({value: entry.id, label: entry.title}))}
            onChange={(event) => update({...state, pageId: event.target.value})} />
          <IconButton size="sm" icon="bi-chevron-right" ariaLabel="Next layout page" disabled={pageIndex === document.pages.length - 1}
            onClick={() => selectPage(pageIndex + 1)} />
        </div>
        <span aria-live="polite" style={{fontSize: "var(--font-size-xs, 12px)", color: "var(--text-secondary, #5a6268)"}}>
          {pageIndex + 1} / {document.pages.length} · {page.placements.length} previews · Read-only
        </span>
        {onCopyLayout !== undefined && <Button size="sm" variant="outline-primary" icon="bi-copy"
          onClick={() => onCopyLayout(structuredClone(document))}>Copy to review set</Button>}
      </>}
    </div>
    {state.mode === "Gallery" ? <div style={{flex: 1, minHeight: 0}}>{props.children}</div>
      : page.placements.length === 0 && page.notes.length === 0
        ? <p role="status" style={{margin: 20}}>No standalone previews on this page. Choose another page or open Gallery.</p>
        : state.mode === "Outline" ? <PageOutline key={page.id} {...viewProps} /> : <PageCanvas key={page.id} {...viewProps} />}
  </>;
}
