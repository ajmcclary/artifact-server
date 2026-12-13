import {useEffect, useRef, useState} from "react";
import {api, ApiError} from "@/api/client";
import {
  Alert, Breadcrumb, Button, DataRef, Disclosure, Input, SearchField, SectionHeading, SegmentedControl, Select,
  SelectableRow, StatusPill, Textarea,
} from "@/arkcase";
import {libraryHref, navigateReview} from "../review-routes.ts";
import {ReviewSetCanvas} from "../workspace/layout-canvas.tsx";
import type {GalleryIndexItem} from "../workspace/preview-index.ts";
import {reviewDraft, type ReviewRevision} from "./contract.ts";
import {createReview, galleryOf, link, newPage, openSource, pageImages, sets, type Draft, type Page, type Tile} from "./reviews.ts";
import {GuestEdition} from "./guest-edition.tsx";
import "./sets.css";

function shift(list: (Page | Tile)[], index: number, delta: number) {
  const next = index + delta;
  if (next < 0 || next >= list.length) return;
  const value = list.splice(index, 1)[0];
  if (value !== undefined) list.splice(next, 0, value);
}

const decisions = [
  {value: "pending", label: "Pending"}, {value: "approved", label: "Approved"},
  {value: "changes", label: "Request changes"}, {value: "deferred", label: "Deferred"},
] as const;

/** The decision as the same soft pill the rest of Review uses. */
export function DecisionPill({decision}: {readonly decision: Tile["decision"]}) {
  const tone = decision === "approved" ? "success" : decision === "changes" ? "danger" : decision === "deferred" ? "neutral" : "warning";
  const label = decision === "changes" ? "Changes requested" : decisions.find((entry) => entry.value === decision)?.label ?? decision;
  return <StatusPill tone={tone} label={label} />;
}

/** What a reader without edit rights sees in place of a field. */
function ReadField({label, value}: {readonly label: string; readonly value: string}) {
  return <div className="rs-read"><strong>{label}</strong><p>{value || "—"}</p></div>;
}

type Tone = "info" | "success" | "warning";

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
  if (!next) return warning ? <Alert variant="warning" density="compact" live="off">{warning}</Alert> : null;
  async function compare(candidate: Tile) {
    try {
      const comparison = await api.comparison(source.projectId, source.artifactId, source.versionId, candidate.source.versionId);
      setReport([comparison.changed.length + " changed", comparison.added.length + " added",
        comparison.renamed.length + " renamed", comparison.removed.length + " removed"].join(" · "));
    } catch {
      warn("Comparison unavailable. The current pin is unchanged.");
    }
  }
  return <Alert variant="info" density="compact" title="New version available">
    <div className="rs-read">
      {warning && <p>{warning}</p>}
      {report && <p>{report}</p>}
      <div className="rs-actions">
        {!report && <Button size="sm" variant="outline-primary" icon="bi-arrow-left-right" onClick={() => void compare(next)}>Compare</Button>}
        {report && <Button size="sm" variant="link" flush iconRight="bi-box-arrow-up-right" href={openSource(next.source)} target="_blank">
          View newer version</Button>}
        {report && replace && <Button size="sm" variant="outline-primary" onClick={() => replace(next)}>Replace and reset decision</Button>}
      </div>
    </div>
  </Alert>;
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
  const [status, setStatus] = useState<{readonly text: string; readonly tone: Tone}>({text: "", tone: "info"});
  const message = (text: string, tone: Tone = "info") => setStatus({text, tone});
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
      message("Check " + parsed.error.issues[0]?.path.join(" › ") + " before saving.", "warning");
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
      message(freeze ? "Revision published. Only authorized readers can open it." : "Draft saved.", "success");
      token.current = crypto.randomUUID();
    } catch (error) {
      setConflict(error instanceof ApiError && error.status === 409);
      message(error instanceof ApiError && error.status === 409
        ? "Someone saved a newer revision. Your edits are still here. Open the latest revision in another tab to reconcile them."
        : "Save failed. Check access, source locations and input limits. Your edits are still here.", "warning");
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
  const copyLink = () => void navigator.clipboard.writeText(new URL(revisionUrl, location.origin).href)
    .then(() => message("Revision link copied.", "success")).catch(() => message("Copy the revision link from History.", "warning"));
  const state = dirty ? {tone: "warning", label: "Unsaved"} as const
    : record.frozen ? {tone: "success", label: "Published"} as const : {tone: "neutral", label: "Draft"} as const;
  const tileTitle = tile ? images.get(tile.id)?.title ?? tile.title : "";
  return <section className="rs rs-editor" aria-label={"Review set " + draft.title}>
    <div className="rs-band">
      <SectionHeading level={1} size="lg" title={draft.title || "Untitled review"}
        eyebrow={<Breadcrumb items={[{label: "Library", href: libraryHref()}, {label: "Review sets", href: link()}, draft.title || "Untitled review"]} />}
        badge={<StatusPill tone={state.tone} label={state.label} />}
        meta={<span className="rs-count">Revision {record.revision}</span>}>
        {writable && <>
          <Button size="sm" variant="ghost" icon="bi-arrow-counterclockwise" disabled={!back.length || saving} onClick={() => travel(true)}>Undo</Button>
          <Button size="sm" variant="ghost" icon="bi-arrow-clockwise" disabled={!forward.length || saving} onClick={() => travel(false)}>Redo</Button>
          <Button size="sm" variant="outline-primary" icon="bi-save" disabled={!editable || !dirty} loading={saving}
            onClick={() => void save(false)}>Save draft</Button>
          {owner && <Button size="sm" icon="bi-send" disabled={!editable || (!dirty && record.frozen)} onClick={() => void save(true)}>Publish review</Button>}
        </>}
        {record.frozen && !dirty && <>
          <Button size="sm" variant="outline-secondary" icon="bi-link-45deg" onClick={copyLink}>Copy link</Button>
          {owner && <Button size="sm" variant="outline-secondary" icon="bi-file-earmark-text" onClick={() => showGuest(true)}>Guest edition</Button>}
        </>}
      </SectionHeading>
      {guest && <GuestEdition record={record} close={() => showGuest(false)} />}
    </div>
    {(status.text || conflict) && <div className="rs-alerts">
      {status.text && <Alert variant={status.tone} density="compact" live="polite" onClose={() => message("")}
        action={<Button size="sm" variant="link" flush iconRight="bi-box-arrow-up-right" href={link(record.id)} target="_blank">Latest revision</Button>}>
        {status.text}</Alert>}
      {conflict && <Alert variant="warning" density="compact" live="off" action={{
        label: "Save edits as a new private set",
        onClick: () => void createReview({...draft, editors: [], readers: []})
          .then((copy) => navigateReview(link(copy.id))).catch(() => message("The copy could not be saved. Your edits are still here.", "warning")),
      }}>Keep your edits by saving them as a copy you own.</Alert>}
    </div>}
    <div className="rs-grid">
      <aside className="rs-pane" aria-label="Pages">
        <SectionHeading level={2} size="sm" title="Pages" count={draft.pages.length} />
        <SearchField aria-label="Find page" placeholder="Find page" value={filter} onChange={search} suggest={false} />
        <div className="rs-rows">
          {draft.pages.filter((entry) => entry.title.toLowerCase().includes(filter.toLowerCase())).map((entry) =>
            <SelectableRow as="button" key={entry.id} selected={entry.id === page.id} onSelect={() => go(entry.id)} padding="8px 10px"
>
              <span className="rs-row">
                {entry.id === draft.defaultPageId && <i className="bi bi-bookmark-check" aria-label="Default page" role="img" />}
                <span className="rs-row-main">{entry.title}</span>
                <span className="rs-count">{entry.placements.length}</span>
              </span>
            </SelectableRow>)}
        </div>
        {editable && <>
          <Button size="sm" variant="outline-primary" icon="bi-plus-lg" onClick={() => edit((next) => {
            const added = newPage("Page " + (next.pages.length + 1));
            next.pages.push(added); search(""); go(added.id);
          })}>Add page</Button>
          <Input label="Page name" value={page.title} onChange={(event) => edit((_next, active) => {active.title = event.target.value;})} />
          <div className="rs-actions">
            <Button size="sm" variant="ghost" icon="bi-arrow-up" disabled={!currentPage} onClick={() => edit((next) => shift(next.pages, currentPage, -1))}>Earlier</Button>
            <Button size="sm" variant="ghost" icon="bi-arrow-down" disabled={currentPage === draft.pages.length - 1}
              onClick={() => edit((next) => shift(next.pages, currentPage, 1))}>Later</Button>
            <Button size="sm" variant="ghost" icon="bi-copy" onClick={() => edit((next, active) => {
              const copy = {...structuredClone(active), id: crypto.randomUUID(), title: active.title + " copy"};
              next.pages.splice(currentPage + 1, 0, copy); go(copy.id);
            })}>Duplicate</Button>
            <Button size="sm" variant="ghost" icon="bi-bookmark-check" disabled={page.id === draft.defaultPageId}
              onClick={() => edit((next) => {next.defaultPageId = page.id;})}>Make default</Button>
          </div>
        </>}
        <Disclosure title="History" meta={record.revision === 1 ? "1 revision" : `${record.revision} revisions`} density="compact" inset={0}>
          <div className="rs-rows">
            <Button size="sm" variant="link" flush href={link(record.id)} target="_blank">Latest</Button>
            {Array.from({length: Math.min(record.revision, 100)}, (_, i) =>
              <Button size="sm" variant="link" flush key={i} target="_blank" href={link(record.id, record.revision - i)}>Revision {record.revision - i}</Button>)}
          </div>
        </Disclosure>
      </aside>
      <main className="rs-stage">
        <div className="rs-toolbar" role="toolbar" aria-label="Page view">
          <SegmentedControl label="Page view" size="sm" value={canvas ? "canvas" : "outline"} onChange={(id) => showCanvas(id === "canvas")}
            options={[{id: "outline", label: "Outline", icon: "bi-list-ul"}, {id: "canvas", label: "Canvas", icon: "bi-grid"}]} />
          <Button size="sm" variant="ghost" icon="bi-chevron-left" disabled={step < 1} onClick={() => walk(step - 1)}>Previous</Button>
          <span className="rs-count" aria-live="polite">{step < 0 ? `${ids.length} placements` : `${step + 1} of ${ids.length}`}</span>
          <Button size="sm" variant="ghost" iconRight="bi-chevron-right" disabled={step + 1 >= ids.length} onClick={() => walk(step + 1)}>Next</Button>
          <span className="rs-spacer" />
          {editable && <>
            <Button size="sm" variant="outline-primary" icon="bi-plus-lg" href={libraryHref()} target="_blank">From Library</Button>
            <Button size="sm" variant="outline-secondary" icon="bi-chat-square-text" onClick={() => edit((_next, active) => {
              const id = crypto.randomUUID();
              active.notes.push({id, text: "Page note", w: 280, x: 0, y: -160 - active.notes.length * 160}); select(id);
            })}>Note on page</Button>
            <Button size="sm" variant="outline-secondary" icon="bi-grid-3x3-gap" onClick={() => edit((_next, active) => {
              active.placements.forEach((item, i) => Object.assign(item, {x: i % 3 * 400, y: Math.floor(i / 3) * 300, w: 360, h: 250}));
            })}>Arrange</Button>
          </>}
        </div>
        {canvas ? <ReviewSetCanvas key={page.id} boards={page.placements.map((item) => ({
          ...item, title: images.get(item.id)?.title ?? item.title, kind: images.get(item.id)?.kind ?? "artboard",
          thumbnailUrl: images.get(item.id)?.thumbnailPath ?? null,
        }))} notes={page.notes} selectedId={selected} onSelect={select} onOpen={open} onMove={editable ? move : undefined} />
          : <div className="rs-list">
            {!page.placements.length && <Alert variant="neutral" live="off" density="compact">
              This page is empty. Use “Add to page” in the Library to place a preview here.</Alert>}
            {page.placements.map((item, i) => {
              const image = images.get(item.id);
              return <SelectableRow as="button" className="rs-card" key={item.id} selected={selected === item.id} onSelect={() => select(item.id)}
                padding="10px 14px">
                <span className="rs-row">
                  <span className="rs-index">{i + 1}</span>
                  {image?.thumbnailPath ? <img className="rs-thumb" src={image.thumbnailPath} alt="" loading="lazy" /> : null}
                  <span className="rs-row-main">
                    <strong>{image?.title ?? item.title}</strong>
                    <span className="rs-muted">{[item.section ?? image?.section, item.source.path].filter(Boolean).join(" · ")}</span>
                  </span>
                  <DecisionPill decision={item.decision} />
                </span>
              </SelectableRow>;
            })}
            {page.notes.map((note) => <SelectableRow as="button" className="rs-card" key={note.id} selected={note.id === selected}
 onSelect={() => select(note.id)} padding="10px 14px">
              <span className="rs-row"><i className="bi bi-chat-square-text" aria-hidden="true" /><span className="rs-row-main">Note · {note.text}</span></span>
            </SelectableRow>)}
          </div>}
      </main>
      <aside className="rs-pane" aria-label="Inspector">
        {selectedNote && (editable
          ? <Textarea label="Note on page" rows={3} value={selectedNote.text} onChange={(event) =>
            edit((_next, active) => {const note = active.notes.find((entry) => entry.id === selected); if (note) note.text = event.target.value;})} />
          : <ReadField label="Note on page" value={selectedNote.text} />)}
        {tile && <>
          <SectionHeading level={2} size="sm" title={tileTitle} badge={<DecisionPill decision={tile.decision} />} />
          <DataRef variant="plain">{tile.source.versionId}</DataRef>
          <div className="rs-actions">
            <Button size="sm" variant="link" flush iconRight="bi-box-arrow-up-right" href={openSource(tile.source)} target="_blank">
              Open and comment on source</Button>
            {tile.template && <Button size="sm" variant="link" flush iconRight="bi-box-arrow-up-right" href={openSource(tile.template)} target="_blank">
              Original template</Button>}
          </div>
          <UpdatePin key={tile.id + tile.source.versionId} tile={tile} replace={editable ? changeTile : null} />
          <Select label="Decision" value={tile.decision} disabled={!editable} options={[...decisions]} onChange={(event) => {
            const decision = decisions.find((entry) => entry.value === event.target.value)?.value;
            if (decision) changeTile({decision});
          }} />
          {editable ? <Textarea label="Rationale" rows={3} value={tile.rationale} onChange={(event) => changeTile({rationale: event.target.value})} />
            : <ReadField label="Rationale" value={tile.rationale} />}
          {editable && <>
            <div className="rs-actions">
              <Button size="sm" variant="ghost" icon="bi-arrow-up" disabled={index < 1} onClick={() => edit((_next, active) => shift(active.placements, index, -1))}>Earlier</Button>
              <Button size="sm" variant="ghost" icon="bi-arrow-down" disabled={index + 1 >= page.placements.length}
                onClick={() => edit((_next, active) => shift(active.placements, index, 1))}>Later</Button>
              <Button size="sm" variant="ghost" danger icon="bi-trash" onClick={() => edit((_next, active) => {active.placements.splice(index, 1); select(null);})}>Remove</Button>
            </div>
            <Input label="Section" value={tile.section ?? ""} onChange={(event) => changeTile({section: event.target.value || undefined})} />
            <Select label="Move to page" value={page.id} options={draft.pages.map((entry) => ({value: entry.id, label: entry.title}))}
              onChange={(event) => edit((next, active) => {
                const other = next.pages.find((entry) => entry.id === event.target.value);
                if (!other) return;
                active.placements.splice(index, 1);
                other.placements.push({...tile, id: crypto.randomUUID()}); go(other.id);
              })} />
            <div className="rs-coords">{(["x", "y", "w", "h"] as const).map((key) =>
              <Input key={key} type="number" size="sm" mono label={key.toUpperCase()} value={String(tile[key])} onChange={(event) =>
                changeTile({[key]: Number(event.target.value)})} />)}</div>
          </>}
        </>}
        <SectionHeading level={2} size="sm" title="Review brief" />
        {(["title", "summary", "reviewer", "questions"] as const).map((key) => {
          const label = (key[0]?.toUpperCase() ?? "") + key.slice(1);
          if (!editable) return <ReadField key={key} label={label} value={draft[key]} />;
          return key === "title" || key === "reviewer"
            ? <Input key={key} label={label} value={draft[key]} onChange={(event) => edit((next) => {next[key] = event.target.value;})} />
            : <Textarea key={key} label={label} rows={3} value={draft[key]} onChange={(event) => edit((next) => {next[key] = event.target.value;})} />;
        })}
        {owner && editable && <Disclosure title="Audience" meta={`${draft.editors.length} editors · ${draft.readers.length} readers`} density="compact" inset={0}>
          <div className="rs-rows" style={{gap: 10}}>
            <p className="rs-muted">Each member needs access to all sources. Readers can open published revisions only.</p>
            {members.length ? members.map((member) => <Select key={member.id} label={member.displayName} size="sm"
              value={draft.editors.includes(member.id) ? "editors" : draft.readers.includes(member.id) ? "readers" : "none"}
              options={[{value: "none", label: "No access"}, {value: "readers", label: "Reader"}, {value: "editors", label: "Editor"}]}
              onChange={(event) => edit((next) => {
                const role = event.target.value;
                next.editors = next.editors.filter((id) => id !== member.id);
                next.readers = next.readers.filter((id) => id !== member.id);
                if (role === "editors" || role === "readers") next[role].push(member.id);
              })} />) : (["editors", "readers"] as const).map((role) => <Textarea key={role} rows={2}
              label={(role === "editors" ? "Editors" : "Readers") + " · member IDs"} value={draft[role].join(",")}
              onChange={(event) => edit((next) => {next[role] = event.target.value.split(",");})}
              onBlur={(event) => edit((next) => {next[role] = people(event.target.value);})} />)}
          </div>
        </Disclosure>}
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
  if (!record) return <section className="rs rs-editor" aria-busy={!error}><div className="rs-alerts">{error
    ? <Alert variant="danger" title="Review unavailable" action={[
      {label: "Retry", onClick: () => location.reload()},
      {label: "Review sets", onClick: () => navigateReview(link()), variant: "link"},
    ]}>This revision or one of its sources is unavailable.</Alert>
    : <Alert variant="neutral" live="polite" density="compact">Loading review…</Alert>}</div></section>;
  return <Editor initial={record} principal={principal} initialPage={query.get("page")} historical={revision !== null} />;
}
