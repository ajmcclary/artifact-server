import {randomUUID} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {expect, test} from "@playwright/test";
import {Command} from "commander";
import {Effect, Redacted} from "effect";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import {strToU8, zipSync} from "fflate";

import {configurePrepareOfficeCommand} from "../../src/cli/prepare-office-command.js";
import {publishPath} from "../../src/client/file-publication-client.js";
import {localLogin, startBrowserFixture, stopBrowserFixture} from "./browser-fixture.js";
import {listThreadsOverApi} from "./comment-api.js";
import {annotationFrame, interactiveFrame, previewFrame, reviewHref, startAnnotating} from "./review-helpers.js";

const sheetNamespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
const workbook = () => zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
  "_rels/.rels": strToU8(`<Relationships xmlns="${packageNamespace}"><Relationship Id="r1" Type="${relNamespace}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
  "xl/workbook.xml": strToU8(`<workbook xmlns="${sheetNamespace}" xmlns:r="${relNamespace}"><sheets><sheet name="Summary" sheetId="4" r:id="a"/><sheet name="Expenses" sheetId="8" r:id="b"/></sheets></workbook>`),
  "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${packageNamespace}"><Relationship Id="a" Type="${relNamespace}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="b" Type="${relNamespace}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`),
  "xl/worksheets/sheet1.xml": strToU8(`<worksheet xmlns="${sheetNamespace}"><sheetData/></worksheet>`),
  "xl/worksheets/sheet2.xml": strToU8(`<worksheet xmlns="${sheetNamespace}"><sheetData>
    <row r="2"><c r="B2"><f>2+2</f><v>0</v></c><c r="C2"><f>SUM(A1:B2)</f></c></row>
    <row r="3"><c r="C3"><v>7</v></c></row>
  </sheetData></worksheet>`),
});

test("a published workbook restores the saved range and zoom through a fresh thread link", async ({browser}) => {
  const fixture = await startBrowserFixture(browser);
  const directory = await mkdtemp(path.join(tmpdir(), "office-review-"));
  try {
    const source = path.join(directory, "Budget.xlsx");
    const inputPath = path.join(directory, "review");
    await writeFile(source, workbook());
    const command = new Command();
    configurePrepareOfficeCommand(command);
    await command.parseAsync(["prepare", "office", "--output", inputPath, source], {from: "user"});
    const entryPath = "budget/index.html";
    const result = await Effect.runPromise(publishPath(
      {serverOrigin: fixture.server.baseUrl, apiToken: Redacted.make(fixture.installation.apiToken)},
      {inputPath, entryPath, idempotencyKey: randomUUID(), target: {kind: "new_artifact", accessSetting: "account_required", tags: []}},
    ).pipe(Effect.provide(FetchHttpClient.layer), Effect.provide(NodeFileSystem.layer)));
    await localLogin(fixture);
    const {page} = fixture;
    const artifactId = result.artifact.id;
    const url = reviewHref(fixture.server.baseUrl, {artifactId, versionId: result.version.id, path: entryPath});
    await page.goto(url);
    const live = interactiveFrame(page);
    await expect(page.getByRole("combobox", {name: "Sheet", exact: true})).toHaveValue("sheet-4");
    await live.getByRole("combobox", {name: "Sheet", exact: true}).selectOption({label: "Expenses"});
    await expect(page).toHaveURL(/scenario=sheet-8/u);
    const input = live.getByLabel("Cell or range");
    await input.fill("B2:C3");
    await input.press("Enter");
    await expect(live.getByLabel("Formula or saved value")).toHaveValue("=2+2");
    await expect(live.locator('[data-cell="B2"]')).toHaveText("0");
    await expect(live.locator('[data-cell="C2"]')).toHaveText("No cached value");
    await live.getByRole("button", {name: "Zoom in"}).click();
    await startAnnotating(page);
    const frame = previewFrame(page);
    await expect(frame.locator('[data-review-range="B2:C3"]')).toHaveCount(4);
    await frame.locator('[data-cell="B2"]').click();
    await annotationFrame(page).getByPlaceholder("Add a comment...").fill("Verify these expenses.");
    await annotationFrame(page).getByRole("button", {name: "Save"}).click();
    await expect.poll(async () => (await listThreadsOverApi(fixture, artifactId)).length).toBe(1);
    const [thread] = await listThreadsOverApi(fixture, artifactId);
    expect(thread?.anchor).toMatchObject({view: {
      scenarioId: "sheet-8", regionId: "sheet-8.b2", regionLabel: "B2:C3",
      state: {parameters: {range: "B2:C3", zoom: 110, edition: "text", partId: "sheet-8"}},
    }});
    await page.goto(`${url}&thread=${thread?.id}`);
    await expect(live.locator('[data-review-range="B2:C3"]')).toHaveCount(4);
    await startAnnotating(page);
    await expect(frame.locator('[data-review-part="sheet-8"][data-review-zoom="110"]')).toBeVisible();
    await expect(frame.locator('[data-review-range="B2:C3"]')).toHaveCount(4);
    await expect(frame.locator("[data-plannotator-marker]")).toHaveCount(1);
    await page.goto(`${url}&scenario=sheet-9`);
    await expect(page.getByRole("status").filter({hasText: "Location unavailable"})).toBeVisible();
  } finally {
    await stopBrowserFixture(fixture);
    await rm(directory, {recursive: true, force: true});
  }
});
