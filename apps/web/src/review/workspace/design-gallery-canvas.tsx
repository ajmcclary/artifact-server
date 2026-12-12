import {useRef, useState, type ReactNode} from "react";

import {api, type ArtifactVersion} from "@/api/client";
import {SurfaceState} from "@/arkcase";
import {DesignGallery} from "@/ui/review-ui";

import {workspaceHref} from "../review-routes.ts";
import {
  initialGalleryViewState,
  legacyDesignCatalogPath,
  type GalleryViewState,
} from "./design-gallery.ts";
import type {LayoutDocument} from "./imported-layout.ts";
import {ImportedPages, type SavedLayout} from "./imported-pages.tsx";
import {useImportedLayout} from "./use-imported-layout.ts";
import type {GalleryCrumb} from "./review-toolbar.tsx";
import {usePageDates} from "./use-page-dates.ts";
import {usePreviewIndex} from "./use-preview-index.ts";

export type {LayoutDocument} from "./imported-layout.ts";

/** What the canvas draws for a design version: the gallery, a return control or a notice. */
export interface DesignGalleryCanvas {
  readonly gallery: {readonly content: ReactNode; readonly title: string} | null;
  /** The page menu's Gallery row while this version has a readable gallery. */
  readonly galleryCrumb: GalleryCrumb | null;
  readonly galleryNotice: string | null;
  /** Returns to the gallery while one of this version's exact pages is open. */
  readonly onReturnToGallery: (() => void) | null;
}

const noGallery: DesignGalleryCanvas = {gallery: null, galleryCrumb: null, galleryNotice: null, onReturnToGallery: null};
const loadingStyle = {margin: "auto", maxWidth: 560, padding: 24, width: "100%"};

/**
 * Show a version's native gallery when Review opens a version with a preview index without
 * an explicit path: the Library's design scoped to this artifact at this version. Opening a
 * tile is ordinary exact-page navigation (`onNavigate(path)`); returning navigates to the
 * entry (`onNavigate(null)`). Search, types, grouping, sort, layout, collapsed groups, scroll
 * and the returning tile are kept per exact version, so browser Back and the page menu's
 * Gallery row land where they left.
 */
export function useDesignGalleryCanvas({
  announce,
  artifactId,
  focusMode,
  onNavigate,
  onCopyLayout,
  phone,
  projectId,
  selectedPath,
  version,
}: {
  readonly announce: (message: string) => void;
  readonly artifactId: string | null;
  readonly focusMode: boolean;
  readonly onNavigate: (path: string | null, scenarioId?: string) => void;
  readonly onCopyLayout?: ((layout: LayoutDocument) => void) | undefined;
  readonly phone: boolean;
  readonly projectId: string;
  readonly selectedPath: string | null;
  readonly version: ArtifactVersion | null;
}): DesignGalleryCanvas {
  const index = usePreviewIndex(projectId, artifactId, version);
  const layout = useImportedLayout(projectId, artifactId, version, index);
  const layouts = useRef(new Map<string, SavedLayout>());
  const states = useRef(new Map<string, GalleryViewState>());
  const [, setRevision] = useState(0);
  // The gallery is the version's landing view. An explicit path, including the entry
  // page or a legacy catalog file, is an exact page like any other.
  const onEntry = selectedPath === null;
  // Dates are read as of this version, only while its gallery shows.
  const dates = usePageDates(projectId, artifactId, version,
    onEntry && index.status === "ready" ? index.items.map((item) => item.path) : null);
  if (version === null || artifactId === null || index.status === "absent") return noGallery;
  const versionId = version.version.id;
  if (index.status === "loading") {
    return onEntry
      ? {
        ...noGallery,
        gallery: {
          title: "Design gallery",
          content: (
            <div style={loadingStyle}>
              <SurfaceState
                loadingBody="Reading this version's preview index."
                loadingStyle="spinner"
                loadingTitle="Loading gallery"
                noun="previews"
                phase="loading"
              />
            </div>
          ),
        },
      }
      : noGallery;
  }
  if (index.status === "invalid") {
    const fallback = version.manifest.entryPath === legacyDesignCatalogPath ? "the original catalog" : "the first page";
    return onEntry ? {...noGallery, galleryNotice: `${index.reason} Showing ${fallback}.`} : noGallery;
  }
  const state = states.current.get(versionId) ?? initialGalleryViewState;
  const update = (patch: Partial<GalleryViewState>, render: boolean): void => {
    states.current.set(versionId, {...(states.current.get(versionId) ?? initialGalleryViewState), ...patch});
    if (render) setRevision((revision) => revision + 1);
  };
  const galleryCrumb = {count: index.items.length, onOpen: () => onNavigate(null), shown: onEntry};
  if (!onEntry) return {...noGallery, galleryCrumb, onReturnToGallery: () => onNavigate(null)};
  const media = (path: string | null): string | null => path === null
    ? null
    : api.versionMediaUrl(projectId, artifactId, versionId, path);
  const attachments = new Set(version.manifest.entries.filter((entry) => entry.disposition === "attachment").map((entry) => entry.path));
  const originals = new Set(index.items.flatMap((item) => item.related
    .filter((link) => link.role === "original" || (link.role === undefined && /\.(docx|pptx|xlsx)$/iu.test(link.path)))
    .map((link) => link.path).filter((path) => attachments.has(path))));
  const gallery = (
    <DesignGallery
      collapsed={[...state.collapsed]}
      focusPath={state.focusPath}
      groupBy={state.groupBy}
      hrefFor={(path) => originals.has(path) ? api.versionFileUrl(projectId, artifactId, versionId, path) : workspaceHref({
        artifactId,
        path,
        projectId,
        threadId: null,
        versionId,
        view: focusMode ? "focus" : null,
      })}
      items={index.items.map((item) => ({
        ...dates?.get(item.path),
        description: item.description,
        kind: item.kind,
        path: item.path,
        related: item.related.map((link) => link.role === undefined
          ? {path: link.path, title: link.title}
          : {path: link.path, title: link.title, role: link.role}),
        section: item.section,
        thumbnailUrl: media(item.thumbnailPath),
        title: item.title,
        viewport: item.viewport,
      }))}
      key={versionId}
      now={Date.now()}
      onAnnounce={announce}
      onCollapsedChange={(collapsed) => update({collapsed}, true)}
      onGroupByChange={(groupBy) => update({groupBy}, true)}
      onOpen={(path) => {
        if (originals.has(path)) {
          window.location.assign(api.versionFileUrl(projectId, artifactId, versionId, path));
          return;
        }
        update({focusPath: path}, false);
        onNavigate(path);
      }}
      onQueryChange={(query) => update({query}, true)}
      onScroll={(scrollTop) => update({scrollTop}, false)}
      onSortChange={(sortBy, sortDir) => update({sortBy, sortDir}, true)}
      onTypesChange={(types) => update({types}, true)}
      onViewChange={(view) => update({view}, true)}
      phone={phone}
      query={state.query}
      scrollTop={state.scrollTop}
      sortBy={state.sortBy}
      sortDir={state.sortDir}
      title={index.title}
      types={[...state.types]}
      view={state.view}
    />
  );
  const content = layout.status === "ready"
    ? <ImportedPages key={versionId} document={layout.document} items={index.items} media={media} phone={phone}
        onNavigate={onNavigate} onCopyLayout={onCopyLayout} saved={layouts.current.get(versionId)}
        save={(next) => { layouts.current.set(versionId, next); }}>{gallery}</ImportedPages>
    : layout.status === "invalid"
      ? <><p role="status" style={{margin: "8px 16px"}}>The published layout is unavailable. Showing the gallery.</p>
        <div style={{flex: 1, minHeight: 0}}>{gallery}</div></>
      : layout.status === "loading" ? <p role="status" style={loadingStyle}>Reading published pages…</p> : gallery;
  return {...noGallery, galleryCrumb, gallery: {title: index.title, content}};
}
