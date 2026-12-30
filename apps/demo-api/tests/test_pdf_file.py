from pathlib import Path

from PIL import Image
from reportlab.pdfgen.canvas import Canvas

from src.infrastructure.pdf_file import read_pdf_pages


def test_画像だけのページも空文字列で残す(tmp_path: Path) -> None:
    path = tmp_path / "教材.pdf"
    pdf = Canvas(str(path))
    pdf.drawInlineImage(Image.new("RGB", (50, 50), "blue"), 50, 100)
    pdf.showPage()
    pdf.drawString(50, 100, "Next")
    pdf.save()

    assert read_pdf_pages(path) == ["", "Next"]
