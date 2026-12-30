"""Light parser backend: each format comes out as Markdown with its structure."""

from pathlib import Path

import pytest

from rag import normalize
from rag.parsers import DocumentParser, light_markdown


def _minimal_pdf(lines: list[str]) -> bytes:
    """A valid one-page PDF with the given text lines (Helvetica)."""
    content = "BT /F1 12 Tf 72 720 Td 14 TL " + " ".join(f"({l}) Tj T*" for l in lines) + " ET"
    objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def test_pdf(tmp_path: Path):
    p = tmp_path / "a.pdf"
    p.write_bytes(_minimal_pdf(["Savings account", "Minimum balance is 5000 rupees."]))
    md = light_markdown(p, "pdf")
    assert "Savings account" in md and "Minimum balance is 5000 rupees." in md


def test_docx_keeps_headings_lists_tables_in_order(tmp_path: Path):
    docx = pytest.importorskip("docx")
    d = docx.Document()
    d.add_heading("Loans", level=1)
    d.add_paragraph("Intro text.")
    d.add_paragraph("First item", style="List Bullet")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Type", "Rate"
    t.cell(1, 0).text, t.cell(1, 1).text = "Home | fixed", "8%"
    d.add_heading("Details", level=2)
    p = tmp_path / "a.docx"
    d.save(p)
    md = light_markdown(p, "docx")
    assert md.index("# Loans") < md.index("Intro text.") < md.index("- First item")
    assert "| Type | Rate |" in md and "Home \\| fixed" in md
    assert md.index("| Type | Rate |") < md.index("## Details")


def test_pptx_slides_titles_bullets_tables(tmp_path: Path):
    pptx = pytest.importorskip("pptx")
    from pptx.util import Inches

    prs = pptx.Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = "Agenda"
    body = s.placeholders[1].text_frame
    body.text = "Welcome"
    sub = body.add_paragraph()
    sub.text, sub.level = "Details", 1
    tbl = s.shapes.add_table(2, 2, Inches(1), Inches(4), Inches(4), Inches(1)).table
    tbl.cell(0, 0).text, tbl.cell(0, 1).text = "City", "ATMs"
    tbl.cell(1, 0).text, tbl.cell(1, 1).text = "Pune", "12"
    s.notes_slide.notes_text_frame.text = "Speak slowly"
    p = tmp_path / "a.pptx"
    prs.save(p)
    md = light_markdown(p, "pptx")
    assert "## Slide 1: Agenda" in md
    assert "- Welcome" in md and "  - Details" in md
    assert "| City | ATMs |" in md and "| Pune | 12 |" in md
    assert "Notes: Speak slowly" in md
    assert md.count("Agenda") == 1  # title is not repeated as a bullet


def test_html_drops_scripts_keeps_structure(tmp_path: Path):
    p = tmp_path / "a.htm"
    p.write_text("<html><head><style>x{}</style></head><body><h2>Cards</h2>"
                 "<script>alert(1)</script><ul><li>Gold</li></ul></body></html>")
    md = light_markdown(p, "htm")
    assert "## Cards" in md and "- Gold" in md
    assert "alert" not in md and "x{}" not in md


def test_parser_envelope_normalises(tmp_path: Path):
    p = tmp_path / "notes.md"
    p.write_text("# Title\n\n\n\nBody   \n")
    parsed = DocumentParser(p).parse()
    parsed["source_name"] = "notes.md"
    doc = normalize.to_document(parsed)
    assert doc.page_content == "# Title\n\nBody"
    assert doc.metadata["file_type"] == "md" and doc.metadata["source"] == "notes.md"


def test_unsupported_suffix(tmp_path: Path):
    p = tmp_path / "a.exe"
    p.write_bytes(b"MZ")
    with pytest.raises(ValueError):
        DocumentParser(p).parse()
