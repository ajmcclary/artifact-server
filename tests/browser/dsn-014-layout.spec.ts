import {randomUUID} from "node:crypto";

import {expect, test} from "@playwright/test";

import {
  commitStagedUpload, createStagedUpload, requireSuccessfulUploads, testSiteFile, uploadEveryStagedFile,
} from "../support/publishing.js";
import {localLogin, startBrowserFixture, stopBrowserFixture, type BrowserFixture} from "./browser-fixture.js";
import {interactiveFrame} from "./review-helpers.js";

async function publishPages({server, installation}: BrowserFixture, placedPath: string, alias = false) {
  const item = {id: "search", kind: "prototype", title: "Search results", path: "search.html", description: "",
    thumbnail: null, section: "Claims", viewport: {width: 960, height: 720}, related: []};
  const index = {format: "artifact-server.preview-index", version: 3, title: "Claims", origin: "producer", description: "", cover: null, items: [item]};
  const layout = {format: "artifact-server.layout", version: 1, defaultPageId: "main", pages: [
    {id: "notes", title: "Questions", placements: [], notes: [{id: "note", x: -200, y: 0, w: 320, text: "Check empty results."}]},
    {id: "main", title: "Search", placements: [{id: "result", path: placedPath, x: -440, y: -200, w: 640, h: 450}], notes: []},
  ]};
  const files = [
    testSiteFile("<!doctype html><title>Search</title><h1>Exact result</h1>", undefined, "search.html"),
    testSiteFile("<!doctype html><h1>Other file</h1>", undefined, "other.html"),
    testSiteFile(JSON.stringify(index), "application/json", "artifact-server-previews/index.json"),
    testSiteFile(JSON.stringify(layout), "application/json", "artifactserver.layout.json"),
  ];
  if (alias) {
    files.push(testSiteFile(JSON.stringify({
      format: "artifact-server.views", version: 1,
      views: [{
        aliases: ["other.html"], path: "search.html", viewId: "claims/search", label: "Search", interactive: true,
        defaultScenarioId: "desktop", parameters: [], sourceRef: {path: "search.html"},
        scenarios: [{scenarioId: "desktop", label: "Desktop", props: {platform: "desktop"}}],
      }],
    }), "application/json", "artifactserver.views.json"));
  }
  const upload = await createStagedUpload(server, installation, alias ? "other.html" : "search.html", files);
  await requireSuccessfulUploads(uploadEveryStagedFile(installation, upload.body, files));
  return (await commitStagedUpload(installation, upload.body, randomUUID(), {
    kind: "new_artifact", name: "Published layouts", accessSetting: "account_required",
  })).body;
}

test("DSN-014-B: pages open a pinned file and restore the placement, without launching a frame per board", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    const source = await publishPages(fixture, "search.html");
    await localLogin(fixture);
    const {page} = fixture;
    await page.goto(source.links.review);
    const pages = page.getByRole("combobox", {name: "Pages"});
    await expect(pages).toHaveValue("main");
    await expect(page.locator("iframe")).toHaveCount(0);
    await page.getByRole("button", {name: "Previous layout page"}).click();
    await page.getByRole("button", {name: "Note · Check empty results."}).click();
    await expect(page.getByRole("dialog", {name: "Page note"})).toContainText("Check empty results.");
    await page.getByRole("button", {name: "Done"}).click();
    await page.getByRole("button", {name: "Next layout page"}).click();
    const board = page.getByRole("region", {name: "Page canvas"}).getByRole("button", {name: "Search results"});
    await board.click();
    await page.getByRole("button", {name: "Fit selection"}).click();
    await page.getByRole("button", {name: "Open in Review"}).click();
    await expect(interactiveFrame(page).getByRole("heading", {name: "Exact result"})).toBeVisible();
    expect(new URL(page.url()).searchParams.get("version")).toBe(source.version.id);
    await page.goBack();
    await expect(board).toBeFocused();
    await page.getByRole("radio", {name: "Gallery"}).click();
    await expect(page.getByRole("link", {name: /Open Search results/u})).toBeVisible();
    await page.setViewportSize({width: 390, height: 844});
    await page.reload();
    const outline = page.getByRole("list", {name: "Page outline"});
    await outline.getByRole("button", {name: /Search results/u}).press("Enter");
    await expect(interactiveFrame(page).getByRole("heading", {name: "Exact result"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DSN-014-F: a file outside the exact gallery suppresses the entire layout, leaving gallery navigation usable", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    const source = await publishPages(fixture, "other.html");
    await localLogin(fixture);
    const {page} = fixture;
    await page.goto(source.links.review);
    await expect(page.getByText(/published layout is unavailable/u)).toBeVisible();
    await expect(page.getByRole("combobox", {name: "Pages"})).toHaveCount(0);
    await expect(page.getByText("Check empty results.")).toHaveCount(0);
    await page.getByRole("link", {name: /Open Search results/u}).click();
    await expect(interactiveFrame(page).getByRole("heading", {name: "Exact result"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DSN-014: copy a read-only canvas to a private draft, move it and retain the pinned source after saving", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    const source = await publishPages(fixture, "search.html");
    await localLogin(fixture);
    const {page} = fixture;
    await page.goto(source.links.review);
    const button = (name: string) => page.getByRole("button", {name, exact: true});
    await button("Copy to review set").click();
    await expect(page.getByLabel("Page name")).toHaveValue("Search");
    await button("Canvas").click();
    const board = page.getByRole("region", {name: "Page canvas"}).getByRole("button", {name: "Search results"});
    await board.click();
    const coordinate = page.getByRole("spinbutton", {name: "X", exact: true});
    await expect(coordinate).toHaveValue("-440");
    await board.press("ArrowRight");
    await expect(coordinate).toHaveValue("-432");
    await button("Undo").click();
    await expect(coordinate).toHaveValue("-440");
    await board.press("Shift+ArrowRight");
    await expect(coordinate).toHaveValue("-400");
    await button("Save draft").click();
    await expect(page.getByText(/Draft saved\./u)).toBeVisible();
    await page.reload();
    await button("Canvas").click();
    await board.click();
    await expect(coordinate).toHaveValue("-400");
    const url = await page.getByRole("link", {name: /Open and comment on source/u}).getAttribute("href");
    const target = new URL(url ?? "", page.url());
    expect(target.searchParams.get("version")).toBe(source.version.id);
    expect(target.searchParams.get("path")).toBe("search.html");
  } finally {
    await stopBrowserFixture(fixture);
  }
});

test("DSN-014: a scenario alias resolves only inside a preview and cannot replace the gallery", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    const source = await publishPages(fixture, "search.html", true);
    await localLogin(fixture);
    const {page} = fixture;
    const entry = new URL(source.links.review);
    entry.searchParams.set("path", "other.html");
    await page.goto(entry.toString());
    await expect(page).toHaveURL(/path=search.html/u);
    await page.getByRole("button", {name: "Back to gallery"}).click();
    const pages = page.getByRole("combobox", {name: "Pages"});
    await expect(pages).toHaveValue("main");
    await page.getByRole("button", {name: "Previous layout page"}).click();
    await expect(pages).toHaveValue("notes");
    await page.goto(source.links.review);
    await expect(pages).toHaveValue("main");
    await page.getByRole("radio", {name: "Outline"}).click();
    await expect(page.getByRole("list", {name: "Page outline"})).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
