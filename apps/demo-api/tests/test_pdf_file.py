from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from reportlab.pdfgen.canvas import Canvas

from src.infrastructure.pdf_file import read_pdf_pages, render_pdf_page


def test_画像だけのページも空文字列で残す(tmp_path: Path) -> None:
    path = tmp_path / "教材.pdf"
    pdf = Canvas(str(path))
    pdf.drawInlineImage(Image.new("RGB", (50, 50), "blue"), 50, 100)
    pdf.showPage()
    pdf.drawString(50, 100, "Next")
    pdf.save()

    assert read_pdf_pages(path) == ["", "Next"]


@pytest.mark.parametrize(
    ("size", "rotation", "expected"),
    [
        ((400, 800), 0, (640, 1280)),
        ((800, 400), 0, (1280, 640)),
        ((800, 400), 90, (1280, 640)),
        ((100000, 10), 0, (1280, 1)),
        ((1, 2), 0, (640, 1280)),
    ],
)
def test_回転後の長辺を指定した画素数にする(
    tmp_path: Path, size: tuple[int, int], rotation: int, expected: tuple[int, int]
) -> None:
    path = tmp_path / "教材.pdf"
    pdf = Canvas(str(path), pagesize=size)
    pdf.setPageRotation(rotation)
    pdf.showPage()
    pdf.save()

    picture = render_pdf_page(path, 1, long_side=1280)
    assert (picture.width, picture.height) == expected
    with Image.open(BytesIO(picture.data)) as image:
        assert image.format == "PNG"
        assert image.size == expected
