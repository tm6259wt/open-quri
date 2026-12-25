"""手元のファイルから、AI に渡すテキストを区切り（PDF のページ、スライド、テキストの行）ごとに取り出す

PDF と PowerPoint は拡張子で見分け、それ以外は中身がテキストとして読めるかで見分ける（拡張子を列挙しきれないため）。
図や画像の中の文字は取り出さない（テキストとして書かれたものだけ）。
"""

import codecs
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import TextIO

from pptx import Presentation
from pptx.shapes.base import BaseShape
from pptx.shapes.group import GroupShape
from pptx.slide import Slide
from pypdf import PdfReader

# 試す文字コードを絞るために読む、ファイルの先頭の大きさ
_SNIFF_BYTES = 8192
# テキストを少しずつ読む大きさ（文字）。大きいファイルや長い行も、これだけずつメモリに載せる
_CHUNK_CHARS = 65536
# EUC-JP を cp932 より先に試す（逆の順では、EUC-JP のテキストが cp932 の半角カナとして読めてしまう）
_ENCODINGS = ("utf-8", "euc_jp", "cp932")
_BOMS = (
    (codecs.BOM_UTF8, "utf-8-sig"),
    (codecs.BOM_UTF16_LE, "utf-16"),
    (codecs.BOM_UTF16_BE, "utf-16"),
)

# (始める区切りの番号, その区切りの何文字目から, 1 つの区切りから取る文字数の上限) → 区切りのテキスト
Sections = Callable[[int, int, int], Iterator[str]]


@dataclass(frozen=True)
class Document:
    """開いたファイル。区切りの数と、必要な区切りだけを順に読み出す方法"""

    total: int
    sections: Sections


def _clip(texts: Iterable[str], offset: int, limit: int) -> Iterator[str]:
    for index, text in enumerate(texts):
        start = offset if index == 0 else 0
        yield text[start : start + limit]


def _open_pdf(path: Path) -> Document:
    pages = PdfReader(path).pages

    def sections(first: int, offset: int, limit: int) -> Iterator[str]:
        # 読むページだけテキストを取り出す
        texts = ((pages[i].extract_text() or "").strip() for i in range(first - 1, len(pages)))
        return _clip(texts, offset, limit)

    return Document(len(pages), sections)


def _shape_texts(shapes: Iterator[BaseShape]) -> Iterator[str]:
    for shape in shapes:
        if isinstance(shape, GroupShape):
            yield from _shape_texts(iter(shape.shapes))
        elif shape.has_text_frame:
            yield shape.text_frame.text
        elif getattr(shape, "has_table", False):
            for row in shape.table.rows:
                yield " | ".join(cell.text for cell in row.cells)


def _slide_text(slide: Slide) -> str:
    texts = list(_shape_texts(iter(slide.shapes)))
    # ノートのページがあっても本文の欄がないことがあり、そのとき notes_text_frame は None
    notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
    if notes is not None and notes.text.strip():
        texts.append(f"[ノート] {notes.text}")
    return "\n".join(t for t in texts if t.strip()).strip()


def _open_pptx(path: Path) -> Document:
    slides = list(Presentation(str(path)).slides)

    def sections(first: int, offset: int, limit: int) -> Iterator[str]:
        return _clip((_slide_text(slide) for slide in slides[first - 1 :]), offset, limit)

    return Document(len(slides), sections)


def _decodes(data: bytes, encoding: str) -> bool:
    try:
        codecs.getincrementaldecoder(encoding)().decode(data, final=False)
    except UnicodeDecodeError:
        return False
    return True


def _candidate_encodings(head: bytes) -> list[str]:
    """ファイルの先頭のバイトから見た、試す文字コード"""
    for bom, encoding in _BOMS:
        if head.startswith(bom):
            return [encoding]
    return [encoding for encoding in _ENCODINGS if _decodes(head, encoding)]


def _head(path: Path) -> bytes:
    with path.open("rb") as file:
        return file.read(_SNIFF_BYTES)


def _count_lines(path: Path, encoding: str) -> int | None:
    """行の数。NUL を含む（バイナリ）なら None。その文字コードで最後まで読めなければ UnicodeDecodeError"""
    count = 0
    last = ""
    with path.open(encoding=encoding, newline=None) as file:
        while chunk := file.read(_CHUNK_CHARS):
            if "\x00" in chunk:
                return None
            count += chunk.count("\n")
            last = chunk[-1]
    return count + (1 if last and last != "\n" else 0)


def _read_line(file: TextIO, offset: int, limit: int) -> str | None:
    """次の 1 行の offset 文字目から limit 文字まで（残りは読み捨てる）。ファイルの終わりなら None"""
    kept: list[str] = []
    kept_chars = 0
    read_any = False
    while piece := file.readline(_CHUNK_CHARS):
        read_any = True
        ended = piece.endswith("\n")
        if ended:
            piece = piece[:-1]
        dropped = min(offset, len(piece))
        piece = piece[dropped:]
        offset -= dropped
        if kept_chars < limit:
            kept.append(piece[: limit - kept_chars])
            kept_chars += len(kept[-1])
        if ended:
            break
    return "".join(kept) if read_any else None


def _text_sections(path: Path, encoding: str) -> Sections:
    def sections(first: int, offset: int, limit: int) -> Iterator[str]:
        with path.open(encoding=encoding, newline=None) as file:
            for _ in range(first - 1):
                if _read_line(file, 0, 0) is None:
                    return
            while (line := _read_line(file, offset, limit)) is not None:
                yield line
                offset = 0

    return sections


def _open_text(path: Path) -> Document | None:
    """テキストのファイルを開く。テキストでなければ None

    先頭だけでは後ろにある NUL や読めない文字を見落とすので、最後まで読んで見分ける。
    """
    for encoding in _candidate_encodings(_head(path)):
        try:
            total = _count_lines(path, encoding)
        except UnicodeDecodeError:
            continue
        return None if total is None else Document(total, _text_sections(path, encoding))
    return None


@dataclass(frozen=True)
class Format:
    """ファイルの種類ごとの、区切りの呼び名、開き方と、AI に渡すときの書き方"""

    noun: str
    open: Callable[[Path], Document | None]
    render: Callable[[int, str], str]
    separator: str


def _render_page(noun: str) -> Callable[[int, str], str]:
    return lambda number, text: f"--- {noun} {number} ---\n{text}"


PDF = Format("ページ", _open_pdf, _render_page("ページ"), "\n\n")
PPTX = Format("スライド", _open_pptx, _render_page("スライド"), "\n\n")
# 行の番号はソースコードの何行目かを示せるように付ける。字下げを残すため行の中身は変えない
TEXT = Format("行", _open_text, lambda number, line: f"{number}\t{line}", "\n")

_BY_SUFFIX = {".pdf": PDF, ".pptx": PPTX}


def format_of(path: Path) -> Format:
    return _BY_SUFFIX.get(path.suffix.lower(), TEXT)


def is_readable(path: Path) -> bool:
    """一覧に出してよいか。テキストは読むときと同じ見分け方をし、PDF と PowerPoint は開かずに拡張子で決める"""
    return format_of(path) is not TEXT or _open_text(path) is not None
