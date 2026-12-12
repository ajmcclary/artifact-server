import {useState} from "react";

import {api} from "@/api/client";
import {Alert, Button, Modal} from "@/arkcase";

import {workspaceHref} from "../review-routes.ts";
import {maximumPreviewIndexBytes, parsePreviewIndex, previewIndexEntry, previewIndexPath} from "../workspace/preview-index.ts";
import type {LibraryRecord, LibraryTarget} from "./design-library.ts";
import {compareOffice, type OfficeComparison} from "./office-comparison.ts";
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

function Snapshot({label, revision}: {readonly label: string; readonly revision: Revision}) {
  const {target} = revision;
  return (
    <section style={{minWidth: 0, flex: "1 1 280px", overflowWrap: "anywhere"}}>
      <strong>{label}</strong>
      <div>{target.path}</div>
      <small>{target.versionId}</small>
      {revision.thumbnailUrl
        ? <img alt={target.title} src={revision.thumbnailUrl} style={{display: "block", objectFit: "contain", width: "100%", height: 210, marginBlock: 8}} />
        : <p>No thumbnail available</p>}
      <Button size="sm" variant="outline-primary" href={reviewHref(target)}>Open {label.toLowerCase()}</Button>
    </section>
  );
}

export function LibraryInspector({item, onClose, onReference, hrefFor}: {
  readonly item: LibraryRecord;
  readonly onClose: () => void;
  readonly onReference: (reference: string) => void;
  readonly hrefFor: (id: string) => string;
}) {
  const [earlier, setEarlier] = useState<Revision | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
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
  return (
    <Modal title={item.title} subtitle={item.project + " · " + item.gallery} size="lg" onClose={onClose}
      footer={<Button size="sm" onClick={onClose}>Close</Button>}>
      <div style={{display: "flex", flexWrap: "wrap", gap: 16}}>
        {earlier && <Snapshot label="Earlier version" revision={earlier} />}
        <Snapshot label="Selected version" revision={{...item, thumbnailUrl: item.thumbnailUrl}} />
      </div>
      {!earlier && <Button variant="ghost" size="sm" loading={busy} onClick={() => { void compare(); }}>Compare with previous</Button>}
      {message && <Alert variant="info">{message}</Alert>}
      {earlier?.office === null && <p>Structured comparison is unavailable for these previews.</p>}
      {earlier?.office && <section style={{overflowWrap: "anywhere"}}>
        <h3>{item.kind === "spreadsheet" ? "Changed cells and formulas" : "Slide order and titles"}</h3>
        <p>Showing {earlier.office.rows.length} of {earlier.office.count} changes in the saved previews.</p>
        {earlier.office.rows.map((row) => <div key={row.id} style={{paddingBlock: 6}}>
          <strong>{row.label}</strong>
          <div>Earlier · {row.before}</div>
          <div>Selected · {row.after}</div>
        </div>)}
      </section>}
      {item.related?.length ? <section>
        <h3>Related files</h3>
        {item.related.map((link) => <div key={link.path}>
          <Button variant="link" size="sm" href={hrefFor(link.id ?? link.path)}>{link.title}</Button>
        </div>)}
      </section> : null}
      <h3>Design impact and evidence</h3>
      {item.references.length === 0 ? <p>No references were supplied for this version.</p>
        : <p>Select a reference to find every accessible preview that uses it.</p>}
      <div style={{display: "flex", gap: 6, flexWrap: "wrap"}}>
        {item.references.map((reference) => (
          <Button size="sm" variant="outline-secondary" key={reference} style={{whiteSpace: "normal", overflowWrap: "anywhere"}}
            onClick={() => onReference(reference)}>
            {earlier && !earlier.references.includes(reference) ? "Added · " : ""}{reference}
          </Button>
        ))}
      </div>
      {earlier?.references.filter((value) => !item.references.includes(value)).map((value) =>
        <p key={value} style={{overflowWrap: "anywhere"}}>Removed · {value}</p>)}
    </Modal>
  );
}
