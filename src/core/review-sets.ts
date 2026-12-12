import {z} from "zod";

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u);
const person = z.string().max(256).regex(/^[^\p{Cc}\p{Cf}\s]+$/u);
const title = z.string().max(200).regex(/^(?=.*\S)[^\p{Cc}\p{Cf}]+$/u);
const prose = z.string().max(8_192).regex(/^(?:[^\p{Cc}\p{Cf}]|\n)*$/u);
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const size = z.number().min(1).max(100_000);
const position = {id: key, x: coordinate, y: coordinate, w: size};
const pin = z.strictObject({
  artifactId: key, projectId: key, versionId: key, path: z.string().min(1).max(1_024),
  itemId: key.optional(), scenarioId: key.optional(),
});
const placement = z.strictObject({
  ...position, h: size, title, source: pin, section: title.optional(),
  template: pin.optional(), decision: z.enum(["pending", "approved", "changes", "deferred"]),
  rationale: prose,
});
const page = z.strictObject({
  id: key, title,
  placements: z.array(placement).max(2_000),
  notes: z.array(z.strictObject({...position, text: prose})).max(2_000),
});
export const reviewDraft = z.strictObject({
  title, summary: prose, questions: prose, reviewer: prose, defaultPageId: key,
  editors: z.array(person).max(50), readers: z.array(person).max(50),
  pages: z.array(page).min(1).max(256),
}).refine((draft) => {
  const ids = new Set(draft.pages.map((entry) => entry.id));
  let count = 0;
  return ids.size === draft.pages.length && ids.has(draft.defaultPageId) && draft.pages.every((entry) => {
    const items = [...entry.placements, ...entry.notes];
    count += items.length;
    return count <= 4_000 && new Set(items.map((item) => item.id)).size === items.length;
  });
});
export const reviewChange = z.strictObject({
  draft: reviewDraft, expectedRevision: z.number().int().nonnegative(), freeze: z.boolean(), requestId: z.uuid(),
});
export const reviewRevision = z.strictObject({
  id: z.uuid(), owner: person, author: person, createdAt: z.iso.datetime(),
  revision: z.number().int().positive(), frozen: z.boolean(), requestId: z.uuid(), draft: reviewDraft,
});
export type ReviewRevision = z.infer<typeof reviewRevision>;
export type ReviewChange = z.infer<typeof reviewChange>;
export type ReviewPin = z.infer<typeof pin>;

/** Every insertion is an immutable, authored event. Never update a previous revision. */
export interface ReviewSetStore {
  readonly reviewHeads: (principalId: string) => Promise<readonly ReviewRevision[]>;
  readonly reviewAt: (id: string, revision?: number) => Promise<ReviewRevision | null>;
  readonly appendReview: (revision: ReviewRevision) => Promise<boolean>;
}
