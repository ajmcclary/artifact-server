# Offline Office preparation

The Artifact Server CLI includes this helper in its local archive. On macOS or Linux with Python 3.12 or later, prepare a new folder from one or more files.

```sh
artifactserver prepare office --output review --title "Quarterly review" report.docx budget.xlsx deck.pptx
```

Preparation stops before publication. Inspect the new folder and its download files before sharing. An original may still contain hidden sheets, notes, tracked changes, links or embedded packages. Everyone who can read the artifact can download the original. For a narrower audience, prepare a separate sanitized edition.

The source entry point needs only the Python standard library.

```sh
python3.12 -I -B tools/office/prepare.py --output review report.docx budget.xlsx deck.pptx
```

To install the optional standalone command in a virtual environment, use `python3.12 -m pip install ./tools/office` and then `artifact-office-prepare` with the same options. Only wheel construction requires the pinned build dependency.

## Output and interaction

- Each input becomes a separate directory with a stable slug based on the file stem, a byte-identical `original.*` download and an `index.html` review page. File stems that map to duplicate names are refused. Changing an ordinary file's stem changes its item ID.
- The root has `artifactserver.previews.json` (v3), `artifactserver.views.json` (v1) and `office-provenance.json` with SHA-256 digests, renderer information and limitations. Use a CLI and server with v3 support. The first preview is the default entry on directory publication. Supply `--entry budget/index.html` to override it.
- Word text follows explicit breaks and section boundaries, with searchable headings, paragraphs and tables. A semantic page number may differ from a printed page number.
- Sheets use the saved sheet ID and cached values, including numeric zero. Missing cached results are flagged. Dates and number formats support a subset of Excel formats. Select cells with the keyboard, Shift-click or an A1 range such as `B2:C4`. The formula bar shows the first cell's saved expression or value.
- Presentations use the presentation order and native slide and object IDs. The text edition omits speaker notes, masters, charts and animation. Use Options for the sorter and presentation mode, arrow keys to navigate and Escape to exit.
- The existing Review page protocol captures the part, text or print edition, zoom and optional range. Regions such as `sheet-8.b2`, `slide-256.object-7` and `page-2.p-12` are scoped to the immutable source version. Reopen a saved comment to restore its location. A missing part or invalid range fails instead of substituting a different sheet, slide or page.

## Trusted producer companions

Use `--branding` only for trusted, locally generated Branding Center candidates. Keep each candidate in a separate folder. The helper reads the native build record, adjacent PDF and its build record, and the matching PNG thumbnail. It checks the native and print hashes and uses the stable recipe ID. If the adjacent HTML is present, it checks its build record and reads only the title. Do not publish the producer directory or its local build records.

Optional supplementary Word and PowerPoint images are named `page-01.png`, `page-02.png`, etc. A producer-supplied `pages.json` must contain `pdfSha256`, `renderer`, and an ordered `pages` array of SHA-256 hex digests, one per semantic part. A Word document whose printed pages do not follow its explicit breaks may instead list one digest per printed page with an ordered `text` array holding the text the producer extracted from each printed page. The text edition then follows the printed pages, and each page is named by its first line that is neither a letter-spaced eyebrow nor an all-capitals running head. Without `text`, a mismatch fails. PDF build records may include `fonts` as a list of embedded font names. Supplementary rendering does not establish native Office or accessibility acceptance.

## Boundaries

The helper reads archive members in memory, escapes extracted text and never runs macros, formulas, external converters or arbitrary producer code. Python audit hooks deny sockets and subprocesses during preparation. This is defense in depth within a dedicated process, not an OS security sandbox. Encrypted archives, external relationships, macro packages, traversal, duplicate names, symbolic links, unsupported compression, DTDs and unsafe expansion fail closed. Packages with unsupported content can still be published through the ordinary original-only file path.

Limits include 32 inputs, 32 MiB per input, 4,096 ZIP members, 16 MiB per member, 48 MiB expanded per archive, a 200-fold expansion ceiling per part, 6 MiB per parsed XML part, 200 visible parts per document, 30,000 rectangular cells across a workbook, 5,000 rows and 256 columns per sheet, and 4 MiB per HTML entry. Metadata files are limited to 1 MiB each. Payloads are limited to 256 MiB per batch. Preparation checks a 384 MiB peak memory budget and 30-second wall deadline, with a 25-second CPU limit. Linux also applies a 512 MiB address-space limit. The CLI kills an unresponsive helper after 35 seconds.

## Verification

```sh
python3.12 -I -B -m unittest discover -s tools/office/tests
pnpm exec vitest run tests/cli/prepare-office.test.ts
pnpm --filter @artifact-server/web exec vitest run src/review/workspace/scenario-office.test.ts
pnpm --filter @artifact-server/web build
pnpm exec playwright test tests/browser/office-review.spec.ts
```
