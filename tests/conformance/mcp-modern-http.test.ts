import {createHash} from "node:crypto";
import {mkdtemp, realpath, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from "../../src/application/authentication.js";
import {
  AuthenticationRequired,
  IdentityRepositoryFailure,
} from "../../src/core/errors.js";
import {
  maximumDeclaredFiles,
  maximumMcpToolInputElements,
} from "../../src/core/publishing-limits.js";

import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

import {publishNew} from "../support/publishing.js";

const protocolVersion = "2026-07-28";
const jsonRpcResultSchema = z.object({
  id: z.union([z.string(), z.number()]),
  jsonrpc: z.literal("2.0"),
  result: z.object({resultType: z.literal("complete")}).loose(),
});
const toolCallResultSchema = z.object({
  id: z.union([z.string(), z.number()]),
  jsonrpc: z.literal("2.0"),
  result: z.object({
    content: z.array(z.object({text: z.string(), type: z.literal("text")})),
    isError: z.boolean().optional(),
    resultType: z.literal("complete"),
    structuredContent: z.unknown(),
  }).loose(),
});
const uploadPlanSchema = z.object({
  authorization: z.object({
    credential: z.literal("included_in_upload_url"),
    scheme: z.literal("none"),
  }),
  method: z.literal("PUT"),
  path: z.string(),
  size: z.number().int().nonnegative(),
  uploadUrl: z.url(),
});
const sourceBindingResultSchema = z.object({
  lastVerifiedAt: z.string(),
  path: z.string(),
  status: z.enum(["in-sync", "modified", "missing", "unreadable"]),
});
const linkedPublicationResultSchema = z.object({
  artifact: z.object({id: z.string(), name: z.string()}).loose(),
  links: z.object({
    artifact: z.url(),
    live: z.url().nullable(),
    review: z.url(),
    version: z.url(),
  }),
  replayed: z.boolean(),
  sourceBinding: sourceBindingResultSchema,
  version: z.object({
    id: z.string(),
    number: z.number().int().positive(),
  }).loose(),
});
const publicationResultSchema = z.object({
  artifact: z.object({
    currentVersionId: z.string(),
    id: z.string(),
    projectId: z.string(),
  }).loose(),
  replayed: z.boolean(),
  version: z.object({id: z.string()}).loose(),
});
const publicationCommitResultSchema = publicationResultSchema.extend({
  links: z.object({artifact: z.url(), review: z.url(), version: z.url()}),
});
const createUploadResultSchema = z.object({
  kind: z.enum(["committed", "upload"]),
  commit: z.object({
    mcpTool: z.literal("artifact_commit_upload"),
    uploadId: z.string(),
  }).optional(),
  expiresAt: z.string().optional(),
  files: z.array(uploadPlanSchema).optional(),
  manifestDigest: z.string().optional(),
  projectId: z.string().optional(),
  publication: publicationCommitResultSchema.optional(),
  resumed: z.boolean().optional(),
  uploadId: z.string().optional(),
});

const uploadPlanResultSchema = createUploadResultSchema.refine(
  (result): result is z.infer<typeof createUploadResultSchema> & {
    kind: "upload";
    files: z.infer<typeof uploadPlanSchema>[];
    uploadId: string;
  } =>
    result.kind === "upload" &&
    result.files !== undefined &&
    result.uploadId !== undefined,
  {message: "Expected an upload plan result."},
);

const committedPublicationResultSchema = createUploadResultSchema.refine(
  (result): result is z.infer<typeof createUploadResultSchema> & {
    kind: "committed";
    publication: z.infer<typeof publicationCommitResultSchema>;
  } =>
    result.kind === "committed" && result.publication !== undefined,
  {message: "Expected a committed publication result."},
);

function requireUploadPlan(result: z.infer<typeof createUploadResultSchema>) {
  return uploadPlanResultSchema.parse(result);
}

function requireCommittedPublication(
  result: z.infer<typeof createUploadResultSchema>,
) {
  return committedPublicationResultSchema.parse(result);
}

describe("modern MCP HTTP", () => {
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

  test("MCP-001-B MCP-001-F MCP-002-B MCP-002-F MCP-003-B MCP-003-F MCP-004-B MCP-004-F MCP-005-B MCP-005-F: modern discovery is authenticated, stateless, and exact", async () => {
    expect.hasAssertions();
    const methodResponses = await Promise.all(
      ["GET", "DELETE"].map((method) =>
        fetch(`${server.baseUrl}/mcp`, {method})
      ),
    );
    for (const response of methodResponses) {
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }

    const missing = await mcpRequest(server, null, "server/discover", {});
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).not.toContain(
      "resource_metadata",
    );
    const invalid = await mcpRequest(server, "invalid-token", "server/discover", {});
    expect(invalid.status).toBe(401);
    const hostileOrigin = await mcpRequest(
      server,
      installation.apiToken,
      "server/discover",
      {},
      {Origin: "https://attacker.example"},
    );
    expect(hostileOrigin.status).toBe(403);

    const discovery = await mcpRequest(
      server,
      installation.apiToken,
      "server/discover",
      {},
    );
    expect(discovery.status).toBe(200);
    expect(discovery.headers.has("mcp-session-id")).toBe(false);
    const discoveryBody = jsonRpcResultSchema.parse(await discovery.json());
    const discoveryResult = z.object({
      cacheScope: z.literal("private"),
      instructions: z.string(),
      supportedVersions: z.array(z.string()),
      ttlMs: z.number().int().nonnegative(),
    }).loose().parse(discoveryBody.result);
    expect(discoveryResult.supportedVersions).toEqual([protocolVersion]);
    expect(discoveryResult.instructions).toContain("artifact_create_upload");
    expect(discoveryResult.instructions).toContain("actual files");
    expect(discoveryResult.instructions).toContain("links.review first");
    expect(discoveryResult.instructions).toContain(
      "artifact_open returns reviewUrl for exact full-screen Review",
    );
    expect(discoveryResult.instructions).toContain(
      "never describe browserUrl as a Review link",
    );
    expect(discoveryResult.instructions).toContain("Do not put content bootstrap URLs");
    expect(discoveryBody.result).not.toHaveProperty("capabilities.subscriptions");

    const listed = await mcpRequest(
      server,
      installation.apiToken,
      "tools/list",
      {},
    );
    const listedBody = jsonRpcResultSchema.parse(await listed.json());
    const tools = z.object({
      tools: z.array(z.object({
        annotations: z.object({
          destructiveHint: z.boolean(),
          idempotentHint: z.boolean(),
          openWorldHint: z.boolean(),
          readOnlyHint: z.boolean(),
        }),
        description: z.string(),
        name: z.string(),
      }).loose()),
    }).loose().parse(listedBody.result).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "artifact_capabilities",
      "project_list",
      "project_create",
      "project_rename",
      "project_archive",
      "project_unarchive",
      "project_git_history_status",
      "project_git_history_estimate",
      "project_set_git_history",
      "artifact_history_clone_token",
      "artifact_list",
      "artifact_get",
      "artifact_manifest_page",
      "artifact_open",
      "artifact_version_list",
      "artifact_version_context",
      "library_search",
      "review_set_list",
      "review_set_get",
      "artifact_diff",
      "artifact_create_upload",
      "artifact_commit_upload",
      "artifact_set_visibility",
      "artifact_share_link_list",
      "artifact_share_link_create",
      "artifact_share_link_revoke",
      "artifact_set_tags",
      "artifact_rename",
      "artifact_restore_version",
      "artifact_delete",
      "artifact_link",
      "artifact_capture",
      "artifact_relink",
      "comment_list",
      "comment_get",
      "comment_create",
      "comment_reply",
      "comment_resolve",
      "comment_update",
      "comment_delete",
      "comment_clear",
      "dispatch_inbox",
    ]);
    expect(tools.some((tool) => tool.name.includes("inline"))).toBe(false);
    expect(tools.find((tool) => tool.name === "artifact_delete")?.annotations)
      .toMatchObject({destructiveHint: true, readOnlyHint: false});

    const capabilities = z.object({
      deployment: z.object({mode: z.literal("local")}),
      publishing: z.object({
        acceptsInlineContent: z.literal(false),
        localPathTool: z.literal(false),
        maximumDeclaredFiles: z.number().int().positive(),
        maximumUploadPlanRequestBytes: z.number().int().positive(),
        workflow: z.array(z.string()).min(1),
      }),
      sharing: z.object({
        modes: z.tuple([
          z.literal("account_required"),
          z.literal("public_link"),
        ]),
      }),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {},
      name: "artifact_capabilities",
    })).structuredContent);
    expect(capabilities.publishing.maximumDeclaredFiles).toBe(10_000);

    const templatesResponse = await mcpRequest(
      server,
      installation.apiToken,
      "resources/templates/list",
      {},
    );
    expect(templatesResponse.status).toBe(200);
    const templatesBody = jsonRpcResultSchema.parse(await templatesResponse.json());
    const templates = z.object({
      resourceTemplates: z.array(z.object({
        name: z.string(),
        uriTemplate: z.string(),
      }).loose()),
    }).loose().parse(templatesBody.result).resourceTemplates;
    expect(templates).toContainEqual(expect.objectContaining({
      name: "artifact-version-manifest",
      uriTemplate:
        "artifact://projects/{projectId}/artifacts/{artifactId}/versions/{versionId}/manifest",
    }));

    const mismatchedName = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {arguments: {}, name: "artifact_capabilities"},
      {"Mcp-Name": "artifact_get"},
    );
    expect(mismatchedName.status).toBe(400);

    const oversized = await fetch(`${server.baseUrl}/mcp`, {
      body: "x".repeat(16 * 1_024 * 1_024 + 1),
      headers: {
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    expect(oversized.status).toBe(413);

    // The MCP SDK reads request bodies with its own limit since 2.1.0. A
    // request just under the advertised upload-plan limit must still be read.
    const nearLimit = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {
        arguments: {
          padding: "x".repeat(
            capabilities.publishing.maximumUploadPlanRequestBytes - 4_096,
          ),
        },
        name: "artifact_capabilities",
      },
      {"Mcp-Name": "artifact_capabilities"},
    );
    expect(nearLimit.status).toBe(200);
    expect(await nearLimit.json()).toMatchObject({jsonrpc: "2.0"});

    const officialClient = new Client(
      {name: "artifact-server-official-client-test", version: "1"},
      {versionNegotiation: {mode: {pin: protocolVersion}}},
    );
    const transport = new StreamableHTTPClientTransport(
      new URL(`${server.baseUrl}/mcp`),
      {authProvider: {token: async () => installation.apiToken}},
    );
    try {
      await officialClient.connect(transport);
      const officialTools = await officialClient.listTools();
      expect(officialTools.tools.map(({name}) => name)).toEqual(
        tools.map(({name}) => name),
      );
      const officialCapabilities = await officialClient.callTool({
        arguments: {},
        name: "artifact_capabilities",
      });
      expect(officialCapabilities.isError).not.toBe(true);
      expect(officialCapabilities.structuredContent).toMatchObject({
        deployment: {mode: "local"},
        publishing: {acceptsInlineContent: false},
      });
    } finally {
      await officialClient.close();
    }

    const legacy = await fetch(`${server.baseUrl}/mcp`, {
      body: JSON.stringify({
        id: 99,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: {name: "legacy-probe", version: "1"},
          protocolVersion: "2025-06-18",
        },
      }),
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    expect(legacy.status).toBe(200);
    expect(legacy.headers.has("mcp-session-id")).toBe(false);
    expect(legacy.headers.get("content-type")).toContain("text/event-stream");
    const legacyData = (await legacy.text())
      .split(/\r?\n/u)
      .find((line) => line.startsWith("data: "));
    if (legacyData === undefined) {
      throw new Error("The legacy initialization response had no SSE data event.");
    }
    expect(JSON.parse(legacyData.slice("data: ".length))).toMatchObject({
      id: 99,
      jsonrpc: "2.0",
      result: {
        capabilities: {resources: {}, tools: {}},
        protocolVersion: "2025-06-18",
        serverInfo: {name: "artifact-server"},
      },
    });

    const legacyClient = new Client(
      {name: "artifact-server-codex-era-test", version: "1"},
      {versionNegotiation: {mode: "legacy"}},
    );
    const legacyTransport = new StreamableHTTPClientTransport(
      new URL(`${server.baseUrl}/mcp`),
      {authProvider: {token: async () => installation.apiToken}},
    );
    try {
      await legacyClient.connect(legacyTransport);
      const legacyCapabilities = await legacyClient.callTool({
        arguments: {},
        name: "artifact_capabilities",
      });
      expect(legacyCapabilities.isError).not.toBe(true);
      expect(legacyCapabilities.structuredContent).toMatchObject({
        deployment: {mode: "local"},
        publishing: {acceptsInlineContent: false},
      });
    } finally {
      await legacyClient.close();
    }

    const listen = await mcpRequest(
      server,
      installation.apiToken,
      "subscriptions/listen",
      {notifications: {toolsListChanged: true}},
    );
    expect(listen.status).toBe(200);
    expect(listen.headers.get("content-type")).toContain("application/json");
    const listenBody = z.object({
      error: z.object({code: z.literal(-32_603), message: z.string()}),
      id: z.union([z.string(), z.number()]),
      jsonrpc: z.literal("2.0"),
    }).parse(await listen.json());
    expect(listenBody.error.message).toContain("Subscription limit");
  });

  test("MCP-027-B MCP-027-F: a full upload plan is accepted while an input with too many elements is refused before validation", async () => {
    server = await startTestServer(installation);
    const fullPlan = {
      entryPath: "page-0.html",
      files: Array.from({length: maximumDeclaredFiles}, (_, index) => ({
        mediaType: "text/html",
        path: `page-${index}.html`,
        sha256: index.toString(16).padStart(64, "0"),
        size: 1,
      })),
      idempotencyKey: "mcp-element-limit",
      projectId: "prj_default",
      routingMode: "static",
    };
    const accepted = await callTool(server, installation.apiToken, {
      arguments: fullPlan,
      name: "artifact_create_upload",
    });
    expect(accepted.isError).not.toBe(true);
    expect(accepted.structuredContent).toMatchObject({kind: "upload"});

    // Under a megabyte on the wire, but far more elements than any tool takes.
    // The declared-file schema would report every one of them if it ran.
    const refused = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {
        arguments: {...fullPlan, files: Array.from({length: 200_000}, () => 0)},
        name: "artifact_create_upload",
      },
      {"Mcp-Name": "artifact_create_upload"},
    );
    expect(refused.status).toBe(200);
    const refusal = await refused.text();
    expect(JSON.parse(refusal)).toMatchObject({result: {isError: true}});
    expect(refusal).toContain(String(maximumMcpToolInputElements));
    expect(refusal.length).toBeLessThan(1_000);

    const afterwards = await callTool(server, installation.apiToken, {
      arguments: {},
      name: "artifact_capabilities",
    });
    expect(afterwards.isError).not.toBe(true);
  });

  test("PUB-014-B PUB-014-F: upload URL writes declared bytes without a bearer and keeps commit private", async () => {
    expect.hasAssertions();
    const bytes = new TextEncoder().encode("gateway upload proof\n");
    const declaredFile = {
      mediaType: "text/plain",
      path: "gateway.txt",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
    };
    const uploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: declaredFile.path, files: [declaredFile]},
      name: "artifact_create_upload",
    });
    const upload = requireUploadPlan(createUploadResultSchema.parse(uploadResult.structuredContent));
    const filePlan = upload.files[0];
    if (filePlan === undefined) throw new Error("The MCP upload plan has no file.");
    expect(filePlan.authorization).toEqual({
      credential: "included_in_upload_url",
      scheme: "none",
    });
    const planned = new URL(filePlan.uploadUrl);
    expect(planned.searchParams.get("owner")).not.toBeNull();

    const withoutOwner = new URL(planned);
    withoutOwner.searchParams.delete("owner");
    expect((await fetch(withoutOwner, {body: bytes, method: "PUT"})).status)
      .toBe(400);

    const foreignOwner = new URL(planned);
    foreignOwner.searchParams.set("owner", "member_someone-else");
    const ownerFailure = await fetch(foreignOwner, {body: bytes, method: "PUT"});
    expect(ownerFailure.status).toBe(404);
    const ownerError = await ownerFailure.json();

    const unknownToken = new URL(planned);
    unknownToken.pathname = unknownToken.pathname.replace(
      /[^/]+$/u,
      "0123456789abcdef0123456789abcdef0123",
    );
    const tokenFailure = await fetch(unknownToken, {body: bytes, method: "PUT"});
    expect(tokenFailure.status).toBe(404);
    expect(await tokenFailure.json()).toEqual(ownerError);

    const wrongBytes = await fetch(filePlan.uploadUrl, {
      body: new TextEncoder().encode("other bytes\n"),
      method: filePlan.method,
    });
    expect(wrongBytes.status).toBe(422);
    const afterRejectedBytes = await callTool(server, installation.apiToken, {
      arguments: {
        idempotencyKey: "gateway-upload-proof-rejected",
        target: {kind: "new_artifact", name: "Gateway upload proof"},
        uploadId: upload.uploadId,
      },
      name: "artifact_commit_upload",
    });
    expect(afterRejectedBytes.isError).toBe(true);
    expect(afterRejectedBytes.content[0]?.text).toContain("verified");

    // A gateway client carries a key this server cannot read.
    const strayCredential = await fetch(filePlan.uploadUrl, {
      body: bytes,
      headers: {Authorization: "Bearer sk-some-other-gateway-key"},
      method: filePlan.method,
    });
    expect(strayCredential.status).toBe(200);

    const repeated = await fetch(filePlan.uploadUrl, {
      body: bytes,
      method: filePlan.method,
    });
    expect(repeated.status).toBe(200);

    const commitUrl = new URL(
      `/api/v1/uploads/${upload.uploadId}/commit?projectId=prj_default`,
      filePlan.uploadUrl,
    );
    const anonymousCommit = await fetch(commitUrl, {
      body: JSON.stringify({
        target: {kind: "new_artifact", name: "Gateway upload proof"},
      }),
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "gateway-upload-proof-0001",
      },
      method: "POST",
    });
    expect(anonymousCommit.status).toBe(401);

    const commitResult = await callTool(server, installation.apiToken, {
      arguments: {
        idempotencyKey: "gateway-upload-proof-0001",
        target: {kind: "new_artifact", name: "Gateway upload proof"},
        uploadId: upload.uploadId,
      },
      name: "artifact_commit_upload",
    });
    const committed = publicationCommitResultSchema.parse(
      commitResult.structuredContent,
    );
    expect(committed.replayed).toBe(false);
  });

  test("MCP-006-B MCP-006-F MCP-007-B MCP-007-F MCP-008-B MCP-008-F MCP-015-B MCP-015-F PUB-013-B PUB-013-F: every advertised artifact operation runs over real files and shared policy", async () => {
    expect.hasAssertions();
    const bytes = new TextEncoder().encode("MCP file publication proof\n");
    const declaredFile = {
      mediaType: "text/plain",
      path: "proof.txt",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
    };
    const uploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: declaredFile.path, files: [declaredFile]},
      name: "artifact_create_upload",
    });
    expect(uploadResult.isError).not.toBe(true);
    const upload = requireUploadPlan(createUploadResultSchema.parse(uploadResult.structuredContent));
    const filePlan = upload.files[0];
    if (filePlan === undefined) throw new Error("The MCP upload plan has no file.");

    const uploaded = await fetch(filePlan.uploadUrl, {
      body: bytes,
      headers: {Authorization: `Bearer ${installation.apiToken}`},
      method: filePlan.method,
    });
    expect(uploaded.status).toBe(200);

    const commitArguments = {
      idempotencyKey: "mcp-file-publication-proof-001",
      target: {
        accessSetting: "account_required",
        kind: "new_artifact",
        name: "MCP publication proof",
        tags: ["MCP", "Proof"],
      },
      uploadId: upload.uploadId,
    };
    const commitResult = await callTool(server, installation.apiToken, {
      arguments: commitArguments,
      name: "artifact_commit_upload",
    });
    const committed = publicationCommitResultSchema.parse(commitResult.structuredContent);
    expect(committed.replayed).toBe(false);
    expect(commitResult.content[0]?.text).toBe([
      "Published \"MCP publication proof\".",
      `Review and comment: ${committed.links.review}`,
      `Raw artifact: ${committed.links.version}`,
    ].join("\n"));
    expect(Object.fromEntries(new URL(committed.links.review).searchParams)).toEqual({
      artifact: committed.artifact.id,
      project: "prj_default",
      version: committed.version.id,
      view: "focus",
    });
    expect(committed.links.review).not.toContain("__artifact_bootstrap=");
    const replay = publicationCommitResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: commitArguments,
        name: "artifact_commit_upload",
      })).structuredContent,
    );
    expect(replay.replayed).toBe(true);
    expect(replay.version.id).toBe(committed.version.id);

    const detailsResult = await callTool(server, installation.apiToken, {
      arguments: {artifactId: committed.artifact.id},
      name: "artifact_get",
    });
    const details = z.object({
      artifact: z.object({
        currentVersionId: z.string(),
        id: z.string(),
        tags: z.array(z.string()),
      }).loose(),
      current: z.object({
        links: z.object({
          review: z.url(),
          version: z.url(),
        }),
        manifest: z.object({
          entries: z.array(z.object({path: z.string(), sha256: z.string()}).loose()),
          entryPath: z.string(),
        }).loose(),
      }).loose(),
    }).parse(detailsResult.structuredContent);
    expect(details.artifact.currentVersionId).toBe(committed.version.id);
    expect(details.artifact.tags).toEqual(["mcp", "proof"]);
    expect(details.current.manifest.entryPath).toBe("proof.txt");
    expect(details.current.manifest.entries).toContainEqual(
      expect.objectContaining({path: "proof.txt", sha256: declaredFile.sha256}),
    );
    expectExactReviewUrl(details.current.links.review, {
      artifactId: committed.artifact.id,
      projectId: committed.artifact.projectId,
      versionId: committed.version.id,
    });

    const listedResult = await callTool(server, installation.apiToken, {
      arguments: {cursor: null, limit: 10, tag: "mcp"},
      name: "artifact_list",
    });
    const listed = z.object({
      artifacts: z.array(z.object({id: z.string()}).loose()),
    }).parse(listedResult.structuredContent);
    expect(listed.artifacts.map((artifact) => artifact.id)).toEqual([
      committed.artifact.id,
    ]);

    const openedResult = await callTool(server, installation.apiToken, {
      arguments: {artifactId: committed.artifact.id, versionId: null},
      name: "artifact_open",
    });
    const opened = z.object({
      artifactId: z.string(),
      browserUrl: z.url(),
      exactVersion: z.boolean(),
      reviewUrl: z.url(),
      versionId: z.string(),
    }).parse(openedResult.structuredContent);
    expect(opened.artifactId).toBe(committed.artifact.id);
    expect(opened.versionId).toBe(committed.version.id);
    expect(opened.exactVersion).toBe(false);
    expect(opened.browserUrl).toContain("__artifact_bootstrap=");
    expectExactReviewUrl(opened.reviewUrl, {
      artifactId: committed.artifact.id,
      projectId: committed.artifact.projectId,
      versionId: committed.version.id,
    });

    const resourceUri = `artifact://projects/${committed.artifact.projectId}/artifacts/${committed.artifact.id}/versions/${committed.version.id}/manifest`;
    const resourceResponse = await mcpRequest(
      server,
      installation.apiToken,
      "resources/read",
      {uri: resourceUri},
      {"Mcp-Name": resourceUri},
    );
    expect(resourceResponse.status).toBe(200);
    const resourceBody = jsonRpcResultSchema.parse(await resourceResponse.json());
    const resource = z.object({
      contents: z.array(z.object({
        mimeType: z.literal("application/json"),
        text: z.string(),
        uri: z.literal(resourceUri),
      })).length(1),
    }).loose().parse(resourceBody.result).contents[0];
    if (resource === undefined) throw new Error("The manifest resource was empty.");
    expect(JSON.parse(resource.text)).toMatchObject({
      artifactId: committed.artifact.id,
      versionId: committed.version.id,
    });

    const updatedBytes = new TextEncoder().encode("MCP file publication proof, updated\n");
    const indexBytes = new TextEncoder().encode(
      "<!doctype html><title>MCP complete site</title><script src=assets/data.bin></script>",
    );
    const assetBytes = Buffer.alloc(1_100_000, 0x61);
    assetBytes.write("This complete site includes a large actual asset.\n");
    const updatedDeclaredFiles = [
      declaredMcpFile("assets/data.bin", "application/octet-stream", assetBytes),
      declaredMcpFile("index.html", "text/html", indexBytes),
      declaredMcpFile("proof.txt", "text/plain", updatedBytes),
    ];
    const updatedUploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: "index.html", files: updatedDeclaredFiles},
      name: "artifact_create_upload",
    });
    const updatedUpload = requireUploadPlan(createUploadResultSchema.parse(
      updatedUploadResult.structuredContent,
    ));
    await uploadMcpFiles(
      updatedUpload,
      installation.apiToken,
      new Map([
        ["assets/data.bin", assetBytes],
        ["index.html", indexBytes],
        ["proof.txt", updatedBytes],
      ]),
    );
    const updated = publicationCommitResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          idempotencyKey: "mcp-file-publication-proof-002",
          target: {
            artifactId: committed.artifact.id,
            expectedCurrentVersionId: committed.version.id,
            kind: "new_version",
          },
          uploadId: updatedUpload.uploadId,
        },
        name: "artifact_commit_upload",
      })).structuredContent,
    );
    expect(updated.version.id).not.toBe(committed.version.id);

    const openedHistorical = z.object({
      artifactId: z.string(),
      browserUrl: z.url(),
      exactVersion: z.literal(true),
      reviewUrl: z.url(),
      versionId: z.string(),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {
        artifactId: committed.artifact.id,
        versionId: committed.version.id,
      },
      name: "artifact_open",
    })).structuredContent);
    expect(openedHistorical.artifactId).toBe(committed.artifact.id);
    expect(openedHistorical.versionId).toBe(committed.version.id);
    expect(openedHistorical.browserUrl).toContain("__artifact_bootstrap=");
    expectExactReviewUrl(openedHistorical.reviewUrl, {
      artifactId: committed.artifact.id,
      projectId: committed.artifact.projectId,
      versionId: committed.version.id,
    });

    const versions = z.object({
      artifactId: z.string(),
      versions: z.array(z.object({
        contentUrl: z.url(),
        id: z.string(),
        number: z.number().int().positive(),
      }).loose()).length(2),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {artifactId: committed.artifact.id},
      name: "artifact_version_list",
    })).structuredContent);
    expect(versions.versions.map((version) => version.id)).toEqual([
      updated.version.id,
      committed.version.id,
    ]);

    const difference = z.object({
      added: z.array(z.object({path: z.string()}).loose()),
      changed: z.array(z.object({
        after: z.object({path: z.string()}).loose(),
        detail: z.object({kind: z.string()}).loose(),
      }).loose()),
      from: z.object({id: z.string()}).loose(),
      to: z.object({id: z.string()}).loose(),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {
        artifactId: committed.artifact.id,
        fromVersionId: committed.version.id,
        toVersionId: updated.version.id,
      },
      name: "artifact_diff",
    })).structuredContent);
    expect(difference.added).toContainEqual(
      expect.objectContaining({path: "assets/data.bin"}),
    );
    expect(difference.changed).toContainEqual(expect.objectContaining({
      after: expect.objectContaining({path: "proof.txt"}),
      detail: expect.objectContaining({kind: "text"}),
    }));

    const tagged = publicationResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: committed.artifact.id,
          expectedCurrentVersionId: updated.version.id,
          idempotencyKey: "mcp-set-tags-proof-001",
          tags: ["updated", "MCP"],
        },
        name: "artifact_set_tags",
      })).structuredContent,
    );
    expect(tagged.artifact.currentVersionId).toBe(updated.version.id);

    const staleVisibility = await callTool(server, installation.apiToken, {
      arguments: {
        accessSetting: "public_link",
        artifactId: committed.artifact.id,
        expectedCurrentVersionId: committed.version.id,
        idempotencyKey: "mcp-stale-visibility-001",
      },
      name: "artifact_set_visibility",
    });
    expect(staleVisibility.isError).toBe(true);
    expect(staleVisibility.content[0]?.text).toContain("ARTIFACT_MUTATION_CONFLICT");

    const visible = publicationResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          accessSetting: "public_link",
          artifactId: committed.artifact.id,
          expectedCurrentVersionId: updated.version.id,
          idempotencyKey: "mcp-set-visibility-proof-001",
        },
        name: "artifact_set_visibility",
      })).structuredContent,
    );
    expect(visible.artifact.currentVersionId).toBe(updated.version.id);

    const restored = publicationResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: committed.artifact.id,
          expectedCurrentVersionId: updated.version.id,
          idempotencyKey: "mcp-restore-version-proof-001",
          versionId: committed.version.id,
        },
        name: "artifact_restore_version",
      })).structuredContent,
    );
    expect(restored.artifact.currentVersionId).toBe(committed.version.id);

    const deleted = z.object({
      artifact: z.object({deletedAt: z.string(), id: z.string()}).loose(),
      replayed: z.boolean(),
      retainedVersionCount: z.number().int().positive(),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {
        artifactId: committed.artifact.id,
        expectedCurrentVersionId: committed.version.id,
        idempotencyKey: "mcp-delete-artifact-proof-001",
      },
      name: "artifact_delete",
    })).structuredContent);
    expect(deleted.artifact.id).toBe(committed.artifact.id);
    expect(deleted.retainedVersionCount).toBe(2);

    const missingArtifact = await callTool(server, installation.apiToken, {
      arguments: {artifactId: "artifact-that-does-not-exist"},
      name: "artifact_get",
    });
    expect(missingArtifact.isError).toBe(true);
    expect(missingArtifact.content[0]?.text).toContain("ARTIFACT_NOT_FOUND");
  });

  test("MCP manages projects and refuses ambiguous artifact scope", async () => {
    const initial = await callTool(server, installation.apiToken, {
      arguments: {},
      name: "project_list",
    });
    expect(initial.structuredContent).toMatchObject({
      projects: [expect.objectContaining({id: "prj_default", name: "Default"})],
    });

    const created = await callTool(server, installation.apiToken, {
      arguments: {name: "MCP project"},
      name: "project_create",
    });
    const project = z.object({
      project: z.object({id: z.string(), name: z.literal("MCP project")}),
    }).parse(created.structuredContent).project;

    const ambiguous = await callTool(server, installation.apiToken, {
      arguments: {cursor: null, limit: 10, projectId: null, tag: null},
      name: "artifact_list",
    });
    expect(ambiguous).toMatchObject({
      isError: true,
      structuredContent: {
        error: {code: "PROJECT_SELECTION_REQUIRED"},
      },
    });

    const renamed = await callTool(server, installation.apiToken, {
      arguments: {name: "Renamed MCP project", projectId: project.id},
      name: "project_rename",
    });
    expect(renamed.structuredContent).toMatchObject({
      project: {id: project.id, name: "Renamed MCP project"},
    });
    const archived = await callTool(server, installation.apiToken, {
      arguments: {projectId: project.id},
      name: "project_archive",
    });
    expect(archived.structuredContent).toMatchObject({
      project: {archivedAt: expect.any(String), id: project.id},
    });
    const unarchived = await callTool(server, installation.apiToken, {
      arguments: {projectId: project.id},
      name: "project_unarchive",
    });
    expect(unarchived.structuredContent).toMatchObject({
      project: {archivedAt: null, id: project.id},
    });
  });

  test("external credentials use the same installation and capability policy as HTTP", async () => {
    expect.hasAssertions();
    const readToken = "mcp-read-only-external-token";
    const foreignToken = "mcp-foreign-installation-token";
    const externalBearerVerifier: BearerCredentialVerifier = {
      verify: (credential) => {
        const token = Redacted.value(credential);
        if (token !== readToken && token !== foreignToken) {
          return Effect.fail(new AuthenticationRequired({
            message: "The external token is invalid.",
          }));
        }
        return Effect.succeed({
          authorizedByPrincipalId: "external-issuer",
          capabilities: ["artifact:read"],
          displayName: "External reader",
          id: "external-reader",
          installationId: token === readToken ? "local" : "other-installation",
          kind: "service",
          membershipRole: "member",
          projectIds: [],
        });
      },
    };
    await server.stop();
    server = await startTestServer(installation, {
      externalMcpBearerVerifier: externalBearerVerifier,
    });

    expect((await fetch(`${server.baseUrl}/api/v1/session`, {
      headers: {Authorization: `Bearer ${readToken}`},
    })).status).toBe(401);

    const readable = await callTool(server, readToken, {
      arguments: {cursor: null, limit: 10, tag: null},
      name: "artifact_list",
    });
    expect(readable.isError).not.toBe(true);

    const forbiddenUpload = await callTool(server, readToken, {
      arguments: {
        entryPath: "proof.txt",
        files: [{
          mediaType: "text/plain",
          path: "proof.txt",
          sha256: "0".repeat(64),
          size: 0,
        }],
      },
      name: "artifact_create_upload",
    });
    expect(forbiddenUpload.isError).toBe(true);
    expect(forbiddenUpload.content[0]?.text).toContain("AUTHORIZATION_DENIED");

    const foreignList = await callTool(server, foreignToken, {
      arguments: {cursor: null, limit: 10, tag: null},
      name: "artifact_list",
    });
    expect(foreignList.isError).toBe(true);
    expect(foreignList.content[0]?.text).toContain("AUTHORIZATION_DENIED");

    await server.stop();
    const unavailableVerifier: BearerCredentialVerifier = {
      verify: () => Effect.fail(new IdentityRepositoryFailure({
        cause: new Error("The identity store is unavailable."),
        operation: "findApiKey",
      })),
    };
    server = await startTestServer(installation, {
      externalMcpBearerVerifier: unavailableVerifier,
    });
    const unavailable = await mcpRequest(
      server,
      readToken,
      "server/discover",
      {},
    );
    expect(unavailable.status).toBe(500);
    await expect(unavailable.json()).resolves.toMatchObject({
      error: "server_error",
    });
  });

  test("the linked-file tools answer the stable coded error while the capability is off", async () => {
    expect.hasAssertions();
    const capabilities = z.object({
      linkedArtifacts: z.object({available: z.boolean()}),
    }).loose().parse((await callTool(server, installation.apiToken, {
      arguments: {},
      name: "artifact_capabilities",
    })).structuredContent);
    expect(capabilities.linkedArtifacts.available).toBe(false);

    const calls = [
      {arguments: {path: "/absent/notes.md"}, name: "artifact_link"},
      {
        arguments: {
          artifactId: "art_missing",
          expectedCurrentVersionId: "ver_missing",
        },
        name: "artifact_capture",
      },
      {
        arguments: {
          artifactId: "art_missing",
          expectedSha256: "a".repeat(64),
          path: "/absent/notes.md",
        },
        name: "artifact_relink",
      },
    ];
    const results = await Promise.all(calls.map((invocation) =>
      callTool(server, installation.apiToken, invocation)
    ));
    for (const result of results) {
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {error: {code: "CAPABILITY_UNAVAILABLE"}},
      });
      expect(result.content[0]?.text).toContain("CAPABILITY_UNAVAILABLE");
    }
  });

  test("the linked-file tools link, capture, and relink one file on the server machine", async () => {
    expect.hasAssertions();
    const linkRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), "artifact-server-mcp-linked-")),
    );
    const sourcePath = path.join(linkRoot, "notes.md");
    const movedPath = path.join(linkRoot, "moved-notes.md");
    const driftedBytes = "# drifted state\n";
    await writeFile(sourcePath, "# original state\n");
    await server.stop();
    server = await startTestServer(installation, {
      linkRoots: [linkRoot],
      linkedFiles: "on",
    });

    try {
      const capabilities = z.object({
        linkedArtifacts: z.object({available: z.boolean()}),
      }).loose().parse((await callTool(server, installation.apiToken, {
        arguments: {},
        name: "artifact_capabilities",
      })).structuredContent);
      expect(capabilities.linkedArtifacts.available).toBe(true);

      const linkResult = await callTool(server, installation.apiToken, {
        arguments: {path: sourcePath},
        name: "artifact_link",
      });
      expect(linkResult.isError).not.toBe(true);
      const linked = linkedPublicationResultSchema.parse(
        linkResult.structuredContent,
      );
      expect(linked.artifact.name).toBe("notes.md");
      expect(linked.sourceBinding).toMatchObject({
        path: sourcePath,
        status: "in-sync",
      });
      expect(new URL(linked.links.live ?? "").hostname.startsWith("live-"))
        .toBe(true);

      await writeFile(sourcePath, driftedBytes);
      const stale = await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: linked.artifact.id,
          expectedCurrentVersionId: "ver_that_never_existed",
        },
        name: "artifact_capture",
      });
      expect(stale.isError).toBe(true);
      const staleText = stale.content[0]?.text ?? "";
      expect(staleText).toContain("PUBLISH_CONFLICT");
      expect(staleText).toContain(linked.version.id);
      expect(staleText).toContain("expectedCurrentVersionId");

      const captured = linkedPublicationResultSchema.parse(
        (await callTool(server, installation.apiToken, {
          arguments: {
            artifactId: linked.artifact.id,
            expectedCurrentVersionId: linked.version.id,
          },
          name: "artifact_capture",
        })).structuredContent,
      );
      expect(captured.version.id).not.toBe(linked.version.id);
      expect(captured.version.number).toBe(2);
      expect(captured.sourceBinding.status).toBe("in-sync");

      const unchanged = linkedPublicationResultSchema.parse(
        (await callTool(server, installation.apiToken, {
          arguments: {
            artifactId: linked.artifact.id,
            expectedCurrentVersionId: captured.version.id,
          },
          name: "artifact_capture",
        })).structuredContent,
      );
      expect(unchanged.version.id).toBe(captured.version.id);
      expect(unchanged.replayed).toBe(true);

      await rename(sourcePath, movedPath);
      const expectedSha256 = createHash("sha256")
        .update(driftedBytes)
        .digest("hex");
      const mismatched = await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: linked.artifact.id,
          expectedSha256: "b".repeat(64),
          path: movedPath,
        },
        name: "artifact_relink",
      });
      expect(mismatched).toMatchObject({
        isError: true,
        structuredContent: {error: {code: "INVALID_LINK_PATH"}},
      });

      const relinked = z.object({
        artifactId: z.string(),
        sourceBinding: sourceBindingResultSchema,
      }).parse((await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: linked.artifact.id,
          expectedSha256,
          path: movedPath,
        },
        name: "artifact_relink",
      })).structuredContent);
      expect(relinked.artifactId).toBe(linked.artifact.id);
      expect(relinked.sourceBinding).toMatchObject({
        path: movedPath,
        status: "in-sync",
      });

      const outsideRoots = await callTool(server, installation.apiToken, {
        arguments: {path: path.join(installation.dataDirectory, "artifact-server.db")},
        name: "artifact_link",
      });
      expect(outsideRoots.isError).toBe(true);
    } finally {
      await rm(linkRoot, {force: true, recursive: true});
    }
  });

  test("MCP-021-B MCP-021-F: artifact_capabilities reports the detected protocol era and wire revision", async () => {
    expect.hasAssertions();
    const modernCapabilities = z.object({
      protocol: z.object({
        era: z.literal("modern"),
        version: z.literal(protocolVersion),
      }),
    }).parse((await callTool(server, installation.apiToken, {
      arguments: {},
      name: "artifact_capabilities",
    })).structuredContent);
    expect(modernCapabilities.protocol.era).toBe("modern");
    expect(modernCapabilities.protocol.version).toBe(protocolVersion);

    const legacyClient = new Client(
      {name: "artifact-server-codex-era-test", version: "1"},
      {versionNegotiation: {mode: "legacy"}},
    );
    const legacyTransport = new StreamableHTTPClientTransport(
      new URL(`${server.baseUrl}/mcp`),
      {authProvider: {token: async () => installation.apiToken}},
    );
    try {
      await legacyClient.connect(legacyTransport);
      const legacyCapabilities = z.object({
        protocol: z.object({
          era: z.literal("legacy"),
          version: z.string(),
        }),
      }).parse((await legacyClient.callTool({
        arguments: {},
        name: "artifact_capabilities",
      })).structuredContent);
      expect(legacyCapabilities.protocol.era).toBe("legacy");
      expect(legacyCapabilities.protocol.version < protocolVersion).toBe(true);
    } finally {
      await legacyClient.close();
    }

    const noHeaderResponse = await fetch(`${server.baseUrl}/mcp`, {
      body: JSON.stringify({
        id: crypto.randomUUID(),
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          arguments: {},
          name: "artifact_capabilities",
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: {},
            [CLIENT_INFO_META_KEY]: {name: "artifact-server-test", version: "1"},
            [PROTOCOL_VERSION_META_KEY]: protocolVersion,
          },
        },
      }),
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "artifact_capabilities",
      },
      method: "POST",
    });
    // The baseline requires the header on modern requests: the body alone must
    // not be enough to have a request served as the modern revision.
    expect(noHeaderResponse.status).toBe(400);
    expect(await noHeaderResponse.text()).toContain("MCP-Protocol-Version");
  });

  test("MCP-022-B MCP-022-F: artifact_get supports a compact projection that omits manifest entries", async () => {
    expect.hasAssertions();
    const indexBytes = new TextEncoder().encode(
      "<!doctype html><title>compact</title>",
    );
    const assetBytes = new TextEncoder().encode("asset contents\n");
    const declaredFiles = [
      declaredMcpFile("index.html", "text/html", indexBytes),
      declaredMcpFile("asset.txt", "text/plain", assetBytes),
    ];
    const uploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: "index.html", files: declaredFiles},
      name: "artifact_create_upload",
    });
    const upload = requireUploadPlan(createUploadResultSchema.parse(uploadResult.structuredContent));
    await uploadMcpFiles(upload, installation.apiToken, new Map([
      ["index.html", indexBytes],
      ["asset.txt", assetBytes],
    ]));
    const committed = publicationCommitResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          idempotencyKey: "mcp-compact-projection-proof-001",
          target: {kind: "new_artifact", name: "Compact projection proof"},
          uploadId: upload.uploadId,
        },
        name: "artifact_commit_upload",
      })).structuredContent,
    );

    const compactResult = await callTool(server, installation.apiToken, {
      arguments: {
        artifactId: committed.artifact.id,
        projection: "compact",
      },
      name: "artifact_get",
    });
    const compact = z.object({
      current: z.object({
        manifest: z.object({
          digest: z.string(),
          entryCount: z.literal(2),
          entryPath: z.literal("index.html"),
          routingMode: z.enum(["static", "spa"]),
        }),
      }),
    }).parse(compactResult.structuredContent);
    expect(compact.current.manifest).not.toHaveProperty("entries");

    const fullResult = await callTool(server, installation.apiToken, {
      arguments: {artifactId: committed.artifact.id},
      name: "artifact_get",
    });
    const full = z.object({
      current: z.object({
        manifest: z.object({
          entries: z.array(z.object({path: z.string()}).loose()).length(2),
        }),
      }),
    }).parse(fullResult.structuredContent);
    expect(full.current.manifest.entries.map((entry) => entry.path)).toEqual([
      "asset.txt",
      "index.html",
    ]);

    const invalidProjection = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {
        arguments: {
          artifactId: committed.artifact.id,
          projection: "summary",
        },
        name: "artifact_get",
      },
      {"Mcp-Name": "artifact_get"},
    );
    expect(invalidProjection.status).toBe(200);
    const invalidProjectionBody = jsonRpcResultSchema.parse(
      await invalidProjection.json(),
    ).result;
    expect(invalidProjectionBody).toMatchObject({
      isError: true,
      content: [expect.objectContaining({
        text: expect.stringContaining("projection"),
      })],
    });
  });

  test("MCP-025-B MCP-025-F: exact manifest pages are bounded, stable, and authorized", async () => {
    expect.hasAssertions();
    const files = new Map([
      ["a.css", new TextEncoder().encode("body { color: red; }\n")],
      ["index.html", new TextEncoder().encode("<link rel=stylesheet href=a.css><script src=z.js></script>\n")],
      ["z.js", new TextEncoder().encode("document.body.dataset.ready = 'yes';\n")],
    ]);
    const declared = [...files].map(([filePath, bytes]) =>
      declaredMcpFile(
        filePath,
        filePath.endsWith(".html") ? "text/html"
          : filePath.endsWith(".css") ? "text/css" : "text/javascript",
        bytes,
      )
    );
    const uploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: "index.html", files: declared},
      name: "artifact_create_upload",
    });
    const upload = requireUploadPlan(createUploadResultSchema.parse(uploadResult.structuredContent));
    await uploadMcpFiles(upload, installation.apiToken, files);
    const committed = publicationCommitResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          idempotencyKey: "mcp-manifest-page-proof-001",
          target: {kind: "new_artifact", name: "Manifest page proof"},
          uploadId: upload.uploadId,
        },
        name: "artifact_commit_upload",
      })).structuredContent,
    );
    const full = z.object({current: z.object({manifest: z.object({
      digest: z.string(),
      entries: z.array(z.object({path: z.string()}).loose()).length(3),
    })})}).parse((await callTool(server, installation.apiToken, {
      arguments: {artifactId: committed.artifact.id, projection: "full"},
      name: "artifact_get",
    })).structuredContent);
    const pageSchema = z.object({
      entries: z.array(z.object({path: z.string()}).loose()).max(1),
      manifest: z.object({digest: z.string(), entryPath: z.literal("index.html")}).loose(),
      nextCursor: z.string().nullable(),
      versionId: z.string(),
    }).loose();
    const readPage = async (cursor: string | null) =>
      pageSchema.parse((await callTool(server, installation.apiToken, {
        arguments: {
          artifactId: committed.artifact.id,
          cursor,
          limit: 1,
          versionId: committed.version.id,
        },
        name: "artifact_manifest_page",
      })).structuredContent);
    const first = await readPage(null);
    const second = await readPage(first.nextCursor);
    const third = await readPage(second.nextCursor);
    const pages = [first, second, third];
    for (const page of pages) {
      expect(page.versionId).toBe(committed.version.id);
      expect(page.manifest.digest).toBe(full.current.manifest.digest);
    }
    const paths = pages.flatMap((page) => page.entries.map((entry) => entry.path));
    expect(first.nextCursor).not.toBeNull();
    expect(third.nextCursor).toBeNull();
    expect(paths).toEqual(full.current.manifest.entries.map((entry) => entry.path));

    await Promise.all([
      {artifactId: committed.artifact.id, cursor: "not-a-cursor", versionId: committed.version.id},
      {artifactId: committed.artifact.id, cursor: first.nextCursor, versionId: "ver_other"},
      {artifactId: committed.artifact.id, limit: 101, versionId: committed.version.id},
      {artifactId: committed.artifact.id, versionId: "ver_missing"},
      {artifactId: "art_other", versionId: committed.version.id},
    ].map(async (argumentsToReject) => {
      const response = await mcpRequest(
        server,
        installation.apiToken,
        "tools/call",
        {arguments: argumentsToReject, name: "artifact_manifest_page"},
        {"Mcp-Name": "artifact_manifest_page"},
      );
      const body = z.object({result: z.object({
        isError: z.literal(true),
        structuredContent: z.unknown().optional(),
      }).loose()}).parse(await response.json()).result;
      expect(body.structuredContent ?? {}).not.toHaveProperty("entries");
    }));
    const unauthorized = await mcpRequest(
      server,
      null,
      "tools/call",
      {
        arguments: {artifactId: committed.artifact.id, versionId: committed.version.id},
        name: "artifact_manifest_page",
      },
      {"Mcp-Name": "artifact_manifest_page"},
    );
    expect(unauthorized.status).toBe(401);
  });

  test("artifact rename shares metadata validation, authority and idempotent results", async () => {
    const published = await publishNew(server, installation, {
      name: "Before", accessSetting: "account_required", content: "rename bytes", idempotencyKey: crypto.randomUUID(),
    });
    const input = {artifactId: published.body.artifact.id, expectedCurrentVersionId: published.body.version.id,
      expectedName: "Before", name: "After", idempotencyKey: crypto.randomUUID()};
    const renamed = await callTool(server, installation.apiToken, {name: "artifact_rename", arguments: input});
    expect(renamed.isError).not.toBe(true);
    expect(renamed.structuredContent).toMatchObject({artifact: {id: published.body.artifact.id, name: "After"}, replayed: false});
    const replay = await callTool(server, installation.apiToken, {name: "artifact_rename", arguments: input});
    expect(replay.structuredContent).toMatchObject({artifact: {name: "After"}, replayed: true});
    const invalid = await callTool(server, installation.apiToken, {name: "artifact_rename", arguments: {...input, name: "Bad\u202ename", idempotencyKey: crypto.randomUUID()}});
    expect(invalid.isError).toBe(true);
    const stale = await callTool(server, installation.apiToken, {name: "artifact_rename", arguments: {...input, name: "Stale", idempotencyKey: crypto.randomUUID()}});
    expect(stale.isError).toBe(true);
    expect(stale.content[0]?.text).toContain("ARTIFACT_MUTATION_CONFLICT");
  });

  test("MCP-023-B MCP-023-F: artifact_create_upload recovers a committed publication by idempotency key", async () => {
    expect.hasAssertions();
    const bytes = new TextEncoder().encode("idempotency recovery proof\n");
    const declaredFile = declaredMcpFile("recovery.txt", "text/plain", bytes);
    const idempotencyKey = "mcp-idempotency-recovery-proof-001";

    const firstUploadResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: declaredFile.path, files: [declaredFile], idempotencyKey},
      name: "artifact_create_upload",
    });
    const firstUpload = requireUploadPlan(createUploadResultSchema.parse(firstUploadResult.structuredContent));
    expect(firstUpload.resumed).toBe(false);

    const resumedResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: declaredFile.path, files: [declaredFile], idempotencyKey},
      name: "artifact_create_upload",
    });
    const resumed = requireUploadPlan(createUploadResultSchema.parse(resumedResult.structuredContent));
    expect(resumed.resumed).toBe(true);
    expect(resumed.uploadId).toBe(firstUpload.uploadId);

    const changedFile = declaredMcpFile(
      "recovery.txt",
      "text/plain",
      new TextEncoder().encode("different bytes\n"),
    );
    const conflictResult = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {
        arguments: {entryPath: changedFile.path, files: [changedFile], idempotencyKey},
        name: "artifact_create_upload",
      },
      {"Mcp-Name": "artifact_create_upload"},
    );
    expect(conflictResult.status).toBe(200);
    const conflictBody = toolCallResultSchema.parse(await conflictResult.json()).result;
    expect(conflictBody.isError).toBe(true);
    expect(conflictBody.content[0]?.text).toContain("IDEMPOTENCY_CONFLICT");

    const filePlan = firstUpload.files[0];
    if (filePlan === undefined) throw new Error("The MCP upload plan has no file.");
    const uploaded = await fetch(filePlan.uploadUrl, {
      body: bytes,
      method: filePlan.method,
    });
    expect(uploaded.status).toBe(200);

    const committed = publicationCommitResultSchema.parse(
      (await callTool(server, installation.apiToken, {
        arguments: {
          idempotencyKey,
          target: {kind: "new_artifact", name: "Idempotency recovery proof"},
          uploadId: firstUpload.uploadId,
        },
        name: "artifact_commit_upload",
      })).structuredContent,
    );

    const recoveredResult = await callTool(server, installation.apiToken, {
      arguments: {entryPath: declaredFile.path, files: [declaredFile], idempotencyKey},
      name: "artifact_create_upload",
    });
    const recovered = requireCommittedPublication(createUploadResultSchema.parse(recoveredResult.structuredContent));
    expect(recovered.publication.artifact.id).toBe(committed.artifact.id);
    expect(recovered.publication.version.id).toBe(committed.version.id);
    expect(recovered.publication.replayed).toBe(true);
  });

  test("MCP-024-B MCP-024-F: artifact_version_list pages saved versions newest first and stays compatible without arguments", async () => {
    expect.hasAssertions();
    const versionCount = 4;
    const pageSize = 2;

    async function publishVersion(
      expectedCurrentVersionId: string | null,
      index: number,
    ): Promise<z.infer<typeof publicationCommitResultSchema>> {
      const bytes = new TextEncoder().encode(`version ${index} bytes\n`);
      const file = declaredMcpFile("page.txt", "text/plain", bytes);
      const uploadResult = await callTool(server, installation.apiToken, {
        arguments: {entryPath: file.path, files: [file]},
        name: "artifact_create_upload",
      });
      const upload = requireUploadPlan(createUploadResultSchema.parse(uploadResult.structuredContent));
      const plan = upload.files[0];
      if (plan === undefined) throw new Error("The MCP upload plan has no file.");
      const uploaded = await fetch(plan.uploadUrl, {
        body: bytes,
        method: plan.method,
      });
      expect(uploaded.status).toBe(200);
      const target = expectedCurrentVersionId === null
        ? {kind: "new_artifact" as const, name: "Version pagination proof"}
        : {
          artifactId: committedArtifactId,
          expectedCurrentVersionId,
          kind: "new_version" as const,
        };
      return publicationCommitResultSchema.parse(
        (await callTool(server, installation.apiToken, {
          arguments: {
            idempotencyKey: `mcp-version-page-proof-${index}`,
            target,
            uploadId: upload.uploadId,
          },
          name: "artifact_commit_upload",
        })).structuredContent,
      );
    }

    let committedArtifactId = "";
    const versionIds: string[] = [];
    let previousVersionId: string | null = null;
    for (let index = 0; index < versionCount; index++) {
      // Each new version requires the previous current version ID, so this
      // loop must be sequential.
      // eslint-disable-next-line no-await-in-loop
      const committed = await publishVersion(previousVersionId, index);
      if (index === 0) committedArtifactId = committed.artifact.id;
      versionIds.unshift(committed.version.id);
      previousVersionId = committed.version.id;
    }

    const versionListResultSchema = z.object({
      artifactId: z.string(),
      nextCursor: z.string().nullable(),
      versions: z.array(z.object({
        baseVersionId: z.null(),
        contentUrl: z.url(),
        createdAt: z.string(),
        entryPath: z.string(),
        id: z.string(),
        manifestDigest: z.string(),
        number: z.number().int().positive(),
        publisherPrincipalId: z.string(),
        state: z.literal("mainline"),
      }).strict()),
    }).strict();

    const fullResult = versionListResultSchema.parse((await callTool(
      server,
      installation.apiToken,
      {arguments: {artifactId: committedArtifactId}, name: "artifact_version_list"},
    )).structuredContent);
    expect(fullResult.versions.map((version) => version.id)).toEqual(versionIds);
    expect(fullResult.nextCursor).toBeNull();

    const firstPage = versionListResultSchema.parse((await callTool(
      server,
      installation.apiToken,
      {
        arguments: {
          artifactId: committedArtifactId,
          cursor: null,
          limit: pageSize,
        },
        name: "artifact_version_list",
      },
    )).structuredContent);
    expect(firstPage.versions).toHaveLength(pageSize);
    expect(firstPage.versions.map((version) => version.id)).toEqual(versionIds.slice(0, pageSize));
    expect(firstPage.nextCursor).not.toBeNull();

    const secondPage = versionListResultSchema.parse((await callTool(
      server,
      installation.apiToken,
      {
        arguments: {
          artifactId: committedArtifactId,
          cursor: firstPage.nextCursor,
          limit: pageSize,
        },
        name: "artifact_version_list",
      },
    )).structuredContent);
    expect(secondPage.versions).toHaveLength(pageSize);
    expect(secondPage.versions.map((version) => version.id)).toEqual(versionIds.slice(pageSize));
    expect(secondPage.nextCursor).toBeNull();

    const combinedIds = [
      ...firstPage.versions.map((version) => version.id),
      ...secondPage.versions.map((version) => version.id),
    ];
    expect(combinedIds).toEqual(versionIds);
    expect(new Set(combinedIds).size).toBe(versionCount);

    // Keyset stability: a version published after the first page must not
    // appear when continuing from that page's cursor.
    const midTraversal = await publishVersion(previousVersionId, versionCount);
    versionIds.unshift(midTraversal.version.id);
    previousVersionId = midTraversal.version.id;

    const resumedPage = versionListResultSchema.parse((await callTool(
      server,
      installation.apiToken,
      {
        arguments: {
          artifactId: committedArtifactId,
          cursor: firstPage.nextCursor,
          limit: pageSize,
        },
        name: "artifact_version_list",
      },
    )).structuredContent);
    expect(resumedPage.versions.map((version) => version.id))
      .toEqual(secondPage.versions.map((version) => version.id));

    // A cursor past the oldest row returns an empty final page.
    const emptyPage = versionListResultSchema.parse((await callTool(
      server,
      installation.apiToken,
      {
        arguments: {
          artifactId: committedArtifactId,
          cursor: Buffer.from(JSON.stringify({
            createdAt: "1970-01-01T00:00:00.000Z",
            id: "zzzzzzzz",
          }), "utf8").toString("base64url"),
          limit: pageSize,
        },
        name: "artifact_version_list",
      },
    )).structuredContent);
    expect(emptyPage.versions).toHaveLength(0);
    expect(emptyPage.nextCursor).toBeNull();

    const invalidCursor = await mcpRequest(
      server,
      installation.apiToken,
      "tools/call",
      {
        arguments: {
          artifactId: committedArtifactId,
          cursor: "not-a-cursor",
          limit: pageSize,
        },
        name: "artifact_version_list",
      },
      {"Mcp-Name": "artifact_version_list"},
    );
    expect(invalidCursor.status).toBe(200);
    const invalidCursorBody = toolCallResultSchema.parse(await invalidCursor.json()).result;
    expect(invalidCursorBody.isError).toBe(true);
    expect(invalidCursorBody.content[0]?.text).toMatch(/cursor|pagination/i);
  });
});

interface ToolInvocation {
  readonly arguments: McpParameters;
  readonly name: string;
}

interface McpParameters {
  readonly [key: string]: McpParameterValue;
}

type McpParameterValue =
  | boolean
  | number
  | string
  | null
  | readonly McpParameterValue[]
  | McpParameters;

function expectExactReviewUrl(
  reviewUrl: string,
  expected: {
    readonly artifactId: string;
    readonly projectId: string;
    readonly versionId: string;
  },
): void {
  const parsed = new URL(reviewUrl);
  expect(parsed.pathname).toBe("/review");
  expect(Object.fromEntries(parsed.searchParams)).toEqual({
    artifact: expected.artifactId,
    project: expected.projectId,
    version: expected.versionId,
    view: "focus",
  });
  expect(reviewUrl).not.toContain("__artifact_bootstrap=");
}

function declaredMcpFile(
  manifestPath: string,
  mediaType: string,
  bytes: Uint8Array,
) {
  return {
    mediaType,
    path: manifestPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.byteLength,
  };
}

async function uploadMcpFiles(
  upload: z.infer<typeof createUploadResultSchema> & {files: z.infer<typeof uploadPlanSchema>[]},
  token: string,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<void> {
  await Promise.all(upload.files.map(async (plan) => {
    const bytes = files.get(plan.path);
    if (bytes === undefined) {
      throw new Error(`The MCP upload plan requested unexpected path ${plan.path}.`);
    }
    const response = await fetch(plan.uploadUrl, {
      body: Buffer.from(bytes),
      headers: {Authorization: `Bearer ${token}`},
      method: plan.method,
    });
    if (response.status !== 200) {
      throw new Error(`MCP file upload ${plan.path} returned ${response.status}.`);
    }
  }));
}

async function callTool(
  server: RunningTestServer,
  token: string,
  invocation: ToolInvocation,
) {
  const response = await mcpRequest(
    server,
    token,
    "tools/call",
    {arguments: invocation.arguments, name: invocation.name},
    {"Mcp-Name": invocation.name},
  );
  expect(response.status).toBe(200);
  return toolCallResultSchema.parse(await response.json()).result;
}

async function mcpRequest(
  server: RunningTestServer,
  token: string | null,
  method: string,
  parameters: McpParameters,
  additionalHeaders: HeadersInit = {},
): Promise<Response> {
  const headers = new Headers(additionalHeaders);
  headers.set("Accept", "application/json, text/event-stream");
  headers.set("Content-Type", "application/json");
  headers.set("MCP-Protocol-Version", protocolVersion);
  headers.set("Mcp-Method", method);
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  return fetch(`${server.baseUrl}/mcp`, {
    body: JSON.stringify({
      id: crypto.randomUUID(),
      jsonrpc: "2.0",
      method,
      params: {
        ...parameters,
        _meta: {
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: {name: "artifact-server-test", version: "1"},
          [PROTOCOL_VERSION_META_KEY]: protocolVersion,
        },
      },
    }),
    headers,
    method: "POST",
  });
}
