import {readFile} from "node:fs/promises";

import {expect, test} from "@playwright/test";

import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

test("an offline guest handout matches its sandboxed preview and excludes source metadata", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    await localLogin(fixture);
    const {page} = fixture;
    await page.goto(fixture.server.baseUrl + "/review/library?sets=all");
    const button = (name: string) => page.getByRole("button", {name, exact: true});
    await button("New review set").click();
    await page.getByRole("textbox", {name: "Title", exact: true}).fill("Confidential review metadata");
    await button("Note on page").click();
    await page.getByRole("textbox", {name: "Note on page"}).fill("Private internal note");
    await expect(button("Guest edition")).toHaveCount(0);
    await button("Publish review").click();
    await button("Guest edition").click();
    await expect(button("Download HTML")).toBeDisabled();
    await page.getByLabel("Guest title").fill("Public summary");
    await page.getByLabel("Handout text").fill('Approved.\n\n<img src="https://example.invalid">');
    const preview = page.getByTitle("Guest handout preview");
    await expect(preview).toHaveAttribute("sandbox", "");
    await expect(preview.contentFrame().getByRole("heading", {name: "Public summary"})).toBeVisible();
    await expect(preview.contentFrame().locator("img,script,a,link")).toHaveCount(0);
    const downloading = page.waitForEvent("download");
    await button("Download HTML").click();
    const download = await downloading;
    const html = await readFile(await download.path(), "utf8");
    expect(html).toBe(await preview.getAttribute("srcdoc"));
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("Confidential review metadata");
    expect(html).not.toContain("Private internal note");
    expect(html).not.toContain(new URL(page.url()).searchParams.get("sets"));
  } finally {
    await stopBrowserFixture(fixture);
  }
});
