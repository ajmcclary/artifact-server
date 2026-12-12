import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";

import {expect, test} from "vitest";

import {ReviewSetService} from "../../src/application/review-sets.js";
import type {ReviewChange} from "../../src/core/review-sets.js";
import {startAccessRuntime} from "../support/access-runtime.js";

async function setup() {
  const fixture = await startAccessRuntime();
  const editor = await fixture.person("Editor");
  const reader = await fixture.person("Reader");
  const projectId = await fixture.createProject("Review");
  const {artifact, version} = await fixture.publish(fixture.administrator, projectId);
  const source = {artifactId: artifact.id, projectId, versionId: version.id, path: "index.html"};
  const item = {
    id: "first", x: 5, y: 9, w: 400, h: 320, title: "Original", source, decision: "pending", rationale: "",
  } as const;
  const change: ReviewChange = {
    expectedRevision: 0, freeze: false, requestId: randomUUID(),
    draft: {
      title: "Walkthrough", summary: "", reviewer: "", questions: "", readers: [reader.id], editors: [editor.id],
      defaultPageId: "main", pages: [{id: "main", title: "Start", notes: [], placements: [item]}],
    },
  };
  const id = randomUUID();
  const save = (body: ReviewChange, actor = fixture.administrator) => fixture.runtime.runPromise(
    ReviewSetService.use((sets) => sets.save(actor, id, body)));
  const open = (revision: number, actor = reader) => fixture.runtime.runPromise(
    ReviewSetService.use((sets) => sets.read(actor, id, revision)));
  return {...fixture, change, editor, reader, source, save, open};
}

test("DSN-017-B: publishing freezes exact pins, retries replay once and later edits keep history", async () => {
  const f = await setup();
  try {
    const first = await f.save(f.change);
    expect(await f.save(f.change)).toEqual(first);
    await expect(f.open(1)).rejects.toThrow(/unavailable/u);
    const edited = await f.save({...f.change, expectedRevision: 1, requestId: randomUUID()}, f.editor);
    expect(edited.author).toBe(f.editor.id);
    const frozen = await f.save({...f.change, expectedRevision: 2, freeze: true, requestId: randomUUID()});
    await f.publishVersion(f.administrator, f.source.projectId, f.source.artifactId, f.source.versionId);
    await f.save({...f.change, expectedRevision: 3, draft: {...f.change.draft, title: "Next"}, requestId: randomUUID()});
    expect(await f.open(3)).toEqual(frozen);
    expect(await f.open(1, f.editor)).toEqual(first);
  } finally {
    await f.stop();
  }
});

test("DSN-017-F: races, foreign paths, editor escalation and revoked access cannot expose set contents", async () => {
  const f = await setup();
  try {
    const invalid = structuredClone(f.change);
    for (const page of invalid.draft.pages) for (const item of page.placements) item.source.path = "absent.html";
    await expect(f.save(invalid)).rejects.toThrow(/unavailable/u);
    const frozen = {...f.change, freeze: true};
    const results = await Promise.allSettled([f.save(frozen), f.save({...frozen, requestId: randomUUID()})]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(f.save({...frozen, expectedRevision: 1, requestId: randomUUID()}, f.editor)).rejects.toThrow(/unavailable/u);
    expect((await f.open(1)).draft.title).toBe("Walkthrough");
    await f.setProjectAccess(f.source.projectId, "restricted");
    await expect(f.open(1)).rejects.toThrow(/does not exist/u);
    expect(await f.runtime.runPromise(ReviewSetService.use((sets) => sets.list(f.reader)))).toEqual([]);
  } finally {
    await f.stop();
  }
});

test("DSN-017: browser and server use the same revision and draft constraints", async () => {
  const server = await readFile("src/core/review-sets.ts", "utf8");
  const browser = await readFile("apps/web/src/review/sets/contract.ts", "utf8");
  expect(browser.slice(browser.indexOf("import ")).trim()).toBe(server.split("/** Every insertion")[0]?.trim());
});
