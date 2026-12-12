"""Read only in-memory package members. Never extract archives or activate relationships."""

import io
import os
import posixpath
import re
import stat
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

MIB = 1024 * 1024
MAIN = {
    ".docx": ("word/document.xml", "wordprocessingml.document", "document"),
    ".xlsx": ("xl/workbook.xml", "spreadsheetml.sheet", "spreadsheet"),
    ".pptx": ("ppt/presentation.xml", "presentationml.presentation", "presentation"),
}
ACTIVE = re.compile(
    r"macroenabled|vbaproject|activex|oleobject|externallink|macrosheet|"
    r"connections\.xml|/querytables/|/altchunk|/afchunk|/attachedtemplate|/customui/",
    re.IGNORECASE,
)


def read_file(path: Path, limit: int) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError("Input must be a bounded regular file")
        data = stream.read(limit + 1)
        if len(data) != info.st_size:
            raise ValueError("File changed while reading")
        return data


def clean(value: str) -> str:
    return "".join(c for c in value if c in "\n\t" or unicodedata.category(c) not in {"Cc", "Cf", "Cs"})


def label(value: str, maximum=90) -> str:
    return " ".join(clean(value).split())[:maximum]


class LimitedTree(ET.TreeBuilder):
    depth = 0
    nodes = 0

    def doctype(self, *_):
        raise ValueError("Document types and entities are disabled")

    def start(self, tag, attrs):
        self.depth += 1
        self.nodes += 1
        if self.depth > 96 or self.nodes > 150_000 or len(attrs) > 128:
            raise ValueError("XML complexity limit exceeded")
        return super().start(tag, attrs)

    def end(self, tag):
        self.depth -= 1
        return super().end(tag)


def xml(data: bytes):
    if len(data) > 6 * MIB:
        raise ValueError("XML part exceeds 6 MiB")
    # Reject alternate encodings and DTDs before feeding Expat any declarations.
    data.decode("utf-8-sig")
    if b"\0" in data or b"<!DOCTYPE" in data or b"<!ENTITY" in data:
        raise ValueError("Unsupported XML encoding or entity declaration")
    return ET.fromstring(data, parser=ET.XMLParser(encoding="utf-8", target=LimitedTree()))


def part_name(name):
    if (
        len(name) > 512
        or re.search(r"[\\:%?#\x00-\x1f]", name)
        or any(piece in {"", ".", ".."} for piece in name.split("/"))
    ):
        raise ValueError("Unsafe package member")
    return name


class Package:
    def __init__(self, raw: bytes, suffix: str):
        self.main, expected, self.kind = MAIN[suffix]
        self.warnings = set()
        self.parts = {}
        total = 0
        seen = set()
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            if len(archive.filelist) > 4096:
                raise ValueError("Too many package members")
            for info in archive.infolist():
                name = part_name(info.orig_filename.removesuffix("/"))
                total += info.file_size
                if (
                    info.file_size > 16 * MIB
                    or total > 48 * MIB
                    or info.file_size > 200 * max(info.compress_size, 1)
                ):
                    raise ValueError("Package expansion limit exceeded")
                if (
                    name.casefold() in seen
                    or info.flag_bits & 1
                    or stat.S_ISLNK(info.external_attr >> 16)
                    or info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                ):
                    raise ValueError("Ambiguous, encrypted or unsupported package member")
                seen.add(name.casefold())
                if ACTIVE.search("/" + name):
                    raise ValueError("Active content and external data are disabled")
                if "/embeddings/" in name.lower():
                    self.warnings.add("Embedded packages are omitted from the preview.")
                if not info.is_dir():
                    self.parts[name] = archive.read(info)
        types = self.tree("[Content_Types].xml")
        expected_type = f"application/vnd.openxmlformats-officedocument.{expected}.main+xml"
        if [t.get("ContentType") for t in types if t.get("PartName") == "/" + self.main] != [expected_type]:
            raise ValueError("File type does not match a supported Office document")
        if any(ACTIVE.search(t.get("ContentType", "")) for t in types):
            raise ValueError("Active content is disabled")
        for name in self.parts:
            if name.endswith(".rels"):
                for rel in self.tree(name):
                    target = rel.get("Target", "")
                    if (
                        rel.get("TargetMode", "Internal") != "Internal"
                        or ACTIVE.search(rel.get("Type", ""))
                        or target.startswith("//")
                        or ":" in target
                        or "\\" in target
                    ):
                        raise ValueError("Active or external relationships are disabled")

    def tree(self, name):
        if name not in self.parts:
            raise ValueError("Missing package part")
        return xml(self.parts[name])

    def linked(self, nodes, kind):
        folder, filename = self.main.split("/")
        relations = {}
        for rel in self.tree(f"{folder}/_rels/{filename}.rels"):
            rid = rel.get("Id")
            if not rid or rid in relations:
                raise ValueError("Ambiguous relationship")
            relations[rid] = rel
        used = set()
        for node in nodes:
            rid = node.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
            if rid not in relations or not relations[rid].get("Type", "").endswith("/" + kind):
                raise ValueError("Unsupported or missing Office relationship")
            target = relations[rid].get("Target", "")
            name = part_name(target[1:] if target.startswith("/") else posixpath.join(folder, target))
            if not name.startswith(folder + "/") or name in used:
                raise ValueError("Invalid or repeated Office part")
            used.add(name)
            yield node, self.tree(name)
