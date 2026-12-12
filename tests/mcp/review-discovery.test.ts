import {randomUUID} from "node:crypto";

import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import {afterEach, beforeEach, expect, test} from "vitest";
import {z} from "zod";

import {issueApiKey, signInAdministrator} from "../support/agent-dispatch.js";
import {
  commitStagedUpload, createStagedUpload, requireSuccessfulUploads, testSiteFile, uploadEveryStagedFile,
} from "../support/publishing.js";
import {
  createTestInstallation, removeTestInstallation, startTestServer,
  type RunningTestServer, type TestInstallation,
} from "../support/runtime-harness.js";

let installation: TestInstallation;
let server: RunningTestServer;
beforeEach(async () => {
  installation = await createTestInstallation();
  server = await startTestServer(installation);
});
afterEach(async () => {
  await server.stop();
  await removeTestInstallation(installation);
});

const protocol = "2026-07-28";
const result = z.object({result: z.object({
  isError: z.boolean().optional(), structuredContent: z.unknown().optional(), content: z.array(z.object({text: z.string()})),
})});

async function call(token: string, name: string, args: Record<string, string | number | boolean>) {
  const response = await fetch(server.baseUrl + "/mcp", {
    method: "POST", headers: {
      Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": protocol, "Mcp-Method": "tools/call", "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: randomUUID(), method: "tools/call",
      params: {name, arguments: args, _meta: {
        [CLIENT_CAPABILITIES_META_KEY]: {}, [CLIENT_INFO_META_KEY]: {name: "review-test", version: "1"},
        [PROTOCOL_VERSION_META_KEY]: protocol,
      }},
    }),
  });
  expect(response.status).toBe(200);
  return result.parse(await response.json()).result;
}

async function prepare() {
  const items = ["document", "template"].map((kind) => ({
    id: kind, kind, title: "Budget " + kind, section: "Plans", path: kind + ".html", description: "",
    viewport: {width: 1200, height: 780}, thumbnail: null, related: [],
    capabilities: ["template"], references: ["component:Search", "slide:Cost drivers", "token:--accent"],
  }));
  const index = {format: "artifact-server.preview-index", version: 3, origin: "producer", title: "Catalog", description: "", cover: null, items};
  const files = [
    ...items.map((item) => testSiteFile("<h1>" + item.title + "</h1>", undefined, item.path)),
    testSiteFile(JSON.stringify(index), "application/json", "artifact-server-previews/index.json"),
  ];
  const upload = await createStagedUpload(server, installation, "document.html", files);
  await requireSuccessfulUploads(uploadEveryStagedFile(installation, upload.body, files));
  const {artifact, version} = (await commitStagedUpload(installation, upload.body, randomUUID(), {
    kind: "new_artifact", name: "Budget", accessSetting: "account_required",
  })).body;
  const source = {artifactId: artifact.id, projectId: artifact.projectId, versionId: version.id, path: "document.html", itemId: "document"};
  const cookies = await signInAdministrator(server, installation);
  const id = randomUUID();
  const response = await fetch(server.baseUrl + "/api/v1/review-sets/" + id, {
    method: "PUT", headers: {
      "Content-Type": "application/json", Cookie: cookies.header, Origin: server.baseUrl,
      "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin", "X-CSRF-Token": cookies.csrf,
    },
    body: JSON.stringify({
      expectedRevision: 0, freeze: true, requestId: randomUUID(), draft: {
        title: "Walkthrough", summary: "private summary", questions: "", reviewer: "private reviewer",
        readers: [], editors: [], defaultPageId: "main", pages: [{
          id: "main", title: "Start", notes: [{id: "note", x: 0, y: 0, w: 120, text: "private note"}],
          placements: [{id: "item", x: 12, y: 14, w: 300, h: 220, source, title: "Costs", decision: "pending", rationale: "private review"}],
        }],
      },
    }),
  });
  expect(response.status).toBe(200);
  return {id, source, cookies};
}

test("DSN-016 DSN-017: MCP finds consumers once, searches locations and returns exact pins without private annotations", async () => {
  const {id, source, cookies} = await prepare();
  const token = await issueApiKey(server, cookies, ["artifact:read"], "Review search");
  const search = await call(token, "library_search", {reference: "component:Search", query: "cost drivers", reusable: true, limit: 1});
  expect(search.structuredContent).toMatchObject({total: 2, nextOffset: 1, matches: [{source, references: expect.arrayContaining(["slide:Cost drivers"])}]});
  expect((await call(token, "library_search", {reference: "component:Missing"})).structuredContent).toMatchObject({total: 0, matches: []});
  const listed = await call(token, "review_set_list", {});
  expect(listed.structuredContent).toMatchObject({sets: [{id, title: "Walkthrough", revision: 1, frozen: true}]});
  const record = await call(token, "review_set_get", {id, revision: 1, pageId: "main"});
  expect(record.structuredContent).toMatchObject({id, placements: [{source, decision: "pending"}]});
  expect(JSON.stringify(record)).not.toContain("private");
});

test("DSN-016 DSN-017: a key without read authority receives no Library or set metadata", async () => {
  const {cookies, id} = await prepare();
  const token = await issueApiKey(server, cookies, ["artifact:create"], "Create only");
  await Promise.all(["library_search", "review_set_list", "review_set_get"].map(async (name) => {
    const response = await call(token, name, name === "review_set_get" ? {id} : {});
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response)).not.toMatch(/Walkthrough|Budget|private|Cost drivers/u);
  }));
});
