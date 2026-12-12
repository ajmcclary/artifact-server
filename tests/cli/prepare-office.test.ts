import {createHash} from "node:crypto";
import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

import {Command} from "commander";
import {Effect} from "effect";
import {strToU8, zipSync} from "fflate";
import {afterEach, beforeEach, expect, test} from "vitest";
import {z} from "zod";

import {configurePrepareOfficeCommand} from "../../src/cli/prepare-office-command.js";
import {prepareFilePublication} from "../../src/client/file-publication-client.js";
import {createManifest} from "../../src/manifest/create-manifest.js";
import {parsePreviewSource} from "../../src/manifest/preview-index.js";
import {readViewsDocument} from "../../src/manifest/views-document.js";

let root: string;
beforeEach(async () => {root = await mkdtemp(path.join(tmpdir(), "office-preparation-"));});
afterEach(async () => {await rm(root, {force: true, recursive: true});});

function prepare(...sources: string[]) {
  const command = new Command();
  configurePrepareOfficeCommand(command);
  return command.parseAsync(["prepare", "office", "--output", path.join(root, "review"), ...sources], {from: "user"});
}

function archive(extra: Readonly<Record<string, Uint8Array>> = {}) {
  return zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Review &lt;script&gt;\u202e</w:t></w:r></w:p></w:body></w:document>'),
    ...extra,
  });
}

test("DSN-015-B: local Office preparation preserves the original and produces a valid review edition", async () => {
  const inputPath = path.join(root, "review");
  const source = path.join(root, "Case report.docx");
  const bytes = archive();
  await writeFile(source, bytes);
  await prepare(source);
  const {publication} = await Effect.runPromise(prepareFilePublication({
    inputPath, entryPath: "case-report/index.html", target: {kind: "new_artifact", accessSetting: "account_required", tags: []},
  }));
  const manifest = createManifest(publication);
  const readText = (file: string) => readFile(path.join(inputPath, file), "utf8");
  const draft = parsePreviewSource(await readText("artifactserver.previews.json"), manifest.entries.map(entry => entry.path));
  expect(draft.items).toMatchObject([{kind: "document", id: "case-report",
    related: [{role: "original", path: "case-report/original.docx"}]}]);
  expect(readViewsDocument(await readText("artifactserver.views.json"), manifest.entries))
    .toMatchObject({status: "valid", views: [{defaultScenarioId: "page-1", interactive: true}]});
  const digest = createHash("sha256").update(bytes).digest("hex");
  expect(manifest.entries.find(entry => entry.path.endsWith(".docx"))).toMatchObject({sha256: digest, disposition: "attachment"});
  const provenance = z.object({items: z.array(z.object({sourceSha256: z.string(), outputs: z.record(z.string(), z.string())}))})
    .parse(JSON.parse(await readText("office-provenance.json")));
  const html = await readText("case-report/index.html");
  expect(html).toContain("Review &lt;script&gt;");
  expect(html).not.toContain("\u202e");
  expect(provenance.items[0]).toMatchObject({sourceSha256: digest, outputs: {
    "case-report/index.html": createHash("sha256").update(html).digest("hex"),
  }});
  await expect(prepare(source)).rejects.toThrow(/already exists/u);
});

test("DSN-015-F: an unsafe member, expansion, active content or external reference aborts the whole batch", async () => {
  const good = path.join(root, "good.docx");
  await writeFile(good, archive());
  const cases = [
    archive({"../escaped": strToU8("write")}),
    archive({"word/vbaProject.bin": strToU8("active")}),
    archive({"word/bomb.dat": new Uint8Array(2_000_000)}),
    archive({"word/document.xml": strToU8('<!DOCTYPE root [<!ENTITY x SYSTEM "file:///etc/passwd">]><root>&x;</root>')}),
    archive({"word/_rels/document.xml.rels": strToU8('<Relationships><Relationship TargetMode="External" Target="https://example.invalid/file"/></Relationships>')}),
  ];
  await Promise.all(cases.map(async (hostile, index) => {
    const bad = path.join(root, `bad-${index}.docx`);
    await writeFile(bad, hostile);
    await expect(prepare(good, bad)).rejects.toThrow(/Office preparation failed/u);
  }));
  expect((await readdir(root)).toSorted()).toEqual([...cases.map((_, i) => `bad-${i}.docx`), "good.docx"]);
});
