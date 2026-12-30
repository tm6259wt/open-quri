"""PDF の教材を読む。PDFium に触るのは、このモジュールだけにする"""

from contextlib import closing
from io import BytesIO
from math import ceil, floor, nextafter
from pathlib import Path
from threading import Lock

import pypdfium2 as pdfium
from PIL import Image, ImageDraw
from quri_chat_core.domain.value_objects.focus_view import PagePicture
from quri_chat_core.domain.value_objects.message_focus import PageBox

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
    return _png(_render(path, page_number, long_side))


def _render(path: Path, page_number: int, long_side: int) -> Image.Image:
    with (
        _pdfium_lock,
        pdfium.PdfDocument(path) as document,
        closing(document[page_number - 1]) as page,
    ):
        # render は画素数を切り上げるので、丸め誤差で長辺が 1 画素増えないようにする
        scale = nextafter(long_side / max(page.get_size()), 0)
        with closing(page.render(scale=scale)) as bitmap:
            return bitmap.to_pil().copy()


def _png(image: Image.Image) -> PagePicture:
    with image, BytesIO() as output:
        image.save(output, format="PNG")
        return PagePicture(output.getvalue(), "image/png", image.width, image.height)


def render_pdf_region(
    path: Path, page_number: int, box: PageBox, *, long_side: int
) -> tuple[PagePicture, PagePicture]:
    """PDFium が回転を反映した後の画像を使い、表示と同じ座標で切り抜く。"""
    image = _render(path, page_number, 2880)
    margin = image.width * 0.012
    crop = image.crop(
        (
            max(0, floor(box.left * image.width - margin)),
            max(0, floor(box.top * image.height - margin)),
            min(image.width, ceil((box.left + box.width) * image.width + margin)),
            min(image.height, ceil((box.top + box.height) * image.height + margin)),
        )
    )
    crop.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
    image.thumbnail((long_side, long_side), Image.Resampling.LANCZOS)
    stroke = max(1, round(image.width / 320))
    # 線は範囲の外に描く。ページの端まで囲んだ辺は、消えないように端に描く。
    left = max(0, floor(box.left * image.width) - stroke)
    top = max(0, floor(box.top * image.height) - stroke)
    right = min(image.width, ceil((box.left + box.width) * image.width) + stroke)
    bottom = min(image.height, ceil((box.top + box.height) * image.height) + stroke)
    # Pillow は線を内側に描き、右端と下端の画素も含む。
    ImageDraw.Draw(image).rounded_rectangle(
        (left, top, right - 1, bottom - 1), radius=stroke, outline="#e8590c", width=stroke
    )
    return _png(image), _png(crop)
