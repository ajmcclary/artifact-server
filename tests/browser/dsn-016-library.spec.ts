import {randomUUID} from "node:crypto";

import {expect, test} from "@playwright/test";

import {
  commitStagedUpload, createStagedUpload, requireSuccessfulUploads, testSiteFile, uploadEveryStagedFile,
  type PublishResponse,
} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";

async function publishGallery({server, installation}: BrowserFixture, base?: PublishResponse) {
  const kinds = ["prototype", "template", "component", "guideline", "documentation", "artboard", "document", "spreadsheet", "presentation"];
  const items = kinds.map((kind) => ({
    id: kind, title: kind + " example", kind, section: "Fixtures", description: "", thumbnail: null,
    path: (kind === "document" && base ? "new-report" : kind) + ".html",
    references: kind === "document" ? ["system:Apple Systems", "component:Search"] : ["system:ArkCase"],
    capabilities: kind === "document" || kind === "template" ? ["template"] : [],
    related: kind === "document" ? [{path: "report.docx", title: "Report", role: "original"}] : [],
    viewport: {width: 900, height: 600},
  }));
  const index = {format: "artifact-server.preview-index", version: 3, title: "Mixed", description: "", origin: "producer", items, cover: null};
  const files = [
    ...items.map((item) => testSiteFile("<!doctype html><title>Report</title><h1>" + item.title + "</h1>", undefined, item.path)),
    testSiteFile("Native bytes", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "report.docx"),
    testSiteFile(JSON.stringify(index), "application/json", "artifact-server-previews/index.json"),
  ];
  const upload = await createStagedUpload(server, installation, "prototype.html", files);
  await requireSuccessfulUploads(uploadEveryStagedFile(installation, upload.body, files));
  return (await commitStagedUpload(installation, upload.body, randomUUID(), base
    ? {kind: "new_version", artifactId: base.artifact.id, expectedCurrentVersionId: base.version.id}
    : {kind: "new_artifact", name: "Mixed gallery", accessSetting: "account_required"})).body;
}

test("DSN-016-B: nine kinds, scoped counts, saved views, typed originals and exact previous versions", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    const initial = await publishGallery(fixture);
    const current = await publishGallery(fixture, initial);
    await localLogin(fixture);
    const {page} = fixture;
    await page.getByRole("link", {name: "Library", exact: true}).click();
    const tiles = page.locator("a[data-gallery-path]");
    await expect(tiles).toHaveCount(9);
    await page.getByRole("button", {name: "Can use as template"}).click();
    await expect(tiles).toHaveCount(2);
    await page.getByRole("button", {name: "All types"}).click();
    await expect(page.getByRole("menuitemcheckbox")).toHaveCount(9);
    await expect(page.getByRole("menuitemcheckbox", {name: "Spreadsheets"})).toBeDisabled();
    await page.getByRole("menuitemcheckbox", {name: "Documents"}).click();
    await page.keyboard.press("Escape");
    await expect(tiles).toHaveCount(1);
    const original = page.getByRole("link", {name: "Download original"});
    await expect(original).toHaveAttribute("href", new RegExp(current.version.id, "u"));
    const download = page.waitForEvent("download");
    await original.click();
    expect((await download).suggestedFilename()).toBe("report.docx");
    await page.getByRole("button", {name: "Saved views"}).click();
    await page.getByRole("menuitem", {name: "Save current view"}).click();
    await page.getByLabel("View name").fill("Reports");
    await page.getByRole("button", {name: "Save view"}).click();
    await page.reload();
    await page.getByRole("button", {name: "Saved views"}).click();
    await page.getByRole("menuitem", {name: "Reports"}).click();
    await expect(tiles).toHaveCount(1);
    await page.getByRole("button", {name: "Details", exact: true}).click();
    await page.getByRole("button", {name: "Compare with previous"}).click();
    const previous = page.getByRole("link", {name: "Open earlier version"});
    await expect(previous).toHaveAttribute("href", new RegExp(initial.version.id, "u"));
    await expect(previous).toHaveAttribute("href", /path=document\.html/u);
    await page.getByRole("button", {name: "Show previews using component:Search"}).click();
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toHaveAttribute("href", /path=new-report\.html/u);
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DSN-016-F: empty results recover all nine items without counting a reusable document twice", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    await publishGallery(fixture);
    await localLogin(fixture);
    const {page} = fixture;
    await page.getByRole("link", {name: "Library", exact: true}).click();
    await page.getByRole("button", {name: "Can use as template"}).click();
    const tiles = page.locator("a[data-gallery-path]");
    await expect(tiles).toHaveCount(2);
    await page.getByPlaceholder("Search previews").fill("no-such-preview");
    await expect(tiles).toHaveCount(0);
    await expect(page.getByText("Nothing matches these filters")).toBeVisible();
    await page.getByRole("button", {name: "Clear filters"}).last().click();
    await expect(tiles).toHaveCount(9);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
