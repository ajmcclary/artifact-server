"""Assemble a portable viewer with the same adapter in direct and sandboxed previews."""

from html import escape
from pathlib import Path
from string import Template

ASSETS = Path(__file__).resolve().parent


def render(kind, title, parts, default, unit, images, warnings, branding):
    controls = ""
    if images:
        controls += '<button id="edition" class="check" aria-pressed="false">Text edition</button>'
    if kind == "presentation":
        controls += (
            '<button id="sort" class="check" aria-pressed="false">Sorter</button>'
            '<button id="present" class="check">Present</button>'
        )
    if kind == "spreadsheet":
        controls += (
            '<button id="formulabar" class="check" aria-pressed="true">Formula bar</button>'
            '<button id="grid" class="check" aria-pressed="true">Gridlines</button>'
            '<button id="compact" class="check" aria-pressed="false">Compact rows</button>'
        )
    links = (
        '<a download href="original.'
        + {
            "document": "docx",
            "spreadsheet": "xlsx",
            "presentation": "pptx",
        }[kind]
        + '" class="outline">Download original</a>'
    )
    if branding:
        links += '<a class="outline" href="print.pdf" target="_blank" rel="noopener noreferrer">Open PDF</a>'
    tabs, sections = [], []
    for i, part in enumerate(parts):
        caption = escape(part.title)
        img = f'<img width="150" alt="" loading="lazy" src="{images[i]}">' if images else ""
        if kind == "presentation":
            caption = f"{i + 1} · {caption}"
            if not img:
                img = f'<span class="miniature">{escape(part.title)}</span>'
        tabs.append(f'<button data-target="{part.id}">{img}<span>{caption}</span></button>')
        visual = ""
        if images:
            visual = f'<img class="print" alt="{caption}" src="{images[i]}">'
        sections.append(
            f'<section data-review-part="{part.id}" data-review-region="{part.id}"'
            f' aria-label="{caption}">{visual}<div class="text">{part.html}</div></section>'
        )
    picker = ""
    if kind == "spreadsheet":
        picker = '<select id="part" aria-label="Sheet">' + "".join(
            f'<option value="{part.id}">{escape(part.title)}</option>' for part in parts
        ) + "</select>"
    template = Template((ASSETS / "viewer.html").read_text())
    return template.substitute(
        title=escape(title),
        unit=unit,
        kind=kind,
        default=parts[default].id,
        tabs="".join(tabs),
        candidate="Illustrative candidate" if branding else "Saved preview",
        controls=controls,
        picker=picker,
        warnings=escape(" ".join(warnings)),
        links=links,
        sections="".join(sections),
        css=(ASSETS / "viewer.css").read_text(),
        script=(ASSETS / "viewer.js").read_text(),
    ).encode()
