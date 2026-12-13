"""Project native content onto named HTML parts. Native markup is never emitted."""

import re
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from html import escape

from .package import MIB, clean, label


@dataclass
class Part:
    id: str
    title: str
    html: str


def text(node):
    return clean("".join(t.text or "" for t in node.iterfind(".//{*}t")))


def word(package):
    body = package.tree(package.main).find("{*}body")
    if body is None:
        raise ValueError("Missing document body")
    pages = []
    fragments = []
    headings = []
    paragraph = 0

    def finish():
        if fragments:
            number = len(pages) + 1
            name = min(headings)[2] if headings else None
            title = f"Page {number}" + (f" · {name}" if name else "")
            pages.append(Part(f"page-{number}", label(title), "".join(fragments)))
            headings.clear()
            fragments.clear()

    def paragraph_html(p):
        nonlocal paragraph
        value = clean(
            "".join(
                (n.text or "") if n.tag.endswith("}t") else " "
                for n in p.iter()
                if n.tag.endswith(("}t", "}tab", "}br"))
            )
        ).strip()
        if not value:
            return ""
        style = p.find("{*}pPr/{*}pStyle")
        name = next(iter(style.attrib.values()), "").lower() if style is not None else ""
        tag = "p"
        if name in {"title", "covertitle"}:
            tag = "h1"
        elif name.startswith("heading") or name == "coversectionlabel":
            tag = "h" + str(min(6, int(name[-1]) + 1) if name[-1:] in "12345" else 2)
        if tag != "p" and name != "coversectionlabel":
            # A page is named by its most important heading: the title, then the highest level.
            # Cover eyebrows (letter-spaced labels such as "DOCUMENTATION PROGRAM") never name it.
            headings.append((int(tag[1]), len(headings), label(" ".join(value.split()), 55)))
        paragraph += 1
        region = f"page-{len(pages) + 1}.p-{paragraph}"
        return f'<{tag} data-review-region="{region}">{escape(value)}</{tag}>'

    def blocks(parent):
        for node in parent:
            if node.tag.endswith(("}p", "}tbl")):
                yield node
            elif node.tag.endswith(("}sdt", "}sdtContent", "}customXml", "}ins")):
                yield from blocks(node)

    def render(node):
        if node.tag.endswith("}p"):
            return paragraph_html(node)
        rows = []
        for row in node.findall("{*}tr"):
            tag = "th" if row.find("{*}trPr/{*}tblHeader") is not None else "td"
            cells = []
            for cell in row.findall("{*}tc"):
                content = "".join(render(child) for child in blocks(cell))
                cells.append(f"<{tag}>{content}</{tag}>")
            rows.append("<tr>" + "".join(cells) + "</tr>")
        return "<table>" + "".join(rows) + "</table>"

    for block in blocks(body):
        if block.find("{*}pPr/{*}pageBreakBefore") is not None:
            finish()
        rendered = render(block)
        if rendered:
            fragments.append(rendered)
        if block.find("{*}pPr/{*}sectPr") is not None or any(
            "page" in br.attrib.values() for br in block.iterfind(".//{*}br")
        ):
            finish()
    finish()
    package.warnings.add(
        "Text follows explicit breaks. Automatic pagination, drawings and page furniture may differ."
    )
    return pages, 0


def letter_spaced(line):
    tokens = line.split()
    return len(tokens) >= 4 and sum(len(token) <= 2 for token in tokens) / len(tokens) > 0.5


def capitals(line):
    letters = [c for c in line if c.isalpha()]
    return len(letters) > 3 and all(c.isupper() for c in letters)


def page_name(lines):
    """The line a printed page is named by.

    Cover eyebrows such as "D O C U M E N T A T I O N" come out of a PDF letter-spaced, and running
    heads such as "ARKCASE TRAINING GUIDES" repeat on every page. Neither names the page, so the
    first line that is neither wins; a page with nothing else keeps its first line.
    """
    return next((line for line in lines if not letter_spaced(line) and not capitals(line)), lines[0] if lines else "")


def printed_parts(pages):
    """Parts that follow printed pages, from the text a trusted producer extracted for each page."""
    parts = []
    for number, text in enumerate(pages, 1):
        lines = [" ".join(clean(line).split()) for line in text.splitlines() if clean(line).strip()]
        name = page_name(lines)
        title = label(f"Page {number}" + (f" · {name[:50]}" if name else ""))
        body = "".join(
            f'<p data-review-region="page-{number}.p-{n}">{escape(line)}</p>' for n, line in enumerate(lines, 1)
        )
        parts.append(Part(f"page-{number}", title, body or "<p>See print edition for this page.</p>"))
    return parts


def numeric_id(value):
    if not re.fullmatch("[1-9][0-9]{0,9}", value or ""):
        raise ValueError("Invalid sheet, slide or object ID")
    return value


def powerpoint(package):
    nodes = package.tree(package.main).findall("{*}sldIdLst/{*}sldId")
    slides = []
    for node, root in package.linked(nodes, "slide"):
        if root.get("show") in {"0", "false"}:
            package.warnings.add("Hidden slides are omitted.")
            continue
        part_id = "slide-" + numeric_id(node.get("id"))
        objects = []
        ids = set()
        title = ""
        for shape in root.iter():
            if not shape.tag.endswith(("}sp", "}graphicFrame")):
                continue
            key = shape.find("./*/{*}cNvPr")
            if key is None:
                raise ValueError("Missing object ID")
            region = part_id + ".object-" + numeric_id(key.get("id"))
            if region in ids:
                raise ValueError("Duplicate slide object")
            ids.add(region)
            ph = shape.find("./*/{*}nvPr/{*}ph")
            is_title = ph is not None and ph.get("type") in {"title", "ctrTitle"}
            lines = [text(p) for p in shape.iterfind(".//{*}p")]
            if not any(lines):
                continue
            if not title or is_title:
                title = label(" ".join(lines), 60)
            table = shape.find(".//{*}tbl")
            if table is not None:
                rows = []
                for row in table.findall("{*}tr"):
                    cells = "".join(f"<td>{escape(text(c))}</td>" for c in row.findall("{*}tc"))
                    rows.append(f"<tr>{cells}</tr>")
                content = "<table>" + "".join(rows) + "</table>"
            else:
                tag = "h1" if is_title else "p"
                content = "".join(f"<{tag}>{escape(line)}</{tag}>" for line in lines if line)
            objects.append(f'<div data-review-region="{region}">{content}</div>')
        if not objects:
            objects.append("<p>No slide text available. See the original for visual content.</p>")
        slides.append(Part(part_id, title or f"Slide {len(slides) + 1}", "".join(objects)))
    package.warnings.add("Text omits drawings, charts, notes, transitions and master content.")
    return slides, 0


def column(index):
    result = ""
    while index:
        index, digit = divmod(index - 1, 26)
        result = chr(65 + digit) + result
    return result


def coordinate(ref):
    match = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", ref)
    if not match:
        raise ValueError("Invalid cell address")
    col = 0
    for char in match[1]:
        col = col * 26 + ord(char) - 64
    row = int(match[2])
    if row > 5000 or col > 256:
        raise ValueError("Sheet exceeds 5000 rows or 256 columns")
    return row, col


def cell_styles(package):
    if "xl/styles.xml" not in package.parts:
        return []
    root = package.tree("xl/styles.xml")
    formats = {"9": "0%", "10": "0.00%", "14": "yyyy-mm-dd", "3": "#,##0"}
    for item in root.findall("{*}numFmts/{*}numFmt"):
        formats[item.get("numFmtId")] = item.get("formatCode", "").split(";")[0]
    fonts = root.findall("{*}fonts/{*}font")
    styles = []
    for style in root.findall("{*}cellXfs/{*}xf"):
        font = int(style.get("fontId", "0"))
        bold = 0 <= font < len(fonts) and fonts[font].find("{*}b") is not None
        styles.append((formats.get(style.get("numFmtId"), ""), bold))
    return styles


def format_number(value, fmt, epoch1904):
    try:
        number = Decimal(value)
        if not number.is_finite() or abs(number.adjusted()) > 308:
            return value
        if fmt == "yyyy-mm-dd" and number == int(number):
            if not epoch1904 and number == 60:
                return "1900-02-29"
            epoch = date(1904, 1, 1) if epoch1904 else date(1899, 12, 30 if number > 60 else 31)
            return str(epoch + timedelta(days=int(number)))
        if fmt == "#,##0":
            return f"{number:,.0f}"
        if fmt in {"0%", "0.0%", "0.00%"}:
            return format(number, f".{max(0, len(fmt) - 3)}%")
    except (InvalidOperation, OverflowError, ValueError):
        pass
    return value


def spreadsheet(package):
    root = package.tree(package.main)
    properties = root.find("{*}workbookPr")
    epoch1904 = properties is not None and properties.get("date1904") in {"1", "true"}
    view = root.find("{*}bookViews/{*}workbookView")
    active = int(view.get("activeTab", "0")) if view is not None else 0
    styles = cell_styles(package)
    strings = []
    if "xl/sharedStrings.xml" in package.parts:
        strings = [text(item) for item in package.tree("xl/sharedStrings.xml").findall("{*}si")]
    sheets = []
    names = set()
    default = 0
    remaining = 30_000
    budget = 3 * MIB
    nodes = root.findall("{*}sheets/{*}sheet")
    for index, (node, sheet) in enumerate(package.linked(nodes, "worksheet")):
        if node.get("state", "visible") != "visible":
            package.warnings.add("Hidden sheets are omitted.")
            continue
        if index == active:
            default = len(sheets)
        part = "sheet-" + numeric_id(node.get("sheetId"))
        name = label(node.get("name", ""), 64)
        if not name or name.casefold() in names:
            raise ValueError("Missing or repeated sheet name")
        names.add(name.casefold())
        cells = {}
        rows, cols = 1, 1
        for cell in sheet.iterfind("{*}sheetData/{*}row/{*}c"):
            row, col = coordinate(cell.get("r", ""))
            rows, cols = max(rows, row), max(cols, col)
            if (row, col) in cells:
                raise ValueError("Duplicate cell address")
            formula = cell.find("{*}f")
            expression = clean(formula.text or "") if formula is not None else ""
            value = clean(cell.findtext("{*}v", ""))
            kind = cell.get("t", "n")
            style = int(cell.get("s", "0"))
            fmt, bold = styles[style] if 0 <= style < len(styles) else ("", False)
            classes = ["bold"] if bold else []
            if formula is not None and not value:
                package.warnings.add("Some formulas have no cached value.")
                value = "No cached value"
                classes.append("missing")
            elif kind == "s":
                key = int(value)
                if not 0 <= key < len(strings):
                    raise ValueError("Invalid shared string")
                value = strings[key]
            elif kind == "inlineStr":
                value = text(cell)
            elif kind == "b":
                value = {"1": "TRUE", "0": "FALSE"}.get(value, value)
            elif kind == "n" and value:
                classes.append("number")
                value = format_number(value, fmt, epoch1904)
            budget -= len(value) + len(expression)
            if budget < 0:
                raise ValueError("Workbook text limit exceeded")
            cells[row, col] = (value, expression, " ".join(classes))
        remaining -= rows * cols
        if remaining < 0:
            raise ValueError("Workbook exceeds 30,000 rectangular cells")
        widths = {}
        for col in sheet.iterfind("{*}cols/{*}col"):
            width = max(36, min(340, int(float(col.get("width", "12")) * 8)))
            for i in range(max(1, int(col.get("min"))), min(cols, int(col.get("max"))) + 1):
                widths[i] = width
        # Merged labels span blank neighbouring cells visually. Keep every address selectable.
        merged = {}
        for join in sheet.iterfind("{*}mergeCells/{*}mergeCell"):
            first, last = map(coordinate, join.get("ref", "").split(":"))
            if first[0] == last[0] and first[1] < last[1] <= cols:
                merged[first] = sum(widths.get(i, 118) for i in range(first[1], last[1] + 1))
        for point, (value, _, _) in cells.items():
            if point in merged or not value:
                continue
            col = point[1]
            longest = max((len(word) for word in value.split()), default=0)
            widths[col] = max(widths.get(col, 118), min(300, 22 + 9 * longest))
        headers = "".join(
            f'<th scope="col" style="width:{widths.get(i, 118)}px">{column(i)}</th>'
            for i in range(1, cols + 1)
        )
        table = [f'<table aria-label="{escape(name)}"><thead><tr><th></th>{headers}</tr></thead><tbody>']
        for r in range(1, rows + 1):
            table.append(f'<tr><th scope="row">{r}</th>')
            for c in range(1, cols + 1):
                address = column(c) + str(r)
                value, expression, classes = cells.get((r, c), ("", "", ""))
                content = escape(value)
                if (r, c) in merged:
                    content = f'<span style="width:{merged[r, c] - 18}px">{content}</span>'
                table.append(
                    f'<td data-review-region="{part}.{address.lower()}" data-cell="{address}"'
                    f' class="{classes}" data-formula="{escape(expression)}" tabindex="-1">{content}</td>'
                )
            table.append("</tr>")
        table.append("</tbody></table>")
        sheets.append(Part(part, name, "".join(table)))
    package.warnings.add(
        "Values come from the saved workbook. Formulas are never evaluated. Some formats are simplified."
    )
    return sheets, default


def extract(package):
    render = {"document": word, "presentation": powerpoint, "spreadsheet": spreadsheet}
    parts, default = render[package.kind](package)
    if not 1 <= len(parts) <= 200 or len({p.id for p in parts}) != len(parts):
        raise ValueError("Expected 1–200 unique visible parts")
    return parts, default
