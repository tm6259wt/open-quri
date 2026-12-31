"""公開された PDF から、質問の対象に応じて必要なページを読む。"""

import asyncio
import logging
import sqlite3
from pathlib import Path
from typing import assert_never

from quri_chat_core.domain.value_objects.focus_view import (
    FocusView,
    PagePicture,
    PageText,
    PageView,
    PassageView,
    RegionView,
)
from quri_chat_core.domain.value_objects.message_focus import (
    MaterialPage,
    MaterialPassage,
    MaterialRegion,
    MessageFocus,
)

from src.application.focus_reader import FocusNotFoundError
from src.infrastructure.pdf_file import (
    PdfReadError,
    read_pdf_pages,
    render_pdf_page,
    render_pdf_region,
)

logger = logging.getLogger(__name__)

# 文の「それ」や「同様の流れ」が指す物は、前のページにあることが多い
_PAGES_BEFORE = 2
_PAGES_AFTER = 1
# 960 px では小さい値を 6 件中 1 件読み違え、1280 px を超えると返事が遅くなった
_EXPLANATION_LONG_SIDE = 1280


class PdfFocusReader:
    """索引にある公開の PDF を、教材の置き場所から読む（FocusReader）"""

    def __init__(
        self,
        conn: sqlite3.Connection,
        materials_dir: Path,
        *,
        long_side: int = _EXPLANATION_LONG_SIDE,
    ):
        self._long_side = long_side
        self._conn = conn
        self._materials_dir = materials_dir.resolve()

    async def read(self, focus: MessageFocus) -> FocusView:
        return await asyncio.to_thread(self._read, focus)

    def _read(self, focus: MessageFocus) -> FocusView:
        row = self._conn.execute(
            "SELECT title, file_name FROM materials WHERE id = ? AND visible = 1",
            (str(focus.material_id),),
        ).fetchone()
        if row is None or Path(row["file_name"]).suffix.lower() != ".pdf":
            raise FocusNotFoundError
        if isinstance(focus, MaterialPage):
            first = last = focus.page_number
        else:
            first = max(1, focus.page_number - _PAGES_BEFORE)
            last = focus.page_number + _PAGES_AFTER
        try:
            # 置き場所の外を指すファイル名やリンクは開かない
            path = (self._materials_dir / row["file_name"]).resolve(strict=True)
            if not path.is_relative_to(self._materials_dir):
                raise PdfReadError(f"教材の置き場所の外にあります: {path}")
            texts = read_pdf_pages(path, first=first, last=last)
        except (OSError, PdfReadError) as exc:
            # 索引にはあるのに開けないのは、置き場所の設定か PDF の問題なので、起動した人に知らせる
            logger.warning("教材の PDF を読めません: %s", row["file_name"], exc_info=True)
            raise FocusNotFoundError from exc
        if first + len(texts) <= focus.page_number:
            raise FocusNotFoundError
        pages = tuple(PageText(number, text) for number, text in enumerate(texts, first))
        if isinstance(focus, MaterialRegion):
            try:
                picture, enlargement = render_pdf_region(path, focus.page_number, focus.box)
            except Exception as exc:
                logger.warning(
                    "選んだ所の画像を作れません: %s p.%d",
                    path.name,
                    focus.page_number,
                    exc_info=True,
                )
                raise FocusNotFoundError from exc
            return RegionView(focus, row["title"], pages, picture, enlargement)
        picture = _picture(path, focus.page_number, self._long_side)
        if isinstance(focus, MaterialPage):
            return PageView(focus, row["title"], (pages[0],), picture)
        if isinstance(focus, MaterialPassage):
            return PassageView(focus, row["title"], pages, picture)
        assert_never(focus)


def _picture(path: Path, page_number: int, long_side: int) -> PagePicture | None:
    """図が見えなくても文字だけで説明できるので、画像を作れないときは質問を断らない"""
    try:
        return render_pdf_page(path, page_number, long_side=long_side)
    except Exception:
        logger.warning(
            "ページの画像を作れないため、文字だけを渡します: %s p.%d",
            path.name,
            page_number,
            exc_info=True,
        )
        return None
