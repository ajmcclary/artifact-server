import {useEffect, useState} from "react";
import {Alert, Breadcrumb, Button, Input, LinkRow, Modal, PageScaffold, Select, StatusPill} from "@/arkcase";

import type {LibraryTarget} from "../library/design-library.ts";
import {libraryHref, navigateReview} from "../review-routes.ts";
import {addTile, createDraft, createReview, link, sets, type Summary} from "./reviews.ts";
import type {ReviewRevision} from "./contract.ts";
import "./sets.css";

function useSummaries() {
  const [rows, setRows] = useState<Summary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, show] = useState("");
  useEffect(() => {
    let active = true;
    void sets.list().then((items) => {
      if (active) {
        setRows(items);
        setLoaded(true);
      }
      return items;
    }).catch(() => show("Cannot load your review sets."));
    return () => {active = false;};
  }, []);
  return {rows, loaded, error, show};
}

export function Collection() {
  const {rows, loaded, error, show} = useSummaries();
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const saved = await createReview(createDraft("Untitled review"));
      navigateReview(link(saved.id));
    } catch {
      show("Could not create the review. Try again.");
      setBusy(false);
    }
  }
  return <div className="rs rs-collection">
    <PageScaffold title="Review sets" count={rows.length || undefined} maxWidth={960}
      actions={<Button size="sm" icon="bi-plus-lg" loading={busy} onClick={() => void create()}>New review set</Button>}>
      <Breadcrumb items={[{label: "Library", href: libraryHref()}, "Review sets"]} />
      <p className="rs-muted">Arrange exact versions on pages. Publish a revision when you’re ready for readers.</p>
      {error && <Alert variant="danger">{error}</Alert>}
      {loaded && rows.length === 0 && !error && <Alert variant="neutral" live="off" title="No review sets yet">
        Choose “New review set”, or use “Add to page” on any Library preview.</Alert>}
      {rows.length > 0 && <div className="rs-card" role="list" aria-label="Review sets">
        {rows.map((row) => <div role="listitem" key={row.id}>
          <LinkRow href={link(row.id)} icon="bi-collection" title={row.title} chevron
            description={<span className="rs-count">Revision {row.revision}</span>}
            actions={<StatusPill tone={row.frozen ? "success" : "neutral"} label={row.frozen ? "Published" : "Draft"} />} />
        </div>)}
      </div>}
    </PageScaffold>
  </div>;
}

export function AddToReview({target, template, close}: {
  readonly target: LibraryTarget;
  readonly template: boolean;
  readonly close: () => void;
}) {
  const {rows, error, show} = useSummaries();
  const [selected, choose] = useState("");
  const [record, set] = useState<ReviewRevision | null>(null);
  const [name, rename] = useState((template ? "Draft from " : "Review of ") + target.title.slice(0, 170));
  const [pageId, select] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (selected) void sets.read(selected).then((value) => {
      if (active) {
        set(value);
        select(value.draft.defaultPageId);
      }
      return value;
    }).catch(() => show("Review unavailable. Check access and try again."));
    return () => {active = false;};
  }, [selected, show]);
  async function add() {
    const draft = record ? structuredClone(record.draft) : createDraft(name.trim());
    const page = draft.pages.find((entry) => entry.id === (pageId || draft.defaultPageId));
    if (!page) return;
    addTile(page, target, template);
    setBusy(true);
    try {
      const saved = record ? await sets.save(record.id, {
        draft, expectedRevision: record.revision, requestId: crypto.randomUUID(), freeze: false,
      }) : await createReview(draft);
      close();
      navigateReview(link(saved.id, undefined, page.id));
    } catch {
      show("The review changed or is read-only. Reopen it or choose a new set.");
      setBusy(false);
    }
  }
  const blocked = !name.trim() && !record;
  return <Modal title={template ? "Use template" : "Add to page"} subtitle={target.title} icon={template ? "bi-copy" : "bi-collection"}
    size="sm" onClose={close} footerNote={template ? "The original template stays unchanged." : undefined}
    primaryAction={{label: template ? "Create draft" : "Add to page", icon: "bi-plus-lg", onClick: () => void add(),
      disabled: busy || blocked || (!!selected && !record)}}>
    <div className="rs rs-read" style={{gap: 12}}>
      {template ? <p className="rs-muted">This review draft keeps a link to the exact template version.</p>
        : <Select label="Review set" value={selected} options={[{value: "", label: "New private set"},
          ...rows.map((row) => ({value: row.id, label: row.title}))]} onChange={(event) => {
          choose(event.target.value); set(null); select(""); show("");
        }} />}
      {record ? <Select label="Page" value={pageId} options={record.draft.pages.map((page) => ({value: page.id, label: page.title}))}
        onChange={(event) => select(event.target.value)} />
        : <Input label="Review title" value={name} required {...(blocked ? {error: "Name the new review set."} : {})}
          onChange={(event) => rename(event.target.value.slice(0, 200))} />}
      {error && <Alert variant="warning" density="compact">{error}</Alert>}
    </div>
  </Modal>;
}
