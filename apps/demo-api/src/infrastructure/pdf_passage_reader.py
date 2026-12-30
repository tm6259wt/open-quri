"""公開された PDF から、選んだ文のあるページとその前後を読む。"""

import asyncio
import logging
import sqlite3
from pathlib import Path

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.passage_view import PageText, PassageView

from src.application.passages import PassageNotFoundError
from src.infrastructure.pdf_file import PdfReadError, read_pdf_pages

logger = logging.getLogger(__name__)

# 文の「それ」や「同様の流れ」が指す物は、前のページにあることが多い
_PAGES_BEFORE = 2
_PAGES_AFTER = 1


class PdfPassageReader:
    """索引にある公開の PDF を、教材の置き場所から読む（PassageReader）"""

    def __init__(self, conn: sqlite3.Connection, materials_dir: Path):
        self._conn = conn
        self._materials_dir = materials_dir.resolve()

    async def read(self, passage: MaterialPassage) -> PassageView:
        return await asyncio.to_thread(self._read, passage)

    def _read(self, passage: MaterialPassage) -> PassageView:
        row = self._conn.execute(
            "SELECT title, file_name FROM materials WHERE id = ? AND visible = 1",
            (str(passage.material_id),),
        ).fetchone()
        if row is None or Path(row["file_name"]).suffix.lower() != ".pdf":
            raise PassageNotFoundError
        first = max(1, passage.page_number - _PAGES_BEFORE)
        try:
            texts = read_pdf_pages(
                self._file(row["file_name"]), first=first, last=passage.page_number + _PAGES_AFTER
            )
        except (OSError, PdfReadError) as exc:
            # 索引にはあるのに開けないのは、置き場所の設定か PDF の問題なので、起動した人に知らせる
            logger.warning("教材の PDF を読めません: %s", row["file_name"], exc_info=True)
            raise PassageNotFoundError from exc
        if first + len(texts) <= passage.page_number:
            raise PassageNotFoundError
        pages = tuple(PageText(number, text) for number, text in enumerate(texts, first))
        return PassageView(passage, row["title"], pages)

    def _file(self, file_name: str) -> Path:
        """教材の置き場所の外を指すファイル名やリンクは開かない"""
        path = (self._materials_dir / file_name).resolve(strict=True)
        if not path.is_relative_to(self._materials_dir):
            raise PassageNotFoundError
        return path
