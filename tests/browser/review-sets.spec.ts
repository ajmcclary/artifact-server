import {expect, test} from "@playwright/test";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";

test("DSN-017: create, arrange, undo, publish and reopen a frozen review on a phone", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  try {
    await localLogin(fixture);
    const {page} = fixture;
    await page.goto(fixture.server.baseUrl + "/review/library?sets=all");
    const button = (name: string) => page.getByRole("button", {name, exact: true});
    await button("New review set").click();
    await button("+ Add page").click();
    await page.getByLabel("Page name").fill("Decision");
    await button("Make default").click();
    await button("Note on page").click();
    await page.getByRole("textbox", {name: "Note on page"}).fill("Review the revised fields.");
    await button("Canvas").click();
    await button("Duplicate").click();
    await button("Undo").click();
    await expect(page.getByLabel("Page name")).toHaveValue("Decision");
    await button("Publish review").click();
    await expect(page.getByRole("status").filter({hasText: "Revision published"})).toBeVisible();
    const frozen = new URL(page.url());
    frozen.searchParams.set("revision", "2");
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(frozen.href);
    await expect(page.getByText("Note · Review the revised fields.")).toBeVisible();
    await expect(button("Publish review")).toHaveCount(0);
    await expect(page.locator(".rs-editor")).toHaveCount(1);
  } finally {
    await stopBrowserFixture(fixture);
  }
});
