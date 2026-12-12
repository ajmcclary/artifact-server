import {z} from "zod";

export const layoutPath = "artifactserver.layout.json";
export const maximumLayoutBytes = 4 * 1024 * 1024;

const stableId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u);
const label = (length: number) => z.string().max(length).regex(/^(?=.*\S)[^\p{Cc}\p{Cf}]+$/u);
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const size = z.number().min(1).max(100_000);
const rect = {id: stableId, w: size, x: coordinate, y: coordinate};
const placement = z.strictObject({
  ...rect,
  h: size,
  path: label(1_024),
  scenarioId: stableId.optional(),
  section: label(120).optional(),
});
const note = z.strictObject({
  ...rect,
  text: z.string().max(8_192).regex(/^(?:[^\p{Cc}\p{Cf}]|\n)*$/u),
});
const page = z.strictObject({
  id: stableId,
  notes: z.array(note).max(2_000),
  placements: z.array(placement).max(2_000),
  title: label(200),
});
const layout = z.strictObject({
  defaultPageId: stableId,
  format: z.literal("artifact-server.layout"),
  pages: z.array(page).min(1).max(256),
  version: z.literal(1),
});
export type LayoutDocument = z.infer<typeof layout>;
export type LayoutPage = z.infer<typeof page>;
export type Placement = z.infer<typeof placement>;

/** Only gallery entries already resolved against this exact version can be opened. */
export function readLayout(text: string, paths: ReadonlySet<string>): LayoutDocument | null {
  if (text.length > maximumLayoutBytes || new TextEncoder().encode(text).length > maximumLayoutBytes) return null;
  try {
    const parsed = layout.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const document = parsed.data;
    const pages = new Set(document.pages.map(({id}) => id));
    if (pages.size !== document.pages.length || !pages.has(document.defaultPageId)) return null;
    let boards = 0;
    let notes = 0;
    for (const entry of document.pages) {
      boards += entry.placements.length;
      notes += entry.notes.length;
      if (boards > 2_000 || notes > 2_000) return null;
      const ids = new Set([...entry.placements, ...entry.notes].map(({id}) => id));
      if (ids.size !== entry.placements.length + entry.notes.length) return null;
      if (entry.placements.some((item) => !paths.has(item.path))) return null;
    }
    return document;
  } catch {
    return null;
  }
}

export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}
export interface Viewport {
  readonly width: number;
  readonly height: number;
}
export interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function noteHeight(text: string, width: number): number {
  const columns = Math.max(1, Math.floor((width - 24) / 8));
  const lines = text.split("\n").reduce((count, line) => count + Math.max(1, Math.ceil(line.length / columns)), 0);
  return Math.min(600, lines * 22 + 32);
}

export function pageBounds(entry: LayoutPage): Rectangle {
  const items = [...entry.placements, ...entry.notes.map((n) => ({...n, h: noteHeight(n.text, n.w)}))];
  if (items.length === 0) return {x: 0, y: 0, w: 1, h: 1};
  const x = Math.min(...items.map((item) => item.x));
  const y = Math.min(...items.map((item) => item.y));
  return {
    x, y,
    w: Math.max(...items.map((item) => item.x + item.w)) - x,
    h: Math.max(...items.map((item) => item.y + item.h)) - y,
  };
}

export function fitBounds(box: Rectangle, viewport: Viewport): Camera {
  const zoom = Math.max(0.00001, Math.min(4, (viewport.width - 48) / box.w, (viewport.height - 48) / box.h));
  return {zoom, x: (viewport.width - box.w * zoom) / 2 - box.x * zoom, y: (viewport.height - box.h * zoom) / 2 - box.y * zoom};
}

export function visible(box: Rectangle, camera: Camera, viewport: Viewport): boolean {
  return camera.x + (box.x + box.w) * camera.zoom >= -32 && camera.x + box.x * camera.zoom <= viewport.width + 32
    && camera.y + (box.y + box.h) * camera.zoom >= -32 && camera.y + box.y * camera.zoom <= viewport.height + 32;
}

export function zoomAt(camera: Camera, factor: number, x: number, y: number): Camera {
  const zoom = Math.max(0.00001, Math.min(8, camera.zoom * factor));
  return {zoom, x: x + (camera.x - x) * zoom / camera.zoom, y: y + (camera.y - y) * zoom / camera.zoom};
}

/** Resolve by page and placement, never by path alone. A path may appear at several scenarios. */
export function selectedPlacement(document: LayoutDocument, pageId: string, placementId: string): Placement | undefined {
  const selected = document.pages.find((candidate) => candidate.id === pageId);
  return selected?.placements.find((candidate) => candidate.id === placementId);
}
