import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {
  commitStagedUpload,
  createStagedUpload,
  requireSuccessfulUploads,
  uploadEveryStagedFile,
  type TestSiteFile,
} from "../support/publishing.js";
import {
  createTestInstallation,
  fetchVersion,
  removeTestInstallation,
  startTestServer,
  type RunningTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

function siteFile(filePath: string, content: string, mediaType: string): TestSiteFile {
  return {bytes: new TextEncoder().encode(content), mediaType, path: filePath};
}

const accessChangeSchema = z.object({links: z.object({version: z.url()}).loose()}).loose();

describe("a version origin's root opens a nested entry at its own manifest location", () => {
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

  async function publishSite(
    accessSetting: "account_required" | "public_link",
    entryPath: string,
    files: readonly TestSiteFile[],
    idempotencyKey: string,
  ) {
    const upload = await createStagedUpload(server, installation, entryPath, files);
    expect(upload.response.status).toBe(201);
    await requireSuccessfulUploads(uploadEveryStagedFile(installation, upload.body, files));
    const committed = await commitStagedUpload(installation, upload.body, idempotencyKey, {
      accessSetting,
      kind: "new_artifact",
      name: "Nested entry fixture",
    });
    expect(committed.response.ok).toBe(true);
    return committed.body;
  }

  test("CNT-013-B: the root of a public nested-entry version redirects to the entry so its relative files load", async () => {
    const entryPath = "project/Prototype - Kit.dc.html";
    const published = await publishSite("account_required", entryPath, [
      siteFile(
        entryPath,
        '<!doctype html><title>Nested prototype</title><script src="vendor/app.js"></script>',
        "text/html; charset=utf-8",
      ),
      siteFile("project/vendor/app.js", "window.nestedEntryLoaded = true;", "text/javascript; charset=utf-8"),
      siteFile("README.md", "# Outside the entry folder", "text/markdown; charset=utf-8"),
    ], "cnt-013-nested-public");
    const changed = await fetch(
      new URL(`/api/v1/artifacts/${published.artifact.id}/access`, server.baseUrl),
      {
        body: JSON.stringify({
          accessSetting: "public_link",
          expectedCurrentVersionId: published.version.id,
        }),
        headers: {
          Authorization: `Bearer ${installation.apiToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "cnt-013-make-public",
        },
        method: "PATCH",
      },
    );
    expect(changed.status).toBe(200);
    const versionUrl = accessChangeSchema.parse(await changed.json()).links.version;
    const origin = new URL(versionUrl).origin;

    // The root names the entry's own location and keeps the page's query pins.
    for (const method of ["GET", "HEAD"]) {
      // eslint-disable-next-line no-await-in-loop -- one method at a time against one server
      const root = await fetchVersion(server, `${origin}/?theme=dark`, method);
      expect(root.status).toBe(302);
      expect(root.headers.get("location")).toBe("/project/Prototype%20-%20Kit.dc.html?theme=dark");
      expect(root.headers.get("cache-control")).toBe("private, no-store");
      expect(root.headers.get("set-cookie")).toBeNull();
    }

    // Following it serves the entry bytes, and the entry's relative script
    // resolves against the entry's folder rather than the origin root.
    const entryUrl = new URL("/project/Prototype%20-%20Kit.dc.html?theme=dark", origin);
    const entry = await fetchVersion(server, entryUrl.toString());
    expect(entry.status).toBe(200);
    expect(await entry.text()).toContain("Nested prototype");
    const script = await fetchVersion(server, new URL("vendor/app.js", entryUrl).toString());
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("nestedEntryLoaded");

    // A version whose entry sits at the root keeps serving it there directly.
    const flat = await publishSite("public_link", "index.html", [
      siteFile("index.html", "<!doctype html><title>Flat entry</title>", "text/html; charset=utf-8"),
    ], "cnt-013-flat-public");
    const flatRoot = await fetchVersion(server, flat.links.version);
    expect(flatRoot.status).toBe(200);
    expect(flatRoot.headers.get("location")).toBeNull();
    expect(await flatRoot.text()).toContain("Flat entry");
  });

  test("CNT-013-F: the root redirect reveals no private entry, stays on the version origin, and lands on the exact entry file", async () => {
    // A private version answers an anonymous root exactly as before, without naming its entry.
    const privateSite = await publishSite("account_required", "secret/plan.html", [
      siteFile("secret/plan.html", "<!doctype html><title>Private plan</title>", "text/html; charset=utf-8"),
    ], "cnt-013-nested-private");
    const anonymous = await fetchVersion(server, privateSite.links.version);
    expect(anonymous.status).toBeGreaterThanOrEqual(400);
    expect(anonymous.headers.get("location")).toBeNull();
    expect(await anonymous.text()).not.toContain("secret/plan.html");

    // An entry whose name holds URL-reserved characters is encoded segment by
    // segment, so the redirect is a same-origin path that opens that exact file.
    const hostileEntry = "a b/50% off?x=1#frag.html";
    const hostile = await publishSite("public_link", hostileEntry, [
      siteFile(hostileEntry, "<!doctype html><title>Reserved characters</title>", "text/html; charset=utf-8"),
      siteFile("a b/50% off.html", "<!doctype html><title>Wrong file</title>", "text/html; charset=utf-8"),
    ], "cnt-013-hostile-public");
    const origin = new URL(hostile.links.version).origin;
    const root = await fetchVersion(server, `${origin}/`);
    expect(root.status).toBe(302);
    const location = root.headers.get("location") ?? "";
    expect(location).toBe("/a%20b/50%25%20off%3Fx%3D1%23frag.html");
    const target = new URL(location, origin);
    expect(target.origin).toBe(origin);
    const landed = await fetchVersion(server, target.toString());
    expect(landed.status).toBe(200);
    expect(await landed.text()).toContain("Reserved characters");
  });
});
