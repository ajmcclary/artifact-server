"""Black-box checks for the portable executable, independent of server fixtures."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

HELPER = Path(__file__).resolve().parents[1] / "prepare.py"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"


class PrepareTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def deck(self, order=(302, 256)):
        source = self.root / "Example slides.pptx"
        with zipfile.ZipFile(source, "w") as deck:
            deck.writestr(
                "[Content_Types].xml",
                (
                    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-'
                    'officedocument.presentationml.presentation.main+xml"/></Types>'
                ),
            )
            deck.writestr(
                "_rels/.rels",
                (
                    f'<Relationships xmlns="{PACKAGE}"><Relationship Id="main" Type="{OFFICE}/officeDocument" '
                    'Target="ppt/presentation.xml"/></Relationships>'
                ),
            )
            presentation = "http://schemas.openxmlformats.org/presentationml/2006/main"
            drawing = "http://schemas.openxmlformats.org/drawingml/2006/main"
            deck.writestr(
                "ppt/presentation.xml",
                (
                    f'<presentation xmlns="{presentation}" xmlns:r="{OFFICE}"><sldIdLst>'
                    + "".join(f'<sldId id="{number}" r:id="slide{i}"/>' for i, number in enumerate(order))
                    + "</sldIdLst></presentation>"
                ),
            )
            deck.writestr(
                "ppt/_rels/presentation.xml.rels",
                (
                    f'<Relationships xmlns="{PACKAGE}">'
                    + "".join(
                        f'<Relationship Id="slide{i}" Type="{OFFICE}/slide" Target="slides/slide{i}.xml"/>'
                        for i in range(len(order))
                    )
                    + "</Relationships>"
                ),
            )
            for i, number in enumerate(order):
                deck.writestr(
                    f"ppt/slides/slide{i}.xml",
                    (
                        f'<sld xmlns="{presentation}" xmlns:a="{drawing}"><cSld><spTree><sp>'
                        '<nvSpPr><cNvPr id="14"/><nvPr><ph type="title"/></nvPr></nvSpPr>'
                        f"<txBody><a:p><a:r><a:t>Item {number} &amp; &lt;script&gt;</a:t></a:r></a:p></txBody>"
                        "</sp></spTree></cSld></sld>"
                    ),
                )
            deck.writestr("ppt/notesSlides/notesSlide1.xml", "<notes>Internal presenter notes</notes>")
        return source

    def document(self):
        source = self.root / "Training guide.docx"
        word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

        def paragraph(style, text):
            return f'<w:p><w:pPr><w:pStyle w:val="{style}"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>'

        with zipfile.ZipFile(source, "w") as document:
            document.writestr(
                "[Content_Types].xml",
                (
                    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-'
                    'officedocument.wordprocessingml.document.main+xml"/></Types>'
                ),
            )
            document.writestr(
                "_rels/.rels",
                (
                    f'<Relationships xmlns="{PACKAGE}"><Relationship Id="main" Type="{OFFICE}/officeDocument" '
                    'Target="word/document.xml"/></Relationships>'
                ),
            )
            document.writestr(
                "word/document.xml",
                (
                    f'<w:document xmlns:w="{word}"><w:body>'
                    + paragraph("CoverSectionLabel", "D O CU ME NTAT I O N  P RO G RA M")
                    + paragraph("Heading2", "Audience")
                    + paragraph("Title", "Training   Guide")
                    + "</w:body></w:document>"
                ),
            )
        return source

    def test_names_word_pages_by_title_not_cover_eyebrow(self):
        result = self.invoke(self.document())
        self.assertEqual(result.returncode, 0, result.stderr)
        view = json.loads((self.root / "out" / "artifactserver.views.json").read_text())["views"][0]
        self.assertEqual([s["label"] for s in view["scenarios"]], ["Page 1 · Training Guide"])

    def branded(self, source, printed, text=None):
        """Add trusted Branding Center companions whose printed pages differ from the Word sections."""
        digest = lambda data: hashlib.sha256(data).hexdigest()
        native = source.read_bytes()
        pdf = b"%PDF-1.7\n% printed edition\n"
        png = b"\x89PNG\r\n\x1a\n" + b"thumbnail"
        source.with_suffix(".docx.build.json").write_text(json.dumps({
            "sha256": digest(native), "kind": "generated-docx", "structure": {"passed": True},
            "recipe": "word-training-guide-library", "tool_version": "1.1.0",
            "recipe_input_sha256": "a" * 64, "template_version": "2.1.0",
        }))
        source.with_suffix(".pdf").write_bytes(pdf)
        source.with_suffix(".pdf.build.json").write_text(json.dumps({
            "kind": "supplementary-office-preview", "sha256": digest(pdf), "source_sha256": digest(native),
            "renderer": "Test renderer",
        }))
        source.with_suffix(".png").write_bytes(png)
        pages = []
        for number in range(1, printed + 1):
            image = b"\x89PNG\r\n\x1a\n" + f"page {number}".encode()
            (source.parent / f"page-{number:02d}.png").write_bytes(image)
            pages.append(digest(image))
        record = {"pdfSha256": digest(pdf), "renderer": "Test pages", "pages": pages}
        if text is not None:
            record["text"] = text
        (source.parent / "pages.json").write_text(json.dumps(record))
        return source

    def test_names_printed_pages_past_eyebrows_and_running_heads(self):
        source = self.branded(self.document(), 2, [
            "D O CU ME NTAT I O N  P RO G RA M\nTraining Guide\nTemplate Library",
            "ARKCASE TRAINING GUIDES DEMO-HOW-001\nProcedure\nOpen the New menu & <save>.",
        ])
        result = self.invoke("--branding", source)
        self.assertEqual(result.returncode, 0, result.stderr)
        out = self.root / "out"
        view = json.loads((out / "artifactserver.views.json").read_text())["views"][0]
        self.assertEqual([s["label"] for s in view["scenarios"]], ["Page 1 · Training Guide", "Page 2 · Procedure"])
        html = (out / "word-training-guide-library/index.html").read_text()
        self.assertIn('data-review-region="page-2.p-3">Open the New menu &amp; &lt;save&gt;.</p>', html)
        record = json.loads((out / "office-provenance.json").read_text())["items"][0]
        self.assertEqual(record["fidelity"], "printed page text + supplementary print images")
        self.assertIn("The text edition follows the printed pages.", " ".join(record["limitations"]))

    def test_refuses_mismatched_printed_pages_without_their_text(self):
        self.assertNotEqual(self.invoke("--branding", self.branded(self.document(), 2)).returncode, 0)
        self.assertFalse((self.root / "out").exists())

    def invoke(self, *files, destination="out"):
        return subprocess.run(
            [sys.executable, "-I", "-B", HELPER, "--output", self.root / destination, *files],
            capture_output=True,
            timeout=40,
            text=True,
            check=False,
        )

    def test_preserves_native_order_ids_and_bytes_without_copying_notes(self):
        source = self.deck()
        original = source.read_bytes()
        result = self.invoke(source)
        self.assertEqual(result.returncode, 0, result.stderr)
        out = self.root / "out"
        item = json.loads(result.stdout)["items"][0]
        self.assertEqual(item["sourceSha256"], hashlib.sha256(original).hexdigest())
        self.assertEqual((out / item["original"]).read_bytes(), original)
        html = (out / "example-slides/index.html").read_text()
        self.assertIn('data-review-region="slide-302.object-14"', html)
        self.assertIn("Item 302 &amp; &lt;script&gt;", html)
        self.assertNotIn("Internal presenter notes", html)
        view = json.loads((out / "artifactserver.views.json").read_text())["views"][0]
        self.assertEqual([s["scenarioId"] for s in view["scenarios"]], ["slide-302", "slide-256"])
        self.assertEqual(self.invoke(source, destination="again").returncode, 0)
        for relative, digest in item["outputs"].items():
            self.assertEqual(
                hashlib.sha256((self.root / "again" / relative).read_bytes()).hexdigest(), digest
            )

    def test_refuses_duplicate_slide_ids_and_duplicate_file_slugs(self):
        self.assertNotEqual(self.invoke(self.deck((256, 256))).returncode, 0)
        source = self.deck()
        duplicate = self.root / "example-slides.pptx"
        duplicate.write_bytes(source.read_bytes())
        self.assertNotEqual(self.invoke(source, duplicate).returncode, 0)
        self.assertFalse((self.root / "out").exists())

    def test_refuses_symbolic_link_and_overflow_without_writing_destination(self):
        link = self.root / "alias.pptx"
        link.symlink_to(self.deck())
        self.assertNotEqual(self.invoke(link).returncode, 0)
        self.assertNotEqual(self.invoke(self.deck(range(256, 457))).returncode, 0)
        self.assertFalse((self.root / "out").exists())


class PageNameTests(unittest.TestCase):
    def test_skips_letter_spaced_eyebrows_and_capital_running_heads(self):
        sys.path.insert(0, str(HELPER.parent))
        from artifact_office.content import page_name

        self.assertEqual(page_name(["A R KC A S E T R A I N I N G", "ARKCASE GUIDES", "Walkthrough"]), "Walkthrough")
        self.assertEqual(page_name(["APPENDIX"]), "APPENDIX")
        self.assertEqual(page_name(["Budget at a glance", "Q3"]), "Budget at a glance")
        self.assertEqual(page_name([]), "")


if __name__ == "__main__":
    unittest.main()
