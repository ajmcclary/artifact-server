import {useEffect, useState} from "react";
import {Button, Modal} from "@/arkcase";

import type {LibraryTarget} from "../library/design-library.ts";
import {libraryHref, navigateReview} from "../review-routes.ts";
import {addTile, createDraft, createReview, link, sets, type Summary} from "./reviews.ts";
import type {ReviewRevision} from "./contract.ts";
import "./sets.css";

function useSummaries() {
  const [rows, setRows] = useState<Summary[]>([]);
  const [error, show] = useState("");
  useEffect(() => {
    let active = true;
    void sets.list().then((items) => active && setRows(items)).catch(() => show("Cannot load your review sets."));
    return () => {active = false;};
  }, []);
  return {rows, error, show};
}

export function Collection() {
  const {rows, error, show} = useSummaries();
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
  return <section className="rs rs-collection">
    <a href={libraryHref()}>‹ Library</a>
    <header><h1>Review sets</h1><Button onClick={() => void create()} disabled={busy}>New review set</Button></header>
    <p>Arrange exact versions on pages. Publish a revision when you’re ready for readers.</p>
    {error && <p role="alert">{error}</p>}
    {rows.map((row) => <a key={row.id} className="rs-row" href={link(row.id)}>
      <strong>{row.title}</strong><span>{row.frozen ? "Published" : "Draft"} · Revision {row.revision}</span>
    </a>)}
  </section>;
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
  return <Modal title={template ? "Use template" : "Add to page"} subtitle={target.title} onClose={close}
    footer={<Button disabled={busy || (!name.trim() && !record) || (!!selected && !record)} onClick={() => void add()}>
      {template ? "Create draft" : "Add to page"}</Button>}>
    <div className="rs rs-fields">
      {template ? <p>This review draft keeps a link to the exact template version. The original stays unchanged.</p>
        : <label>Review set<select value={selected} onChange={(event) => {
          choose(event.target.value); set(null); select(""); show("");
        }}><option value="">New private set</option>
          {rows.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>}
      {record ? <label>Page<select value={pageId} onChange={(event) => select(event.target.value)}>
        {record.draft.pages.map((page) => <option key={page.id} value={page.id}>{page.title}</option>)}
      </select></label> : <label>Review title<input value={name} maxLength={200} onChange={(event) => rename(event.target.value)} /></label>}
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>;
}
