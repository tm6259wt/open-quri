"""チャットの AI が、学ぶ人の選んだ手元のフォルダのファイルを探して読むツールと、その使い方の指示"""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from quri_desktop_backend.local_files.documents import Document, Format, format_of, is_readable
from quri_desktop_backend.local_files.folders import LocalFolders

logger = logging.getLogger(__name__)

LOCAL_FILES_INSTRUCTIONS = """\
# 学ぶ人の手元のファイルを読むとき

学ぶ人は、この PC のフォルダを選んで、そこにある PDF・PowerPoint・テキストのファイル（メモ、ソースコード、設定ファイルなど）を読ませられる。学ぶ人が手元の資料・スライド・ファイルに触れたら、list_local_files で探し、read_local_file で読んでから答える。
- 答えには、どのファイルの何ページ（何枚目のスライド、何行目）に基づくかを書く。
- 長いファイルは一度に読み切れないので、結果の最後にある start で続きを読む。
- 図や画像の中の文字は読めない。読めなかった部分は推測で補わず、そう伝える。
"""

# 1 回で返す本文の上限（文字。行の番号や区切りも含む）。超えるページは次の呼び出しで読ませる
_MAX_CHARS = 40_000
# 一覧に出す数の上限。超えたら、フォルダを絞ってもらう
_MAX_FILES = 500

_NO_FOLDERS = "読めるフォルダがありません。学ぶ人に、準備画面の「手元のフォルダ」で読ませたいフォルダを選んでもらってください。"
_MORE_FILES = "ほかにもファイルがあります。探しているものがなければ、学ぶ人に、準備画面の「手元のフォルダ」で広いフォルダを外し、読ませたいファイルのあるフォルダに絞って選び直してもらってください。"


class LocalFileTools:
    def __init__(self, folders: LocalFolders) -> None:
        self._folders = folders

    def list_local_files(self) -> str:
        """学ぶ人が選んだフォルダにある、読めるファイルの一覧（path・大きさ）を JSON で返す。"""
        if not self._folders.roots():
            return _NO_FOLDERS
        files: set[Path] = set()
        more = False
        for path in self._folders.files():
            if path in files or not _readable(path):
                continue
            if len(files) == _MAX_FILES:
                more = True
                break
            files.add(path)
        listed = [{"path": str(p), "kilobytes": p.stat().st_size // 1024} for p in sorted(files)]
        if more:
            return json.dumps({"files": listed, "message": _MORE_FILES}, ensure_ascii=False)
        return json.dumps(listed, ensure_ascii=False)

    async def read_local_file(
        self, path: str, start: int = 1, end: int | None = None, offset: int = 0
    ) -> str:
        """手元のファイルのテキストを、PDF はページ、PowerPoint はスライド、テキストは行の番号を付けて返す。

        Args:
            path: list_local_files の path
            start: 読み始める番号（PDF はページ、PowerPoint はスライド、テキストは行。1 から）
            end: 読み終える番号（省くと最後まで。量が多いと途中で止め、続きの start を伝える）
            offset: start のページ・スライド・行の何文字目から読むか（0 から。結果の最後に続きの offset が書かれたときだけ渡す）
        """
        resolved = self._folders.resolve(path)
        if resolved is None:
            return f"読めません: 学ぶ人が選んだフォルダの中に見つかりません。list_local_files で path を確かめてください: {path}"
        return await asyncio.to_thread(_read, resolved, start, end, offset)


@dataclass(frozen=True)
class _Excerpt:
    """1 回で返す量に収めた、続いた区切り"""

    blocks: list[str]
    # 最後に載せた区切りの番号
    shown: int
    # 続きを読む位置（番号, その中の文字の位置）。最後まで返せたら None
    resume: tuple[int, int] | None


def _take(format_: Format, document: Document, first: int, last: int, offset: int) -> _Excerpt:
    # 上限を 1 文字超えて受け取り、区切りがこの結果に収まりきるかを見分ける
    sections = document.sections(first, offset, _MAX_CHARS + 1)
    blocks: list[str] = []
    used = 0
    for number, text in zip(range(first, last + 1), sections, strict=False):
        block = format_.render(number, text)
        added = len(block) + (len(format_.separator) if blocks else 0)
        if used + added > _MAX_CHARS:
            if blocks:
                return _Excerpt(blocks, number - 1, (number, 0))
            # 1 つの区切りだけで上限を超えるときは、切ったところから同じ区切りの続きを読ませる
            room = _MAX_CHARS - len(format_.render(number, ""))
            return _Excerpt([format_.render(number, text[:room])], number, (number, offset + room))
        blocks.append(block)
        used += added
    return _Excerpt(blocks, first + len(blocks) - 1, None)


def _resume_guide(noun: str, number: int, position: int) -> str:
    if position:
        return (
            f"{noun} {number} は長いため、ここで切りました。"
            f"続きは start={number}, offset={position} で読んでください。"
        )
    return f"続きは start={number} で読んでください。"


def _read(path: Path, start: int, end: int | None, offset: int) -> str:
    try:
        format_ = format_of(path)
        document = format_.open(path)
        if document is None:
            return f"読めません: PDF・PowerPoint・テキストのファイルではありません: {path}"
        noun = format_.noun
        if document.total == 0:
            return f"「{path.name}」 全 0 {noun}（中身がありません）"
        first = max(start, 1)
        skip = max(offset, 0)
        last = document.total if end is None else min(end, document.total)
        if first > last:
            return (
                f"読めません: 「{path.name}」は全 {document.total} {noun}です。"
                f"start と end は 1〜{document.total} の間で指定してください。"
            )
        excerpt = _take(format_, document, first, last, skip)
    except Exception:
        logger.exception("手元のファイルを読めませんでした: %s", path)
        return f"読めません: ファイルが壊れているか、暗号化されているか、文字コードがわかりません: {path}"
    begin = f"{noun} {first} の {skip + 1} 文字目から" if skip else f"{noun} {first}"
    parts = [
        f"「{path.name}」 全 {document.total} {noun}（{begin}〜{excerpt.shown}）",
        format_.separator.join(excerpt.blocks),
    ]
    if excerpt.resume is not None:
        parts.append(_resume_guide(noun, *excerpt.resume))
    return "\n\n".join(parts)


def _readable(path: Path) -> bool:
    try:
        return is_readable(path)
    except OSError:
        return False


def local_file_tools(*, folders: LocalFolders) -> list[Callable[..., Awaitable[str] | str]]:
    tools = LocalFileTools(folders)
    return [tools.list_local_files, tools.read_local_file]
