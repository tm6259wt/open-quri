"""公開された PDF から、選んだ文の前後を読む。"""

import asyncio
import sqlite3
from pathlib import Path

from quri_chat_core.domain.value_objects.message_focus import MaterialPassage
from quri_chat_core.domain.value_objects.passage_view import PageText, PassageView

from src.application.passages import PassageNotFoundError
from src.infrastructure.pdf_file import PdfReadError, read_pdf_pages


class PdfPassageReader:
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
        try:
            path = (self._materials_dir / row["file_name"]).resolve(strict=True)
            if not path.is_relative_to(self._materials_dir) or not path.is_file():
                raise PassageNotFoundError
            first = max(1, passage.page_number - 2)
            texts = read_pdf_pages(path, first=first, last=passage.page_number + 1)
        except (OSError, PdfReadError) as exc:
            raise PassageNotFoundError from exc
        if first + len(texts) <= passage.page_number:
            raise PassageNotFoundError
        pages = tuple(PageText(number, text) for number, text in enumerate(texts, first))
        return PassageView(passage, row["title"], pages)
