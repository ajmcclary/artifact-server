import {spawnSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";

import type {Command} from "commander";

interface OfficeOptions {
  readonly output: string;
  readonly title: string;
  readonly branding: boolean;
}

/** The publisher never opens OOXML. Preparation is an explicit, offline operation. */
export function configurePrepareOfficeCommand(program: Command): void {
  program
    .command("prepare")
    .description("Prepare local files for a later publication.")
    .command("office")
    .description("Create a new review folder from DOCX, XLSX and PPTX files without uploading.")
    .argument("<files...>", "native documents to include as downloadable originals")
    .requiredOption("--output <directory>", "new directory for previews, originals and hashes")
    .option("--title <title>", "collection title", "Office review")
    .option("--branding", "include trusted Branding Center PDF and PNG companions", false)
    .addHelpText("after", [
      "",
      "Requires Python 3.12 or later on macOS or Linux. Formulas use saved values.",
      "Review the originals for hidden sheets, comments and speaker notes before sharing.",
      "Example: artifactserver prepare office --output review report.docx budget.xlsx deck.pptx",
      "Publish separately with --entry <item-id>/index.html.",
    ].join("\n"))
    .action(prepareOffice);
}

function prepareOffice(files: readonly string[], options: OfficeOptions): void {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Office preparation requires macOS or Linux.");
  }
  const helper = fileURLToPath(new URL("../../tools/office/prepare.py", import.meta.url));
  const args = [
    "-I", "-B", helper,
    "--output", path.resolve(options.output),
    `--title=${options.title}`,
    ...(options.branding ? ["--branding"] : []),
    "--", ...files.map((file) => path.resolve(file)),
  ];
  for (const python of ["python3.12", "python3"]) {
    const result = spawnSync(python, args, {
      encoding: "utf8",
      env: {HOME: process.env["HOME"], PATH: process.env["PATH"]},
      maxBuffer: 2 * 1024 * 1024,
      timeout: 35_000,
      killSignal: "SIGKILL",
    });
    if (result.error && "code" in result.error && result.error.code === "ENOENT") continue;
    if (result.error || result.status !== 0) {
      const diagnostic = result.stderr?.trim();
      throw new Error(diagnostic?.startsWith("Office preparation failed.")
        ? diagnostic
        : "Office preparation failed. Check Python 3.12+, the input files and the preparation limits.");
    }
    process.stdout.write(result.stdout);
    return;
  }
  throw new Error("Office preparation requires python3.12 or python3 on PATH.");
}
