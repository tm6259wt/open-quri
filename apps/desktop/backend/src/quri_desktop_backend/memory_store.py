"""学習メモリの配置規則と、ローカルファイルへの保存を扱う。"""

import os
import re
import tempfile
from pathlib import Path

from quri_desktop_backend.confined_path import resolve_within

OVERVIEW_FILE = "memory.md"
_DETAILS_DIR = "details"
_DETAIL_PATH = re.compile(rf"{_DETAILS_DIR}/[a-z0-9]+(?:-[a-z0-9]+)*\.md")


def detail_path(slug: str) -> str:
    return f"{_DETAILS_DIR}/{slug}.md"


def is_detail_path(name: str) -> bool:
    return _DETAIL_PATH.fullmatch(name) is not None


class MemoryRepository:
    def __init__(self, destination: Path, *, base: Path) -> None:
        self._destination = destination
        self._base = base

    @property
    def destination(self) -> Path:
        return resolve_within(self._destination, self._base)

    def create(self, files: dict[str, str]) -> None:
        """同じファイルシステム内で書き終えてから公開し、既存メモリは上書きしない。"""
        destination = self.destination
        if destination.exists():
            raise FileExistsError(
                "保存先が存在します。初回生成は新しいディレクトリを指定してください。"
            )
        if any(name != OVERVIEW_FILE and not is_detail_path(name) for name in files):
            raise ValueError("メモリの保存パスが不正です。")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".memory-") as temporary:
            staged = Path(temporary) / "memory"
            staged.mkdir(mode=0o700)
            for name, text in files.items():
                path = staged / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding="utf-8")
                path.chmod(0o600)
            os.rename(staged, destination)
