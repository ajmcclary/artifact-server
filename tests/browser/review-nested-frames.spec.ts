import {expect, test, type FrameLocator, type Page} from "@playwright/test";

import type {PublishResponse} from "../support/publishing.js";
import {
  commitStagedUpload,
  createStagedUpload,
  type TestSiteFile,
  uploadEveryStagedFile,
} from "../support/publishing.js";
import {
  localLogin,
  startBrowserFixture,
  stopBrowserFixture,
  type BrowserFixture,
} from "./browser-fixture.js";
import {interactiveFrame, previewFrame, reviewHref, startAnnotating} from "./review-helpers.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>';

function textFile(path: string, text: string, mediaType = "text/html; charset=utf-8"): TestSiteFile {
  return {bytes: new TextEncoder().encode(text), mediaType, path};
}

async function publishSite(
  fixture: BrowserFixture,
  key: string,
  files: readonly TestSiteFile[],
): Promise<PublishResponse> {
  const upload = await createStagedUpload(fixture.server, fixture.installation, "index.html", files);
  await uploadEveryStagedFile(fixture.installation, upload.body, files);
  return (await commitStagedUpload(fixture.installation, upload.body, key, {
    accessSetting: "account_required",
    kind: "new_artifact",
    name: "Embedded pages",
    tags: [],
  })).body;
}

/** The pages a reviewer's browser refused to frame. */
function refusedFrames(page: Page): string[] {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (/violates the following Content Security Policy directive/u.test(message.text())) {
      refused.push(message.text());
    }
  });
  return refused;
}

async function expectEmbeddedPages(preview: FrameLocator): Promise<void> {
  await expect(preview.locator("h1")).toHaveText("Mockups");
  await Promise.all(["eager", "lazy", "scripted"].map(async (id) => {
    const nested = preview.frameLocator(`#${id}`);
    await expect(nested.locator("h2")).toHaveText("Mockup one");
    await expect.poll(() => nested.getByRole("img", {name: "Preview"})
      .evaluate((image) => image instanceof HTMLImageElement ? image.naturalWidth : 0)).toBe(40);
    await expect(nested.frameLocator("#inner").locator("h3")).toHaveText("Mockup two");
  }));
}

test.describe("Review nested frames", () => {
  test("CMT-024-B: an artifact's own embedded pages render in Interactive preview and in Annotate", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const refused = refusedFrames(page);
      const published = await publishSite(fixture, "nested-frames-render", [
        textFile("index.html", `<!doctype html><html lang="en"><title>Mockups</title>
          <h1>Mockups</h1>
          <iframe id="eager" title="Eager" src="pages/one.html"></iframe>
          <iframe id="lazy" title="Lazy" loading="lazy" src="pages/one.html"></iframe>
          <script>
            const frame = document.createElement("iframe");
            frame.id = "scripted";
            frame.title = "Scripted";
            frame.src = "pages/one.html";
            document.body.append(frame);
          </script></html>`),
        textFile("pages/one.html", `<!doctype html><html lang="en"><title>One</title>
          <h2>Mockup one</h2><img alt="Preview" src="../images/one.svg">
          <iframe id="inner" title="Inner" src="two.html"></iframe></html>`),
        textFile("pages/two.html", "<!doctype html><title>Two</title><h3>Mockup two</h3>"),
        textFile("images/one.svg", svg, "image/svg+xml"),
      ]);
      await localLogin(fixture);
      await page.goto(reviewHref(fixture.server.baseUrl, {
        artifactId: published.artifact.id,
        versionId: published.version.id,
      }));
      await expectEmbeddedPages(interactiveFrame(page));
      await startAnnotating(page);
      await expectEmbeddedPages(previewFrame(page));
      expect(refused).toEqual([]);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });

  test("CMT-024-F: embedded pages stay sandboxed in Annotate, and other origins stay blocked", async ({browser}) => {
    const fixture = await startBrowserFixture(browser);
    const {page} = fixture;
    try {
      const refused = refusedFrames(page);
      const appUrl = fixture.server.baseUrl;
      const published = await publishSite(fixture, "nested-frames-isolation", [
        textFile("index.html", `<!doctype html><html lang="en"><title>Host page</title>
          <h1>Host page</h1>
          <iframe id="own" title="Own" src="probe.html"></iframe>
          <iframe id="app" title="App" src="${appUrl}/review?project=prj_default"></iframe>
          <iframe id="other" title="Other" src="https://blocked.example/"></iframe></html>`),
        textFile("probe.html", `<!doctype html><html lang="en"><title>Probe</title>
          <ul><li id="origin"></li><li id="cookie"></li><li id="storage"></li><li id="top"></li>
          <li id="navigate"></li><li id="fetch"></li></ul>
          <script>
            const attempt = (id, run) => {
              try { document.getElementById(id).textContent = id + ":" + run(); }
              catch { document.getElementById(id).textContent = id + ":blocked"; }
            };
            attempt("origin", () => self.origin);
            attempt("cookie", () => document.cookie);
            attempt("storage", () => localStorage.length);
            attempt("top", () => top.document.title);
            attempt("navigate", () => { top.location.href = "https://blocked.example/"; return "allowed"; });
            fetch("${appUrl}/api/v1/session", {credentials: "include"})
              .then((response) => response.text())
              .then(() => { document.getElementById("fetch").textContent = "fetch:read"; })
              .catch(() => { document.getElementById("fetch").textContent = "fetch:blocked"; });
          </script></html>`),
      ]);
      await localLogin(fixture);
      const reviewUrl = reviewHref(appUrl, {
        artifactId: published.artifact.id,
        versionId: published.version.id,
      });
      await page.goto(reviewUrl);
      await expect(interactiveFrame(page).locator("h1")).toHaveText("Host page");
      // Interactive preview runs on the content origin under its own policy;
      // this proves the opaque-origin annotation document.
      refused.length = 0;
      await startAnnotating(page);
      const probe = previewFrame(page).frameLocator("#own");
      await expect(probe.locator("li")).toHaveText([
        "origin:null", "cookie:blocked", "storage:blocked", "top:blocked", "navigate:blocked", "fetch:blocked",
      ]);
      const refusedSources = () => refused.filter((text) => text.includes("frame-src"));
      await expect.poll(() => refusedSources().some((text) => text.includes(appUrl))).toBe(true);
      await expect.poll(() => refusedSources().some((text) => text.includes("https://blocked.example/"))).toBe(true);
      expect(new URL(page.url()).origin).toBe(appUrl);
    } finally {
      await stopBrowserFixture(fixture);
    }
  });
});
