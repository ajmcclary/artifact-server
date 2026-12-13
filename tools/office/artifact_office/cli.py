"""Create a new publication tree locally. This command never uploads files."""

import argparse
import hashlib
import html as html_entities
import json
import re
import resource
import signal
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from xml.etree.ElementTree import ParseError

from .content import extract, printed_parts
from .package import MAIN, MIB, Package, label, read_file
from .viewer import render

PRINTED_TEXT = "The text edition follows the printed pages. Reading order and table formatting can differ."

VERSION = "1.0.0"


def restrict():
    # The helper is a single-purpose process. Never launch a converter or use a socket.
    def audit(event, _args):
        if event.startswith(("socket.", "subprocess.", "os.exec", "os.spawn", "os.system", "os.fork")):
            raise PermissionError("Offline preparation only")

    sys.addaudithook(audit)
    for key, limit in [(resource.RLIMIT_CPU, 25), (resource.RLIMIT_FSIZE, 64 * MIB)]:
        soft, hard = resource.getrlimit(key)
        bound = min(n for n in (soft, hard, limit) if n != resource.RLIM_INFINITY)
        resource.setrlimit(key, (bound, bound))
    if sys.platform == "linux":
        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        bound = 512 * MIB if hard == resource.RLIM_INFINITY else min(hard, 512 * MIB)
        resource.setrlimit(resource.RLIMIT_AS, (bound, bound))
    deadline = time.monotonic() + 30

    def check_limits(_signum, _frame):
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if sys.platform != "darwin":
            rss *= 1024
        if time.monotonic() > deadline or rss > 384 * MIB:
            raise ValueError("Preparation exceeded its time or memory budget")

    signal.signal(signal.SIGALRM, check_limits)
    signal.setitimer(signal.ITIMER_REAL, 0.1, 0.1)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def store_json(path, value):
    data = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()
    if len(data) > MIB:
        raise ValueError("Metadata exceeds 1 MiB. Prepare fewer files.")
    path.write_bytes(data)


def metadata(path):
    return json.loads(read_file(path, MIB))


def read_branding(source, digest):
    record = metadata(source.with_suffix(source.suffix + ".build.json"))
    if (
        record["sha256"] != digest
        or not record["kind"].startswith("generated-")
        or record["structure"]["passed"] is not True
    ):
        raise ValueError("Branding build record does not match this candidate")
    return record


def companions(source, digest, folder, parts, kind):
    # Trusted producer adapters must opt in. No external renderer gets the source.
    pdf = read_file(source.with_suffix(".pdf"), 24 * MIB)
    info = metadata(source.with_suffix(".pdf.build.json"))
    if (
        not pdf.startswith(b"%PDF-")
        or info["kind"] != "supplementary-office-preview"
        or info["sha256"] != sha(pdf)
        or info["source_sha256"] != digest
    ):
        raise ValueError("PDF does not match this source")
    (folder / "print.pdf").write_bytes(pdf)
    thumbnail = read_file(source.with_suffix(".png"), 2 * MIB)
    if not thumbnail.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Invalid thumbnail")
    (folder / "thumbnail.png").write_bytes(thumbnail)
    font_list = info.get("fonts", [])
    if not isinstance(font_list, list) or len(font_list) > 128:
        raise ValueError("Invalid font report")
    fonts = [label(name) for name in font_list]
    renderers = [label(info["renderer"], 180)]
    pages = source.parent / "pages.json"
    if kind == "spreadsheet" or not pages.exists():
        return renderers, [], fonts, None
    images = metadata(pages)
    printed = None
    text = images.get("text")
    if text is not None and (
        not isinstance(text, list)
        or len(text) != len(images["pages"])
        or not all(isinstance(page, str) and len(page) <= 65_536 for page in text)
    ):
        raise ValueError("Printed text must hold one string per page")
    if images["pdfSha256"] != sha(pdf):
        raise ValueError("Printed pages do not match this PDF")
    if len(images["pages"]) != len(parts):
        # A document whose printed pages do not follow its explicit breaks may still be reviewed
        # page by page, from the text its producer extracted for each printed page.
        if kind != "document" or text is None or len(text) > 200:
            raise ValueError("Printed and semantic parts do not match")
        printed = printed_parts(text)
    paths = []
    for i, expected in enumerate(images["pages"], 1):
        name = f"page-{i:02d}.png"
        data = read_file(source.parent / name, 8 * MIB)
        if not data.startswith(b"\x89PNG\r\n\x1a\n") or sha(data) != expected:
            raise ValueError("Mismatched page image")
        (folder / name).write_bytes(data)
        paths.append(name)
    renderers.append(label(images["renderer"]))
    return renderers, paths, fonts, printed


def prepare(source, destination, branding):
    suffix = source.suffix.lower()
    if suffix not in MAIN:
        raise ValueError("Select DOCX, XLSX or PPTX documents")
    data = read_file(source, 32 * MIB)
    digest = sha(data)
    package = Package(data, suffix)
    parts, default = extract(package)
    kind = package.kind
    title = label(source.stem)
    item_id = (
        re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "office-" + sha(source.name.encode())[:12]
    )
    renderers = [f"artifact-office-prepare {VERSION}"]
    if branding:
        record = read_branding(source, digest)
        item_id = record["recipe"]
        if not re.fullmatch("[a-z0-9][a-z0-9-]{0,89}", item_id):
            raise ValueError("Invalid recipe ID")
        html_file = source.with_suffix(".html")
        if html_file.exists():
            # Only the title is read. Never copy producer scripts, CSS or fonts.
            title_bytes = read_file(html_file, 16 * MIB)
            if metadata(source.with_suffix(".html.build.json"))["sha256"] != sha(title_bytes):
                raise ValueError("HTML does not match its build record")
            match = re.search(r"<title>([^<]+)</title>", title_bytes[:4096].decode("utf-8", "ignore"))
            if match:
                title = label(html_entities.unescape(match[1]))
        renderers.append("Branding Center " + label(record["tool_version"]))
    if not title or item_id == "artifact-server-previews":
        raise ValueError("Missing title or reserved item ID")
    folder = destination / item_id
    if folder.exists():
        raise ValueError("Duplicate item ID. Use distinct file stems.")
    folder.mkdir()
    original = "original" + suffix
    (folder / original).write_bytes(data)
    related = [
        {"role": "original", "title": f"Original {suffix[1:].upper()}", "path": f"{item_id}/{original}"}
    ]
    images = []
    fonts = []
    printed = None
    if branding:
        tools, images, fonts, printed = companions(source, digest, folder, parts, kind)
        if printed is not None:
            parts, default = printed, 0
            package.warnings.add(PRINTED_TEXT)
        renderers.extend(tools)
        related.append({"role": "pdf", "title": "Print edition", "path": f"{item_id}/print.pdf"})
    unit = {"document": "Page", "presentation": "Slide", "spreadsheet": "Sheet"}[kind]
    warnings = sorted(package.warnings)
    html = render(kind, title, parts, default, unit, images, warnings, branding)
    if len(html) > 4 * MIB:
        raise ValueError("HTML exceeds the 4 MiB Review limit")
    (folder / "index.html").write_bytes(html)
    capabilities = ["interactive", "inspect", "annotate", "download"]
    if kind == "presentation":
        capabilities.append("present")
    item = {
        "id": item_id,
        "title": title,
        "section": "Illustrative candidates" if branding else "Office",
        "kind": kind,
        "related": related,
        "path": f"{item_id}/index.html",
        "capabilities": capabilities,
        "description": ("Illustrative candidate. " if branding else "") + " ".join(warnings),
        "references": [f"{unit.lower()}:{part.title}" for part in parts[:128]],
    }
    if branding:
        item["thumbnail"] = f"{item_id}/thumbnail.png"
    view = {
        "viewId": f"office/{item_id}",
        "label": title,
        "interactive": True,
        "path": item["path"],
        "sourceRef": {"path": related[0]["path"]},
        "defaultScenarioId": parts[default].id,
        "parameters": [],
        "scenarioLabel": unit,
        "scenarios": [{"scenarioId": p.id, "label": p.title, "props": {"partId": p.id}} for p in parts],
    }
    outputs = {f"{item_id}/{p.name}": sha(p.read_bytes()) for p in sorted(folder.iterdir())}
    provenance = {
        "id": item_id,
        "original": related[0]["path"],
        "sourceSha256": digest,
        "renderers": renderers,
        "outputs": outputs,
        "fidelity": (
            "printed page text + supplementary print images"
            if printed is not None
            else "semantic + supplementary print images" if images else "semantic"
        ),
        "fonts": {"pdfFonts": fonts, "substitution": "Not assessed"},
        "limitations": warnings,
        "acceptance": "unverified",
    }
    if branding:
        if not re.fullmatch("[a-f0-9]{64}", record["recipe_input_sha256"]):
            raise ValueError("Invalid recipe hash")
        provenance["recipeInputSha256"] = record["recipe_input_sha256"]
        provenance["templateVersion"] = label(record["template_version"])
    return item, view, provenance


def run(args):
    title = label(args.title)
    if not title or len(args.files) > 32:
        raise ValueError("Supply a title and at most 32 files")
    output = args.output.absolute()
    if output.exists() or output.is_symlink():
        raise ValueError("Destination already exists")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".office-") as tmp:
        stage = Path(tmp) / "publication"
        stage.mkdir()
        items, views, records = [], [], []
        size = 0
        for source in args.files:
            item, view, record = prepare(source, stage, args.branding)
            size += sum((stage / name).stat().st_size for name in record["outputs"])
            if size > 256 * MIB:
                raise ValueError("Publication exceeds 256 MiB")
            items.append(item)
            views.append(view)
            records.append(record)
        store_json(
            stage / "artifactserver.previews.json",
            {
                "format": "artifact-server.preview-source",
                "version": 3,
                "title": title,
                "items": items,
            },
        )
        store_json(
            stage / "artifactserver.views.json",
            {
                "format": "artifact-server.views",
                "version": 1,
                "views": views,
            },
        )
        store_json(stage / "office-provenance.json", {"version": 1, "items": records})
        stage.rename(output)
    print(json.dumps({"output": str(output), "items": records}))


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--output", required=True, type=Path, help="New publication directory")
    parser.add_argument("--title", default="Office review")
    parser.add_argument(
        "--branding", action="store_true", help="Include trusted Branding Center PDF and PNG companions"
    )
    parser.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    try:
        restrict()
        run(args)
    except (
        ValueError,
        ParseError,
        zipfile.BadZipFile,
        TypeError,
        KeyError,
        AttributeError,
        RecursionError,
        MemoryError,
        RuntimeError,
        OverflowError,
        OSError,
    ) as error:
        # Keep raw package names and other untrusted text out of terminal output.
        reason = label(str(error)) if type(error) is ValueError else "Unreadable or unsupported input"
        print(f"Office preparation failed. {reason}", file=sys.stderr)
        return 1
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
    return 0
