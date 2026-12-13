import {useEffect, useRef, useState, type CSSProperties} from "react";

import {api, type Project} from "@/api/client";
import {Alert, Button, SurfaceState} from "@/arkcase";
import {usDateTime} from "@/ui/activity-model";
import {useAnnounce} from "@/ui/announcer";
import {DesignLibrary, type DesignLibraryProps} from "@/ui/review-ui";

import {libraryHref, navigateReview} from "../review-routes.ts";
import {useViewportWidth} from "../workspace/use-viewport-size.ts";
import {isPhoneWidth} from "../workspace/workspace-layout.ts";
import {libraryItems, type LibrarySource, type LibraryTarget} from "./design-library.ts";
import {clearAdditional, filterRecords, type LibraryViewState} from "./library-filters.ts";
import {LibraryOptions, ReviewSetsButton} from "./library-options.tsx";
import {LibraryInspector, reviewHref} from "./library-inspector.tsx";
import {useDesignLibrary} from "./use-design-library.ts";

const screenStyle = {display: "flex", flexDirection: "column", height: "100%", minHeight: 0, flex: "1 1 auto", minWidth: 0} satisfies CSSProperties;
/** The results and the docked details pane share the row; the pane takes width, it never covers. */
const dockStyle = {display: "flex", height: "100%", minHeight: 0} satisfies CSSProperties;
/** A phone's page scrolls the document, under the fixed app bar. */
const phoneScreenStyle = {display: "flex", flexDirection: "column"} satisfies CSSProperties;
const phoneAppBarHeight = 52;
const stateStyle = {margin: "auto", maxWidth: 560, padding: 24, width: "100%"} satisfies CSSProperties;

const initialLibraryViewState: LibraryViewState = {
  ...clearAdditional,
  collapsed: [],
  focusPath: null,
  groupBy: "date",
  projects: [],
  query: "",
  scrollTop: 0,
  sortBy: "activity",
  sortDir: "desc",
  types: [],
  view: "grid",
};

// Search, projects, types, grouping, sort, layout, collapsed groups, scroll and the tile left from
// survive the trip to a page and back.
const viewStates = new Map<string, LibraryViewState>();
interface ScreenProps {
  readonly projects: readonly Project[];
  readonly principalId: string;
  readonly onAddToPage?: (target: LibraryTarget) => void;
  readonly onUseTemplate?: (target: LibraryTarget) => void;
}

const media = (source: LibrarySource, path: string) => api.versionMediaUrl(source.projectId, source.artifactId, source.versionId, path);

/**
 * Every design gallery across all projects, following each artifact's current version.
 * It is a moving view, not a frozen collection: tiles open the exact version that
 * was current when the library loaded, and Refresh re-reads current versions.
 */
export function DesignLibraryScreen(props: ScreenProps) {
  const key = JSON.stringify([props.principalId, ...props.projects.map((project) => project.id)]);
  return <ScopedLibrary key={key} {...props} />;
}

function ScopedLibrary({projects, principalId, onAddToPage, onUseTemplate}: ScreenProps) {
  const libraryViewKey = principalId;
  const [inspection, inspect] = useState<string | null>(null);
  const announce = useAnnounce();
  const phone = isPhoneWidth(useViewportWidth());
  const {refresh, state} = useDesignLibrary(projects, principalId);
  const [, setRevision] = useState(0);
  const loadedAt = state.status === "ready" ? state.library.loadedAt : null;
  const shownLoad = useRef(loadedAt);
  useEffect(() => {
    // A completed Refresh says so; the first load and a return from a page stay quiet.
    if (shownLoad.current !== null && loadedAt !== null && loadedAt !== shownLoad.current) {
      announce("Library refreshed from each artifact’s current version.");
    }
    shownLoad.current = loadedAt;
  }, [announce, loadedAt]);

  if (state.status === "loading") {
    return (
      <div style={stateStyle}>
        <SurfaceState loadingBody="Reading each artifact's current version, history and preview index."
          loadingStyle="spinner" loadingTitle="Loading the library" noun="galleries" phase="loading" />
      </div>
    );
  }
  if (state.status === "failed") {
    return (
      <div style={stateStyle}>
        <ReviewSetsButton />
        <SurfaceState failedBody={state.message} failedTitle="The library could not load" noun="galleries"
          onRetry={refresh} phase="failed" />
      </div>
    );
  }
  const {library} = state;
  if (library.sources.length === 0) {
    return (
      <div style={stateStyle}>
        <ReviewSetsButton />
        <SurfaceState count={0} titleLevel={1} noun="galleries" phase="ready" emptyIcon="bi-collection"
          emptyTitle="No design galleries yet"
          emptyBody={`None of the ${library.scanned} artifacts has a design gallery. Publish a design export to add one.`}
          actionLabel="Refresh" actionIcon="bi-arrow-clockwise" onAction={refresh} />
      </div>
    );
  }
  const view = viewStates.get(libraryViewKey) ?? initialLibraryViewState;
  const update = (patch: Partial<LibraryViewState>, render: boolean): void => {
    viewStates.set(libraryViewKey, {...(viewStates.get(libraryViewKey) ?? initialLibraryViewState), ...patch});
    if (render) setRevision((revision) => revision + 1);
  };
  const records = libraryItems(library.sources, media);
  const byId = new Map(records.map((item) => [item.id, item]));
  const related = new Map(records.flatMap((item) => (item.related ?? []).map((link) => {
    const target = {...item.target, path: link.path, title: link.title};
    const original = link.role === "original" || (link.role === undefined && /\.(docx|xlsx|pptx)$/iu.test(link.path));
    const href = original ? api.versionFileUrl(target.projectId, target.artifactId, target.versionId, target.path) : reviewHref(target);
    return [link.id, {original, href, parent: item.id}] as const;
  })));
  const hrefFor = (id: string): string => {
    const item = byId.get(id);
    return item ? reviewHref(item.target) : related.get(id)?.href ?? libraryHref();
  };
  const actions: Pick<DesignLibraryProps, "onAddToPage"> = {};
  if (onAddToPage) {
    actions.onAddToPage = (id) => {
      const item = byId.get(id);
      if (item) onAddToPage(item.target);
    };
  }
  const selected = inspection === null ? undefined : byId.get(inspection);
  const notices = [
    state.refresh === "failed" ? (
      <Alert key="refresh" variant="warning">
        The library could not be re-read, so these are the galleries as last read. Nothing was changed.
      </Alert>
    ) : null,
    library.failures.length === 0 ? null : (
      <Alert key="failures" variant="warning">
        {`These galleries could not be read and are not shown: ${library.failures.join(", ")}.`}
      </Alert>
    ),
    library.undated.length === 0 ? null : (
      <Alert key="undated" variant="info">
        {`The history of these galleries could not be read, so their pages are dated by the current version: ${library.undated.join(", ")}.`}
      </Alert>
    ),
    library.truncated ? (
      <Alert key="truncated" variant="info">
        {`The library reads the first ${library.scanned} artifacts; galleries past them are not shown.`}
      </Alert>
    ) : null,
  ].filter((notice) => notice !== null);
  return (
    <div style={phone ? phoneScreenStyle : dockStyle}>
      <div style={phone ? phoneScreenStyle : screenStyle}>
        <DesignLibrary
          collapsed={[...view.collapsed]}
          description="Find previews across projects and open the exact version shown."
          dockTop={phone ? phoneAppBarHeight : 0}
          documentScroll={phone}
          focusPath={view.focusPath}
          groupBy={view.groupBy}
          hrefFor={hrefFor}
          items={filterRecords(records, view)}
          key={`${libraryViewKey}:${library.loadedAt.getTime()}`}
          notice={<>{notices}
            <LibraryOptions items={records} phone={phone} principalId={principalId} view={view}
              onChange={(patch) => update(patch, true)} />
          </>}
          onClearFilters={() => update(clearAdditional, true)}
          {...actions}
          renderItemActions={(tile) => {
            const item = byId.get(tile.id ?? "");
            if (!item) return null;
            return (
              <div style={{display: "flex", gap: 6, padding: 4, flexWrap: "wrap", flexShrink: 0}}>
                <Button variant="ghost" size="sm" title={"Inspect " + item.title} onClick={() => inspect(item.id)}>Details{item.unresolvedCount ? " · " + item.unresolvedCount + " open" : ""}</Button>
                {item.reusable && onUseTemplate &&
                  <Button size="sm" variant="ghost" onClick={() => onUseTemplate(item.target)}>Use template</Button>}
                {view.view === "grid" && item.related?.filter((link) => link.role === "original" || link.role === "pdf").map((link) =>
                  <Button key={link.path} size="sm" variant="link" href={hrefFor(link.id ?? link.path)}>
                    {link.role === "pdf" ? "Open PDF" : "Download original"}
                  </Button>)}
              </div>
            );
          }}
          now={Date.now()}
          onAnnounce={announce}
          onCollapsedChange={(collapsed) => update({collapsed}, true)}
          onGroupByChange={(groupBy) => update({groupBy}, true)}
          onOpen={(id) => {
            const href = hrefFor(id);
            if (related.get(id)?.original) {
              window.location.assign(href);
              return;
            }
            update({focusPath: related.get(id)?.parent ?? id}, false);
            navigateReview(href);
          }}
          onProjectsChange={(projectsToShow) => update({projects: projectsToShow}, true)}
          onQueryChange={(query) => update({query}, true)}
          onRefresh={refresh}
          onScroll={(scrollTop) => update({scrollTop}, false)}
          onSortChange={(sortBy, sortDir) => update({sortBy, sortDir}, true)}
          onTypesChange={(types) => update({types}, true)}
          onViewChange={(layout) => update({view: layout}, true)}
          phone={phone}
          projects={[...view.projects]}
          query={view.query}
          refreshedAt={usDateTime(library.loadedAt.getTime())}
          scrollTop={view.scrollTop}
          sortBy={view.sortBy}
          sortDir={view.sortDir}
          title="Library"
          types={[...view.types]}
          view={view.view}
        />
      </div>
      {selected && <LibraryInspector item={selected} key={selected.target.versionId} hrefFor={hrefFor} phone={phone}
        onClose={() => inspect(null)}
        onReference={(reference) => {
          inspect(null);
          update({...initialLibraryViewState, view: view.view, references: [reference]}, true);
          announce("Showing previews linked to " + reference);
        }} />}
    </div>
  );
}
