# Mixed reviews

Use Library to find current previews across authorized projects. The type menu counts each item once. Search can match producer references such as a requirement, component, system, heading or slide. References are declarations from the publisher. Check the source revision before using one as evidence. Saved filters stay in this browser and are scoped to the signed-in principal. Unresolved counts include open threads on the path through the current version where the caller may read comments.

## Publish a collection

Use a source build that includes the v3 producer contract. The earlier 0.1.4 binary predates it. Check for `artifactserver prepare office --help` and use a group dry run before switching producers. Deploy the new readers first. For older installations, keep publishing version 2 with the original six design kinds, without IDs, capabilities, roles or references. An older client can still open a published HTML entry directly.

A minimal `artifactserver.previews.json` looks like this.

```json
{
  "format": "artifact-server.preview-source",
  "version": 3,
  "title": "Operations",
  "items": [{
    "id": "budget",
    "title": "Quarterly budget",
    "section": "Reports",
    "kind": "spreadsheet",
    "capabilities": ["template", "annotate", "download"],
    "path": "budget/index.html",
    "references": ["owner:Finance", "requirement:FIN-14"],
    "related": [{"role": "original", "title": "Workbook", "path": "budget/original.xlsx"}]
  }]
}
```

Keep IDs stable across renames. The [source schema](schemas/artifact-server.preview-source.v3.schema.json) includes all nine kinds. A declared preview needs an HTML page within this version. An ordinary native upload remains an attachment. Use [Office preparation](../tools/office/README.md) for local extraction and optional companion files. Upload only files approved for the whole audience, including any hidden content in the native originals.

Publish an optional [layout](schemas/artifact-server.layout.v1.schema.json) at `artifactserver.layout.json`. Each page has an ID, title, placements and notes. A placement references a declared preview path and may name a scenario. Coordinates can be negative. The CLI checks all references before staging. A bad layout on a previously published version leaves the gallery available.

## Run a review

1. Choose **Add to page** in Library or copy an imported layout. **Use template** creates a review draft with lineage to the exact source. Edit native source files through their originating tools.
2. Organize the walkthrough using Pages, Canvas and Outline. Use the inspector to change bounds, move an item to another page, set a decision or add rationale. **Note on page** belongs to the arrangement. Open the source to leave an exact-version comment.
3. Save the draft. Unsaved edits and undo history are local to the editor. A conflict keeps the edited copy on screen. Open the latest revision separately and reconcile the drafts before publishing.
4. Owners choose editors and readers by member ID. Editors can change the draft. Only the owner publishes a revision or changes its audience. Readers need a frozen revision and current permission to read every source, including history where applicable. Removing someone from the audience prevents future reads even through older links.
5. **Publish review** freezes the order, notes, decisions and source versions. Copy the link to this revision. Compare a newer source and explicitly replace it in the working copy. Replacement resets the decision. Previous reviews remain pinned.
6. A guest edition is a separate handout composed from explicitly supplied text. Inspect the preview before exporting. Publish the sanitized file privately and use a view-only, expiring, exact-version share link if authorized. Never give a guest the source collection as a shortcut.

## Server contract

Authenticated requests to `/api/v1/review-sets` list up to 100 visible heads. Append the UUID and optional `?revision=N` to read a revision. PUT to a UUID with `{draft, expectedRevision, requestId, freeze}` uses the [strict contract](../src/core/review-sets.ts). Use revision zero for creation and a fresh UUID for each edit. Replay the same request after an interrupted save. A competing revision produces a conflict. Each append records its author, time and source pins. No guest endpoint grants review-set access. The [read-only MCP tools](mcp.md) expose selected metadata to authorized callers.

The additive migration creates `review_revisions` on SQLite 26, Postgres 28 and D1 24. Include it in backups and restores. The previous server refuses newer Postgres schemas, so roll back with a compatible build or a separately authorized recovery plan. Do not downgrade the migration record or discard revisions.
