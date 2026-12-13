import {useEffect, useRef, useState} from "react";

import {api} from "@/api/client";
import {Alert, Button, DataRef, Eyebrow, SectionHeading, SlideOver, Tag} from "@/arkcase";

import {workspaceHref} from "../review-routes.ts";
import {maximumPreviewIndexBytes, parsePreviewIndex, previewIndexEntry, previewIndexPath} from "../workspace/preview-index.ts";
import type {LibraryRecord, LibraryTarget} from "./design-library.ts";
import {compareOffice, type OfficeComparison} from "./office-comparison.ts";
import {referenceGroups} from "./library-filters.ts";
import {previousItem, previousVersion} from "./library-comparison.ts";

export function reviewHref(target: LibraryTarget): string {
  return workspaceHref({
    artifactId: target.artifactId, path: target.path, projectId: target.projectId,
    threadId: null, versionId: target.versionId, view: null,
  });
}

interface Revision {
  readonly target: LibraryTarget;
  readonly office?: OfficeComparison | null;
  readonly thumbnailUrl: string | null | undefined;
  readonly references: readonly string[];
}

async function compareRevision(item: LibraryRecord): Promise<Revision | {readonly error: string}> {
  const {target} = item;
  const {projectId, artifactId, versionId} = target;
  const versions = await api.versions(projectId, artifactId);
  const base = previousVersion(versions.map((entry) => entry.version), versionId);
  if (base === undefined) return {error: "No earlier version is available for comparison."};
  const {manifest} = await api.version(projectId, artifactId, base.id);
  const entry = previewIndexEntry(manifest);
  if (entry === null || entry.size > maximumPreviewIndexBytes) return {error: "The earlier preview index is unavailable."};
  const text = await api.versionFile(projectId, artifactId, base.id, previewIndexPath);
  const index = parsePreviewIndex(text, manifest.entries);
  if (index.status !== "ready") return {error: "The earlier preview index cannot be read."};
  const earlier = previousItem(index.items, target);
  if (!earlier) return {error: "This item is unavailable in the earlier version."};
  const previous = {
    target: {projectId, artifactId, versionId: base.id, title: earlier.title, path: earlier.path},
    thumbnailUrl: earlier.thumbnailPath === null ? null : api.versionMediaUrl(projectId, artifactId, base.id, earlier.thumbnailPath),
    references: earlier.references ?? [],
  };
  if (item.kind !== earlier.kind || (item.kind !== "spreadsheet" && item.kind !== "presentation")) return previous;
  try {
    const current = await api.version(projectId, artifactId, versionId);
    const limit = 4 * 1024 * 1024;
    if (!manifest.entries.some((file) => file.path === earlier.path && file.size <= limit) ||
      !current.manifest.entries.some((file) => file.path === target.path && file.size <= limit)) {
      return {...previous, office: null};
    }
    const [before, after] = await Promise.all([
      api.versionFile(projectId, artifactId, base.id, earlier.path),
      api.versionFile(projectId, artifactId, versionId, target.path),
    ]);
    return {...previous, office: compareOffice(before, after, item.kind === "spreadsheet")};
  } catch {
    return {...previous, office: null};
  }
}

const groupLabels = {
  adoption: "Component usage", component: "Components", owner: "Owner", requirement: "Requirements",
  status: "Status", system: "Design system", token: "Tokens",
} as const;

function groupLabel(group: string): string {
  const entry = Object.entries(groupLabels).find(([key]) => key === group);
  return entry ? entry[1] : group || "Other";
}

function referenceLabel(reference: string): string {
  const split = reference.indexOf(":");
  return split > 0 ? reference.slice(split + 1) : reference;
}

const stack = {display: "flex", flexDirection: "column", gap: 8, minWidth: 0} as const;
const chips = {display: "flex", gap: 6, flexWrap: "wrap"} as const;

function Snapshot({label, revision}: {readonly label: string; readonly revision: Revision}) {
  const {target} = revision;
  return (
    <section aria-label={label} style={{...stack, overflowWrap: "anywhere"}}>
      <Eyebrow as="h3">{label}</Eyebrow>
      {revision.thumbnailUrl
        ? <img alt={target.title} src={revision.thumbnailUrl}
          style={{display: "block", objectFit: "contain", width: "100%", height: 200, background: "var(--surface-canvas, #eef2f6)", border: "1px solid var(--border-color, #dee2e6)", borderRadius: "var(--radius-md, 5px)"}} />
        : <p style={{margin: 0, color: "var(--text-secondary, #5a6268)"}}>No thumbnail available</p>}
      <DataRef>{target.path}</DataRef>
      <DataRef variant="plain">{target.versionId}</DataRef>
      <div><Button size="sm" variant="outline-primary" href={reviewHref(target)}>Open {label.toLowerCase()}</Button></div>
    </section>
  );
}

/**
 * The Library's details pane. It docks beside the results rather than over them, because
 * its main job, the reference chips, filters the Library the reader keeps looking at.
 */
export function LibraryInspector({item, phone, onClose, onReference, hrefFor}: {
  readonly item: LibraryRecord;
  readonly phone: boolean;
  readonly onClose: () => void;
  readonly onReference: (reference: string) => void;
  readonly hrefFor: (id: string) => string;
}) {
  const [earlier, setEarlier] = useState<Revision | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.current?.querySelector<HTMLElement>("aside button")?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  const compare = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await compareRevision(item);
      if ("error" in result) setMessage(result.error);
      else setEarlier(result);
    } catch {
      setMessage("The earlier version could not be read. Check access and try again.");
    } finally {
      setBusy(false);
    }
  };
  const removed = earlier?.references.filter((value) => !item.references.includes(value)) ?? [];
  return (
    <div ref={root} style={{display: "contents"}} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }}>
      <SlideOver title={item.title} subtitle={item.project + " · " + item.gallery} closeLabel="Close details"
        width={phone ? "100%" : 400} fullscreen={phone} onClose={onClose}>
        <div style={{display: "grid", gridTemplateColumns: earlier ? "repeat(auto-fit, minmax(160px, 1fr))" : "1fr", gap: 12}}>
          {earlier && <Snapshot label="Earlier version" revision={earlier} />}
          <Snapshot label="Selected version" revision={{...item, thumbnailUrl: item.thumbnailUrl}} />
        </div>
        {!earlier && <div>
          <Button variant="outline-secondary" size="sm" icon="bi-arrow-left-right" loading={busy}
            onClick={() => { void compare(); }}>Compare with previous</Button>
        </div>}
        {message && <Alert variant="info">{message}</Alert>}
        {earlier?.office === null && <Alert variant="info">Structured comparison is unavailable for these previews.</Alert>}
        {earlier?.office && <section style={{...stack, overflowWrap: "anywhere"}}>
          <SectionHeading level={3} size="sm" title={item.kind === "spreadsheet" ? "Changed cells and formulas" : "Slide order and titles"}
            subtitle={`Showing ${earlier.office.rows.length} of ${earlier.office.count} changes in the saved previews.`} />
          {earlier.office.rows.map((row) => <div key={row.id}>
            <strong>{row.label}</strong>
            <div>Earlier · {row.before}</div>
            <div>Selected · {row.after}</div>
          </div>)}
        </section>}
        {item.related?.length ? <section style={stack}>
          <SectionHeading level={3} size="sm" title="Related files" />
          {item.related.map((link) => <div key={link.path}>
            <Button variant="link" flush size="sm" href={hrefFor(link.id ?? link.path)}>{link.title}</Button>
          </div>)}
        </section> : null}
        <section style={stack}>
          <SectionHeading level={3} size="sm" title="Design impact and evidence" count={item.references.length || undefined}
            subtitle={item.references.length === 0 ? "No references were supplied for this version."
              : "Select a reference to find every accessible preview that uses it."} />
          {referenceGroups(item.references).map(({group, values}) => <div key={group} style={{...stack, gap: 4}}>
            <Eyebrow as="h4">{groupLabel(group)}</Eyebrow>
            <div style={chips}>
              {values.map((reference) => {
                const added = earlier !== null && !earlier.references.includes(reference);
                return <Tag key={reference} size="sm" title={reference} aria-label={"Show previews using " + reference}
                  {...(added ? {icon: "bi-plus-lg"} : {})} onClick={() => onReference(reference)}>
                  {(added ? "Added · " : "") + referenceLabel(reference)}
                </Tag>;
              })}
            </div>
          </div>)}
          {removed.length > 0 && <div style={{...stack, gap: 4}}>
            <Eyebrow as="h4">Removed since the earlier version</Eyebrow>
            <div style={chips}>{removed.map((value) => <Tag key={value} variant="dashed" title={value}>{value}</Tag>)}</div>
          </div>}
        </section>
      </SlideOver>
    </div>
  );
}
