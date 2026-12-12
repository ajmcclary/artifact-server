import {useEffect, useRef, useState} from "react";
import {api, ApiError} from "@/api/client";
import {Button} from "@/arkcase";
import {libraryHref, navigateReview} from "../review-routes.ts";
import {ReviewSetCanvas} from "../workspace/layout-canvas.tsx";
import type {GalleryIndexItem} from "../workspace/preview-index.ts";
import {reviewDraft, type ReviewRevision} from "./contract.ts";
import {createReview, galleryOf, link, newPage, openSource, pageImages, sets, type Draft, type Page, type Tile} from "./reviews.ts";
import {GuestEdition} from "./guest-edition.tsx";

function shift(list: (Page | Tile)[], index: number, delta: number) {
  const next = index + delta;
  if (next < 0 || next >= list.length) return;
  const value = list.splice(index, 1)[0];
  if (value !== undefined) list.splice(next, 0, value);
}

function UpdatePin({tile, replace}: {readonly tile: Tile; readonly replace: ((next: Tile) => void) | null}) {
  const [next, setNext] = useState<Tile | null>(null);
  const [report, setReport] = useState("");
  const [warning, warn] = useState("");
  const {source} = tile;
  useEffect(() => {
    let active = true;
    async function check() {
      const {artifact} = await api.artifact(source.projectId, source.artifactId);
      if (artifact.currentVersionId === source.versionId) return;
      const current = {...source, versionId: artifact.currentVersionId};
      const items = await galleryOf(current);
      const match = items.find((candidate) => source.itemId ? candidate.id === source.itemId : candidate.path === source.path);
      if (!active) return;
      if (!match) {
        warn("New version available. No matching item was found.");
        return;
      }
      setNext({...tile, title: match.title, source: {...current, path: match.path}, decision: "pending", rationale: ""});
    }
    void check().catch(() => {if (active) warn("Could not check for newer versions.");});
    return () => {active = false;};
  }, [source, tile]);
  if (!next) return warning ? <p>{warning}</p> : null;
  async function compare(candidate: Tile) {
    try {
      const comparison = await api.comparison(source.projectId, source.artifactId, source.versionId, candidate.source.versionId);
      setReport([comparison.changed.length + " changed", comparison.added.length + " added",
        comparison.renamed.length + " renamed", comparison.removed.length + " removed"].join(" · "));
    } catch {
      warn("Comparison unavailable. The current pin is unchanged.");
    }
  }
  return <div className="rs-notice"><strong>New version available</strong>
    <button onClick={() => void compare(next)}>Compare</button>
    {warning && <p>{warning}</p>}
    {report && <><p>{report}</p><a href={openSource(next.source)} target="_blank" rel="noreferrer">View newer version</a>
      {replace && <button onClick={() => replace(next)}>Replace and reset decision</button>}</>}
  </div>;
}

function people(value: string) {
  return value.split(/[\s,]+/u).filter(Boolean);
}

function Editor({initial, principal, initialPage, historical}: {
  readonly initial: ReviewRevision;
  readonly principal: string;
  readonly initialPage: string | null;
  readonly historical: boolean;
}) {
  const [record, accept] = useState(initial);
  const [draft, setDraft] = useState(record.draft);
  const [back, undo] = useState<Draft[]>([]);
  const [forward, redo] = useState<Draft[]>([]);
  const [pageId, selectPage] = useState(initialPage ?? draft.defaultPageId);
  const [selected, select] = useState<string | null>(() => new URLSearchParams(location.search).get("placement"));
  const [conflict, setConflict] = useState(false);
  const [members, setMembers] = useState<{id: string; displayName: string}[]>([]);
  useEffect(() => {
    if (principal === initial.owner && !historical) {
      void api.members().then((choices) => setMembers(choices.filter((member) =>
        member.status === "active" && member.id !== principal))).catch(() => setMembers([]));
    }
  }, [historical, initial.owner, principal]);
  const [canvas, showCanvas] = useState(false);
  const [filter, search] = useState("");
  const [status, message] = useState("");
  const [saving, wait] = useState(false);
  const [guest, showGuest] = useState(false);
  const [images, setImages] = useState(new Map<string, GalleryIndexItem>());
  const token = useRef(crypto.randomUUID());
  const owner = record.owner === principal;
  const writable = !historical && (owner || record.draft.editors.includes(principal));
  const editable = writable && !saving;
  const dirty = draft !== record.draft;
  const page = draft.pages.find((entry) => entry.id === pageId) ?? draft.pages[0];
  const index = page?.placements.findIndex((item) => item.id === selected) ?? -1;
  const tile = page?.placements[index];
  const pageKey = JSON.stringify(page?.placements.map(({source, id}) => [id, source]));
  useEffect(() => {
    let active = true;
    if (page) void pageImages(page).then((result) => active && setImages(result))
      .catch(() => {if (active) message("Some preview images could not load.");});
    return () => {active = false;};
  }, [pageKey]);
  useEffect(() => {
    function protect(event: BeforeUnloadEvent) {
      if (dirty) event.preventDefault();
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (selected === null) url.searchParams.delete("placement");
    else url.searchParams.set("placement", selected);
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  }, [selected]);
  if (!page) return null;
  function edit(change: (next: Draft, active: Page) => void) {
    if (!editable) return;
    const next = structuredClone(draft);
    const active = next.pages.find((entry) => entry.id === page?.id);
    if (!active) return;
    change(next, active);
    undo([...back.slice(-29), draft]);
    redo([]);
    setDraft(next);
    message("");
    token.current = crypto.randomUUID();
  }
  function changeTile(patch: Partial<Tile>) {
    edit((_draft, active) => {
      const item = active.placements[index];
      if (item) Object.assign(item, patch);
    });
  }
  function go(id: string) {
    selectPage(id); select(null);
    window.history.replaceState(window.history.state, "", link(record.id, historical ? record.revision : undefined, id));
  }
  function move(id: string, x: number, y: number) {
    edit((_draft, active) => {
      const item = [...active.placements, ...active.notes].find((entry) => entry.id === id);
      if (item) {item.x = Math.round(x); item.y = Math.round(y);}
    });
  }
  function open(id: string) {
    const target = page?.placements.find((entry) => entry.id === id);
    if (target) window.open(openSource(target.source), "_blank", "noopener,noreferrer");
  }
  async function save(freeze: boolean) {
    const parsed = reviewDraft.safeParse(draft);
    if (!parsed.success) {
      message("Check " + parsed.error.issues[0]?.path.join(" › ") + " before saving.");
      return;
    }
    wait(true);
    try {
      const saved = await sets.save(record.id, {
        draft: parsed.data, requestId: token.current, freeze, expectedRevision: record.revision,
      });
      setConflict(false);
      accept(saved);
      setDraft(saved.draft);
      undo([]); redo([]);
      message(freeze ? "Revision published. Only authorized readers can open it." : "Draft saved.");
      token.current = crypto.randomUUID();
    } catch (error) {
      setConflict(error instanceof ApiError && error.status === 409);
      message(error instanceof ApiError && error.status === 409
        ? "Someone saved a newer revision. Your edits are still here. Open the latest revision in another tab to reconcile them."
        : "Save failed. Check access, source locations and input limits. Your edits are still here.");
    } finally {
      wait(false);
    }
  }
  const currentPage = draft.pages.indexOf(page);
  const selectedNote = page.notes.find((note) => note.id === selected);
  const revisionUrl = link(record.id, record.revision, page.id) + (selected ? "&placement=" + encodeURIComponent(selected) : "");
  const ids = draft.pages.flatMap((entry) => entry.placements.map((item) => ({page: entry.id, id: item.id})));
  const step = ids.findIndex((item) => item.page === page.id && item.id === selected);
  const walk = (position: number) => {
    const target = ids[position];
    if (target) {go(target.page); select(target.id);}
  };
  function travel(before: boolean) {
    const destination = (before ? back : forward).at(-1);
    if (!destination) return;
    undo(before ? back.slice(0, -1) : [...back, draft]);
    redo(before ? [...forward, draft] : forward.slice(0, -1));
    if (!destination.pages.some((entry) => entry.id === pageId)) go(destination.defaultPageId);
    setDraft(destination);
    token.current = crypto.randomUUID();
  }
  return <section className="rs rs-editor">
    <header>
      <a href={link()}>‹ Review sets</a>
      <strong>{draft.title}</strong><span>{dirty ? "Unsaved" : record.frozen ? "Published" : "Draft"} · r{record.revision}</span>
      {writable && <>
        <button disabled={!back.length || saving} onClick={() => travel(true)}>Undo</button>
        <button disabled={!forward.length || saving} onClick={() => travel(false)}>Redo</button>
        <button disabled={!editable || !dirty} onClick={() => void save(false)}>Save draft</button>
        {owner && <Button disabled={!editable || (!dirty && record.frozen)} onClick={() => void save(true)}>Publish review</Button>}
      </>}
      {record.frozen && !dirty && <>
        <button onClick={() => void navigator.clipboard.writeText(new URL(revisionUrl, location.origin).href)
          .then(() => message("Revision link copied.")).catch(() => message("Copy the revision link from History."))}>Copy link</button>
        {owner && <button onClick={() => showGuest(true)}>Guest edition</button>}
      </>}
      {guest && <GuestEdition record={record} close={() => showGuest(false)} />}
    </header>
    {status && <div className="rs-notice" role="status">{status} <a target="_blank" rel="noreferrer" href={link(record.id)}>Latest revision</a></div>}
    {conflict && <button onClick={() => void createReview({...draft, editors: [], readers: []})
      .then((copy) => navigateReview(link(copy.id))).catch(() => message("The copy could not be saved. Your edits are still here."))}>
      Save edits as a new private set</button>}
    <div className="rs-grid">
      <aside className="rs-fields">
        <h2>Pages</h2>
        <input type="search" aria-label="Find page" placeholder="Find page" value={filter} onChange={(event) => search(event.target.value)} />
        {draft.pages.filter((entry) => entry.title.toLowerCase().includes(filter.toLowerCase())).map((entry) =>
          <button className="rs-row" key={entry.id} aria-pressed={entry.id === page.id} onClick={() => go(entry.id)}>
            {entry.id === draft.defaultPageId ? "★ " : ""}{entry.title}<span>{entry.placements.length}</span></button>)}
        {editable && <>
          <button onClick={() => edit((next) => {const added = newPage("Page " + (next.pages.length + 1));
            next.pages.push(added); search(""); go(added.id);})}>+ Add page</button>
          <label>Page name<input value={page.title} onChange={(event) => edit((_next, active) => {active.title = event.target.value;})} /></label>
          <div className="rs-controls">
            <button disabled={!currentPage} onClick={() => edit((next) => shift(next.pages, currentPage, -1))}>Earlier</button>
            <button disabled={currentPage === draft.pages.length - 1} onClick={() => edit((next) => shift(next.pages, currentPage, 1))}>Later</button>
            <button onClick={() => edit((next, active) => {
              const copy = {...structuredClone(active), id: crypto.randomUUID(), title: active.title + " copy"};
              next.pages.splice(currentPage + 1, 0, copy); go(copy.id);
            })}>Duplicate</button>
            <button onClick={() => edit((next) => {next.defaultPageId = page.id;})}>Make default</button>
          </div>
        </>}
        <details><summary>History</summary>
          <a href={link(record.id)} target="_blank" rel="noreferrer">Latest</a>
          {Array.from({length: Math.min(record.revision, 100)}, (_, i) =>
            <a className="rs-row" key={i} target="_blank" rel="noreferrer" href={link(record.id, record.revision - i)}>Revision {record.revision - i}</a>)}
        </details>
      </aside>
      <main>
        <div className="rs-controls">
          <button aria-pressed={!canvas} onClick={() => showCanvas(false)}>Outline</button>
          <button aria-pressed={canvas} onClick={() => showCanvas(true)}>Canvas</button>
          <button disabled={step < 1} onClick={() => walk(step - 1)}>Previous</button>
          <span>{step + 1} / {ids.length}</span>
          <button disabled={step + 1 >= ids.length} onClick={() => walk(step + 1)}>Next</button>
          {editable && <>
            <a href={libraryHref()} target="_blank" rel="noreferrer">+ From Library</a>
            <button onClick={() => edit((_next, active) => {
              const id = crypto.randomUUID();
              active.notes.push({id, text: "Page note", w: 280, x: 0, y: -160 - active.notes.length * 160}); select(id);
            })}>Note on page</button>
            <button onClick={() => edit((_next, active) => {
              active.placements.forEach((item, i) => Object.assign(item, {x: i % 3 * 400, y: Math.floor(i / 3) * 300, w: 360, h: 250}));
            })}>Arrange</button>
          </>}
        </div>
        {canvas ? <ReviewSetCanvas key={page.id} boards={page.placements.map((item) => ({
          ...item, title: images.get(item.id)?.title ?? item.title, kind: images.get(item.id)?.kind ?? "artboard",
          thumbnailUrl: images.get(item.id)?.thumbnailPath ?? null,
        }))} notes={page.notes} selectedId={selected} onSelect={select} onOpen={open} onMove={editable ? move : undefined} />
          : <div className="rs-list">
            {!page.placements.length && <p>This page is empty. Use “Add to page” in the Library to place a preview here.</p>}
            {page.placements.map((item, i) => {
              const image = images.get(item.id);
              return <button className="rs-row" key={item.id} aria-pressed={selected === item.id} onClick={() => select(item.id)}>
                <span>{i + 1}</span>
                {image?.thumbnailPath && <img src={image.thumbnailPath} alt="" loading="lazy" />}
                <strong>{image?.title ?? item.title}<small>{item.section ?? image?.section} · {item.source.path}</small></strong>
                <span>{item.decision}</span>
              </button>;
            })}
            {page.notes.map((note) => <button key={note.id} className="rs-row" aria-pressed={note.id === selected}
              onClick={() => select(note.id)}>Note · {note.text}</button>)}
          </div>}
      </main>
      <aside className="rs-fields">
        {selectedNote && <label>Note on page<textarea readOnly={!editable} value={selectedNote.text} onChange={(event) =>
          edit((_next, active) => {const note = active.notes.find((entry) => entry.id === selected); if (note) note.text = event.target.value;})} /></label>}
        {tile && <>
          <h2>{images.get(tile.id)?.title ?? tile.title}</h2><small>{tile.source.versionId}</small>
          <a href={openSource(tile.source)} target="_blank" rel="noreferrer">Open and comment on source ↗</a>
          {tile.template && <a href={openSource(tile.template)} target="_blank" rel="noreferrer">Original template ↗</a>}
          <UpdatePin key={tile.id + tile.source.versionId} tile={tile} replace={editable ? changeTile : null} />
          <label>Decision<select value={tile.decision} disabled={!editable} onChange={(event) => {
            const decision = (["pending", "approved", "changes", "deferred"] as const).find((value) => value === event.target.value);
            if (decision) changeTile({decision});
          }}><option value="pending">Pending</option><option value="approved">Approved</option>
            <option value="changes">Request changes</option><option value="deferred">Deferred</option></select></label>
          <label>Rationale<textarea readOnly={!editable} value={tile.rationale} onChange={(event) => changeTile({rationale: event.target.value})} /></label>
          {editable && <>
            <div className="rs-controls">
              <button onClick={() => edit((_next, active) => shift(active.placements, index, -1))}>Earlier</button>
              <button onClick={() => edit((_next, active) => shift(active.placements, index, 1))}>Later</button>
              <button onClick={() => edit((_next, active) => {active.placements.splice(index, 1); select(null);})}>Remove</button>
            </div>
            <label>Section<input value={tile.section ?? ""} onChange={(event) => changeTile({section: event.target.value || undefined})} /></label>
            <label>Move to page<select value={page.id} onChange={(event) => edit((next, active) => {
              const other = next.pages.find((entry) => entry.id === event.target.value);
              if (!other) return;
              active.placements.splice(index, 1);
              other.placements.push({...tile, id: crypto.randomUUID()}); go(other.id);
            })}>{draft.pages.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
            <div className="rs-controls">{(["x", "y", "w", "h"] as const).map((key) =>
              <label key={key}>{key.toUpperCase()}<input type="number" value={tile[key]} onChange={(event) =>
                changeTile({[key]: Number(event.target.value)})} /></label>)}</div>
          </>}
        </>}
        <h2>Review brief</h2>
        {(["title", "summary", "reviewer", "questions"] as const).map((key) => <label key={key}>{key[0]?.toUpperCase() + key.slice(1)}
          <textarea readOnly={!editable} value={draft[key]} onChange={(event) => edit((next) => {next[key] = event.target.value;})} /></label>)}
        {owner && editable && <details><summary>Audience</summary>
          <p>Each member needs access to all sources. Readers can open published revisions only.</p>
          {members.length ? members.map((member) => <label key={member.id}>{member.displayName}
            <select value={draft.editors.includes(member.id) ? "editors" : draft.readers.includes(member.id) ? "readers" : "none"}
              onChange={(event) => edit((next) => {
                const role = event.target.value;
                next.editors = next.editors.filter((id) => id !== member.id);
                next.readers = next.readers.filter((id) => id !== member.id);
                if (role === "editors" || role === "readers") next[role].push(member.id);
              })}><option value="none">No access</option><option value="readers">Reader</option>
              <option value="editors">Editor</option></select>
          </label>) : (["editors", "readers"] as const).map((role) => <label key={role}>{role} · member IDs
            <textarea value={draft[role].join(",")} onChange={(event) => edit((next) => {
              next[role] = event.target.value.split(",");
            })} onBlur={(event) => edit((next) => {next[role] = people(event.target.value);})} /></label>)}
        </details>}
      </aside>
    </div>
  </section>;
}

export function OpenReview({query, principal}: {readonly query: URLSearchParams; readonly principal: string}) {
  const [record, load] = useState<ReviewRevision | null>(null);
  const [error, fail] = useState(false);
  const id = query.get("sets") ?? "";
  const revision = query.get("revision");
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const result = await sets.read(id, revision === null ? undefined : Number(revision));
        if (active) load(result);
      } catch {
        if (active) fail(true);
      }
    }
    void read();
    return () => {active = false;};
  }, [id, revision]);
  if (!record) return <section className="rs rs-collection">{error ? <>
    <p role="alert">This revision or one of its sources is unavailable.</p><a href={link()}>Review sets</a>
    <button onClick={() => location.reload()}>Retry</button></> : "Loading review…"}</section>;
  return <Editor initial={record} principal={principal} initialPage={query.get("page")} historical={revision !== null} />;
}
