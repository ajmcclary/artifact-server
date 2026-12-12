import {z} from "zod";
import {reviewRevision, type ReviewRevision} from "../core/review-sets.js";

export const reviewTable = `CREATE TABLE IF NOT EXISTS review_revisions (
  installation_id TEXT NOT NULL,
  set_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  request_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (installation_id, set_id, revision),
  UNIQUE (installation_id, set_id, request_id)
)`;

// Only the current audience can discover a set. A historical invitation cannot restore access.
const latest = `SELECT r.payload FROM review_revisions r
  WHERE r.installation_id = $1 AND NOT EXISTS (
    SELECT 1 FROM review_revisions newer WHERE newer.installation_id = r.installation_id
      AND newer.set_id = r.set_id AND newer.revision > r.revision
  )`;
export const postgresReviewHeads = latest + " AND r.audience::jsonb ? $2 ORDER BY r.set_id LIMIT 100";
export const sqliteReviewHeads = latest.replace("$1", "?1") + " AND EXISTS (SELECT 1 FROM json_each(r.audience) WHERE value = ?2) ORDER BY r.set_id LIMIT 100";
export const selectReview = `SELECT payload FROM review_revisions WHERE installation_id = $1
  AND set_id = $2 AND ($3 = 0 OR revision = $3) ORDER BY revision DESC LIMIT 1`;
export const insertReview = `INSERT INTO review_revisions
  (installation_id, set_id, revision, request_id, audience, payload)
  VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING revision`;

export function reviewParameters(installationId: string, record: ReviewRevision) {
  const audience = [record.owner, ...record.draft.readers, ...record.draft.editors];
  return [installationId, record.id, record.revision, record.requestId, JSON.stringify(audience), JSON.stringify(record)];
}

export const reviewRows = z.array(z.object({payload: z.string()})).transform((rows) =>
  rows.map((row) => reviewRevision.parse(JSON.parse(row.payload)))
);

export const sqliteSelectReview = selectReview.replaceAll("$", "?");
export const sqliteInsertReview = insertReview.replaceAll("$", "?");
