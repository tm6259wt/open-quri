"""PDF の教材を読む。PDFium に触るのは、このモジュールだけにする"""

from contextlib import closing
from io import BytesIO
from math import nextafter
from pathlib import Path
from threading import Lock

import pypdfium2 as pdfium
from quri_chat_core.domain.value_objects.passage_view import PagePicture

# PDFium は異なる文書でも複数のスレッドから同時に呼べない。
_pdfium_lock = Lock()


class PdfReadError(ValueError):
    """PDF から文字を取り出せない。"""


def read_pdf_pages(path: Path, *, first: int = 1, last: int | None = None) -> list[str]:
    """元のページ番号を保つため、白紙も空文字列として返す。"""
    pages = []
    try:
        with _pdfium_lock, pdfium.PdfDocument(path) as document:
            end = len(document) if last is None else min(last, len(document))
            for index in range(first - 1, end):
                page = document[index]
                with closing(page), closing(page.get_textpage()) as text:
                    pages.append(text.get_text_bounded().replace("\r\n", "\n"))
    except (pdfium.PdfiumError, OSError) as exc:
        raise PdfReadError(
            f"PDF を読めません。破損やパスワードの有無を確認してください: {path.name}"
        ) from exc
    return pages


def render_pdf_page(path: Path, page_number: int, *, long_side: int) -> PagePicture:
    """選んだ文のページだけを、回転後の縦横比を保って PNG にする。"""
    with (
        _pdfium_lock,
        pdfium.PdfDocument(path) as document,
        closing(document[page_number - 1]) as page,
    ):
        # render は画素数を切り上げるので、丸め誤差で長辺が 1 画素増えないようにする
        scale = nextafter(long_side / max(page.get_size()), 0)
        with closing(page.render(scale=scale)) as bitmap:
            image = bitmap.to_pil().copy()
    with image, BytesIO() as output:
        image.save(output, format="PNG")
        return PagePicture(output.getvalue(), "image/png", image.width, image.height)
