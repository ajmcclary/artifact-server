import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type JSX, type PointerEvent} from "react";

import {Button, IconButton, Modal, useElementSize} from "@/arkcase";
import {GalleryPlaceholder} from "@/ui/review-ui";

import {
  fitBounds, noteHeight, pageBounds, visible, zoomAt,
  type Camera, type LayoutPage, type Placement,
} from "./imported-layout.ts";
import type {GalleryIndexItem, GalleryKind} from "./preview-index.ts";

interface Position {
  readonly x: number;
  readonly y: number;
}

interface MoveTarget extends Position {
  readonly id: string;
}
const clamp = (value: number): number => Math.min(1_000_000, Math.max(-1_000_000, Math.round(value)));

interface ViewProps {
  readonly onMove?: ((id: string, x: number, y: number) => void) | undefined;
  readonly camera: Camera | null;
  readonly focusId: string | null;
  readonly items: ReadonlyMap<string, Pick<GalleryIndexItem, "title" | "kind" | "thumbnailPath">>;
  readonly media: (path: string | null) => string | null;
  readonly move: (camera: Camera | null) => void;
  readonly open: (id: string) => void;
  readonly page: LayoutPage;
  readonly scroll: (offset: number) => void;
  readonly scrollTop: number;
  readonly select: (id: string) => void;
}

const card = "var(--surface-card, #fff)";
const accent = "var(--bs-primary, #0079a8)";
const border = "1px solid var(--border-color, #dee2e6)";
const label = {color: "var(--text-secondary, #5a6268)", fontSize: "var(--font-size-xs, 12px)"} satisfies CSSProperties;
const flex = {display: "flex", alignItems: "center", gap: 8} satisfies CSSProperties;
const tile = {
  background: card, border, borderRadius: 5, color: "var(--text-body, #212529)", cursor: "pointer",
  font: "inherit", minWidth: 0, overflow: "hidden", padding: 0, textAlign: "left",
} satisfies CSSProperties;

function imageCaption(item: Pick<GalleryIndexItem, "title">, board: Placement): string {
  return [item.title, board.section, board.scenarioId].filter(Boolean).join(" · ");
}

function Picture({item, url, small}: {
  readonly item: Pick<GalleryIndexItem, "kind">;
  readonly url: string | null;
  readonly small: boolean;
}): JSX.Element {
  const [failed, setFailed] = useState(false);
  if (small) return <div style={{background: "var(--surface-tertiary, #e9ecef)", height: "100%"}} />;
  if (url === null || failed) return <GalleryPlaceholder compact kind={item.kind} />;
  return <img alt="" decoding="async" draggable={false} loading="lazy" onError={() => setFailed(true)}
    src={url} style={{display: "block", height: "100%", objectFit: "contain", width: "100%"}} />;
}

function focusPlacement(container: HTMLElement | null, id: string | null): void {
  if (id !== null) container?.querySelector<HTMLButtonElement>(`[data-placement="${CSS.escape(id)}"]`)?.focus({preventScroll: true});
}

export function PageOutline(props: ViewProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) ref.current.scrollTop = props.scrollTop;
    focusPlacement(ref.current, props.focusId);
  }, [props.page.id]);
  return <div ref={ref} style={{flex: 1, minHeight: 0, overflow: "auto", padding: 12}}
    onScroll={(event) => props.scroll(event.currentTarget.scrollTop)}>
    <ol aria-label="Page outline" style={{display: "grid", gap: 8, listStyle: "none", padding: 0, margin: 0}}>
      {props.page.placements.map((board) => {
        const item = props.items.get(board.path);
        if (item === undefined) return null;
        return <li key={board.id}><button type="button" data-placement={board.id} onClick={() => props.open(board.id)}
          style={{...tile, ...flex, width: "100%", padding: 8}}>
          <span style={{position: "relative", width: 96, height: 60, flex: "none"}}>
            <Picture item={item} small={false} url={props.media(item.thumbnailPath)} />
          </span>
          <span style={{minWidth: 0, overflowWrap: "anywhere"}}><strong>{imageCaption(item, board)}</strong><br />
            <span style={label}>{board.path}</span></span>
        </button></li>;
      })}
    </ol>
    {props.page.notes.map((note) => <p key={note.id} style={{whiteSpace: "pre-wrap", overflowWrap: "anywhere"}}>{note.text}</p>)}
  </div>;
}

function pinch(points: Map<number, Position>): number {
  const [a, b] = [...points.values()];
  return a === undefined || b === undefined ? 0 : Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
}

export function PageCanvas(props: ViewProps): JSX.Element {
  const stage = useRef<HTMLDivElement>(null);
  const size = useElementSize(stage);
  const box = useMemo(() => pageBounds(props.page), [props.page]);
  const objects = useMemo(() => new Map([...props.page.placements, ...props.page.notes]
    .map((entry) => [entry.id, entry])), [props.page]);
  const view = props.camera ?? fitBounds(box, size);
  const selected = props.page.placements.find(({id}) => id === props.focusId);
  const pointers = useRef(new Map<number, Position>());
  const dragged = useRef(false);
  const drag = useRef<{readonly board: MoveTarget; readonly origin: Position} | null>(null);
  const [moving, setMoving] = useState<MoveTarget | null>(null);
  const [reading, read] = useState<string | null>(null);
  const opened = props.page.notes.find(({id}) => id === reading);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!restored.current && size.width > 0 && size.height > 0) {
      focusPlacement(stage.current, props.focusId);
      restored.current = true;
    }
  }, [size.width, size.height, props.focusId]);
  useEffect(() => {
    const node = stage.current;
    if (node === null) return undefined;
    const wheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      props.move(zoomAt(view, Math.exp(-event.deltaY / 440), event.clientX - rect.left, event.clientY - rect.top));
    };
    node.addEventListener("wheel", wheel, {passive: false});
    return () => node.removeEventListener("wheel", wheel);
  }, [props.move, view]);
  function down(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    dragged.current = false;
    const id = event.target instanceof Element ? event.target.closest("[data-placement]")?.getAttribute("data-placement") : null;
    const board = objects.get(id ?? "");
    drag.current = props.onMove !== undefined && board !== undefined && pointers.current.size === 0
      ? {board, origin: {x: event.clientX, y: event.clientY}} : null;
    setMoving(null);
    pointers.current.set(event.pointerId, {x: event.clientX, y: event.clientY});
  }
  function pan(event: PointerEvent<HTMLDivElement>): void {
    const points = pointers.current;
    const start = points.get(event.pointerId);
    if (start === undefined || !event.buttons) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragged.current && Math.abs(dx) + Math.abs(dy) < 4) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragged.current = true;
    const distance = pinch(points);
    points.set(event.pointerId, {x: event.clientX, y: event.clientY});
    if (drag.current !== null) {
      const {board, origin} = drag.current;
      setMoving({id: board.id, x: clamp(board.x + (event.clientX - origin.x) / view.zoom),
        y: clamp(board.y + (event.clientY - origin.y) / view.zoom)});
      return;
    }
    props.move(distance > 0 ? zoomAt(view, pinch(points) / distance, size.width / 2, size.height / 2)
      : {...view, x: view.x + dx, y: view.y + dy});
  }
  const release = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.type === "lostpointercapture" && event.target !== event.currentTarget) return;
    if (!pointers.current.delete(event.pointerId)) return;
    if (moving !== null && event.type === "pointerup") {
      props.select(moving.id);
      props.onMove?.(moving.id, moving.x, moving.y);
    }
    drag.current = null;
    setMoving(null);
  };
  const zoomBy = (factor: number): void => props.move(zoomAt(view, factor, size.width / 2, size.height / 2));
  return <>
    <div style={{...flex, flexWrap: "wrap", padding: "4px 12px", background: card}}>
      <IconButton icon="bi-dash-lg" size="sm" ariaLabel="Zoom out" onClick={() => zoomBy(0.8)} />
      <span style={label}>{Number((view.zoom * 100).toPrecision(3))}%</span>
      <IconButton icon="bi-plus-lg" size="sm" ariaLabel="Zoom in" onClick={() => zoomBy(1.25)} />
      <Button size="sm" variant="ghost" onClick={() => props.move(null)}>Fit page</Button>
      <Button size="sm" variant="ghost" disabled={selected === undefined}
        onClick={() => { if (selected !== undefined) props.move(fitBounds(selected, size)); }}>Fit selection</Button>
      {selected !== undefined && <Button size="sm" variant="primary" onClick={() => props.open(selected.id)}>Open in Review</Button>}
    </div>
    <div ref={stage} role="region" aria-label="Page canvas" tabIndex={0}
      style={{position: "relative", minHeight: 0, flex: 1, overflow: "clip", touchAction: "none", cursor: "grab",
        backgroundColor: "var(--surface-canvas, #f1f5f7)", backgroundImage: "radial-gradient(var(--border-color-strong, #ced4da) 1px, transparent 1px)", backgroundSize: "18px 18px"}}
      onPointerDown={down} onPointerMove={pan} onPointerCancel={release} onPointerUp={release} onLostPointerCapture={release}
      onKeyDown={(event) => {
        const offsets = new Map([["ArrowLeft", [80, 0]], ["ArrowRight", [-80, 0]], ["ArrowUp", [0, 80]], ["ArrowDown", [0, -80]]]);
        const delta = offsets.get(event.key);
        if (delta === undefined) return;
        event.preventDefault();
        const id = event.target instanceof Element ? event.target.closest("[data-placement]")?.getAttribute("data-placement") : null;
        const board = objects.get(id ?? "");
        if (props.onMove !== undefined && board !== undefined) {
          const divisor = event.shiftKey ? 2 : 10;
          props.select(board.id);
          props.onMove(board.id, clamp(board.x - (delta[0] ?? 0) / divisor), clamp(board.y - (delta[1] ?? 0) / divisor));
        } else props.move({...view, x: view.x + (delta[0] ?? 0), y: view.y + (delta[1] ?? 0)});
      }}>
      {props.page.placements.map((source) => {
        const board = moving?.id === source.id ? Object.assign({}, source, moving) : source;
        const item = props.items.get(board.path);
        if (item === undefined || !visible(board, view, size)) return null;
        const width = board.w * view.zoom;
        const height = board.h * view.zoom;
        const title = imageCaption(item, board);
        const small = width < 48 || height < 32;
        return <button className="layout-placement" key={board.id} type="button" data-placement={board.id} title={title} aria-label={title}
          aria-pressed={board.id === selected?.id} onClick={(event) => {
            if (event.detail !== 0 && dragged.current) return;
            if (event.detail === 0 || board.id === selected?.id) props.open(board.id);
            else props.select(board.id);
          }}
          style={{...tile, position: "absolute", left: board.x * view.zoom + view.x, top: board.y * view.zoom + view.y,
            width, height, border: selected?.id === board.id ? "2px solid " + accent : border}}>
          <Picture item={item} small={small} url={props.media(item.thumbnailPath)} />
          {width >= 96 && height >= 50 && <span style={{position: "absolute", inset: "auto 0 0", background: card,
            fontSize: "var(--font-size-xs, 12px)", padding: "3px 6px", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis"}}>{title}</span>}
        </button>;
      })}
      {props.page.notes.map((source) => {
        const note = moving?.id === source.id ? Object.assign({}, source, moving) : source;
        const h = noteHeight(note.text, note.w);
        if (!visible({...note, h}, view, size)) return null;
        // Imported title rows can span an entire board bank. Keep their ink at UI scale.
        const heading = note.text.length < 90 && !note.text.includes("\n");
        const width = note.w * view.zoom;
        const style = {...tile, position: "absolute",
          left: note.x * view.zoom + view.x, top: note.y * view.zoom + view.y,
          width, height: Math.max(24, h * view.zoom), padding: heading ? 0 : 8,
          boxSizing: "border-box", overflow: "hidden", textAlign: "left",
          color: heading ? "var(--text-navy, #073652)" : "var(--text-body, #212529)",
          background: heading ? "transparent" : card,
          border: note.id === props.focusId ? "2px solid " + accent : heading ? 0 : border,
          fontSize: heading ? "var(--font-size-sm, 14px)" : "var(--font-size-dense, 13px)",
          fontWeight: heading ? 600 : 400, lineHeight: 1.4} satisfies CSSProperties;
        return <button className="layout-note" type="button" key={note.id} data-placement={note.id} style={style}
          title={note.text} aria-label={`Note · ${note.text}`} aria-pressed={props.onMove ? note.id === props.focusId : undefined}
          onClick={(event) => {
            if (event.detail !== 0 && dragged.current) return;
            if (props.onMove) props.select(note.id);
            else read(note.id);
          }}>
          <span style={{display: "-webkit-box", overflowWrap: "anywhere", WebkitBoxOrient: "vertical",
            WebkitLineClamp: Math.max(1, Math.floor((h * view.zoom - 16) / 19)), overflow: "hidden", whiteSpace: "pre-wrap"}}>
            {note.text}
          </span>
        </button>;
      })}
      {props.page.placements.length > 8 && <svg role="img" aria-label="Page overview" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
        width={112} height={72} style={{position: "absolute", right: 12, bottom: 12, background: card, pointerEvents: "none", border}}>
        {props.page.placements.map((board) => <rect key={board.id} x={board.x} y={board.y} width={board.w} height={board.h}
          fill={board.id === selected?.id ? accent : "var(--border-color-strong, #ced4da)"} />)}
        <rect x={-view.x / view.zoom} y={-view.y / view.zoom} width={size.width / view.zoom} height={size.height / view.zoom}
          stroke={accent} strokeWidth={2} vectorEffect="non-scaling-stroke" fill="none" />
      </svg>}
    </div>
    {opened !== undefined && <Modal title="Page note" subtitle={props.page.title} onClose={() => read(null)} open
      footer={<Button size="sm" variant="outline-primary" onClick={() => read(null)}>Done</Button>}>
      <div style={{whiteSpace: "pre-wrap", overflowWrap: "anywhere"}}>{opened.text}</div>
    </Modal>}
  </>;
}

interface ReviewBoard extends Position {
  readonly id: string;
  readonly w: number;
  readonly h: number;
  readonly title: string;
  readonly kind: GalleryKind;
  readonly thumbnailUrl: string | null;
}

/** The set owner supplies already-authorized items. Placement IDs, not paths, distinguish
 * versions and sources on a mixed page. Omit onMove for an imported or frozen revision. */
export function ReviewSetCanvas({boards, notes, selectedId, onSelect, onOpen, onMove}: {
  readonly notes?: readonly {readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly text: string}[] | undefined;
  readonly boards: readonly ReviewBoard[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onMove?: ((id: string, x: number, y: number) => void) | undefined;
}): JSX.Element {
  const [camera, setCamera] = useState<Camera | null>(null);
  const placements = boards.map(({id, x, y, w, h}) => ({id, path: id, x, y, w, h}));
  const items = new Map(boards.map((board) => [board.id, {
    kind: board.kind, title: board.title, thumbnailPath: board.thumbnailUrl,
  }]));
  return <PageCanvas camera={camera} move={setCamera} focusId={selectedId} items={items} media={(url) => url}
    page={{id: "review", title: "Review set", placements, notes: [...(notes ?? [])]}} select={onSelect}
    open={onOpen} scrollTop={0} scroll={() => undefined} onMove={onMove} />;
}
