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

_REGION_SOURCE = 2880
_REGION_PICTURE = 1280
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
    path: Path, page_number: int, box: PageBox
) -> tuple[PagePicture, PagePicture]:
    """囲んだ所に枠を描いたページと、その所を拡大した絵を返す。回転を反映した後の画像で切り抜く。"""
    source = _render(path, page_number, _REGION_SOURCE)
    page = source.copy()
    page.thumbnail((_REGION_PICTURE, _REGION_PICTURE), Image.Resampling.LANCZOS)
    _draw_frame(page, box)

    # 拡大した絵にも枠を描いて外を薄くしないと、隣の物まで囲んだ所として説明する。
    inside = _pixels(box, source)
    enlarged = Image.blend(source, Image.new(source.mode, source.size, "white"), 0.6)
    enlarged.paste(source.crop(inside), inside[:2])
    _draw_frame(enlarged, box)
    margin = round(source.width * 0.03)
    left, top, right, bottom = inside
    enlarged = enlarged.crop(
        (
            max(0, left - margin),
            max(0, top - margin),
            min(source.width, right + margin),
            min(source.height, bottom + margin),
        )
    )
    enlarged.thumbnail((_REGION_PICTURE, _REGION_PICTURE), Image.Resampling.LANCZOS)
    return _png(page), _png(enlarged)


def _pixels(box: PageBox, image: Image.Image) -> tuple[int, int, int, int]:
    return (
        floor(box.left * image.width),
        floor(box.top * image.height),
        min(image.width, ceil((box.left + box.width) * image.width)),
        min(image.height, ceil((box.top + box.height) * image.height)),
    )


def _draw_frame(image: Image.Image, box: PageBox) -> None:
    """範囲の外側に枠を描く。ページの端まで囲んだ辺は、消えないように端に描く。"""
    left, top, right, bottom = _pixels(box, image)
    stroke = max(1, round(max(image.size) / 320))
    ImageDraw.Draw(image).rounded_rectangle(
        (
            max(0, left - stroke),
            max(0, top - stroke),
            min(image.width, right + stroke) - 1,
            min(image.height, bottom + stroke) - 1,
        ),
        radius=stroke,
        outline="#e8590c",
        width=stroke,
    )
