"""学ぶ人が AI に読ませてよいと選んだ、手元のフォルダ

バックエンドがこの一覧を持ち、AI のツールはこの中のファイルだけを読む。選ぶのは準備画面（メインプロセスが OS のダイアログを開く）。
"""

import json
import os
import stat
from collections.abc import Iterator
from pathlib import Path

from quri_desktop_backend.credentials import write_private


class LocalFolders:
    def __init__(self, path: Path) -> None:
        self._path = path

    def roots(self) -> list[Path]:
        if not self._path.exists():
            return []
        return [Path(p) for p in json.loads(self._path.read_text(encoding="utf-8"))]

    def add(self, folder: Path) -> None:
        resolved = folder.resolve()
        if not resolved.is_dir():
            raise ValueError(f"フォルダではありません: {folder}")
        current = self.roots()
        if resolved not in current:
            self._save([*current, resolved])

    def remove(self, folder: Path) -> None:
        """roots() が返したパスのフォルダを外す"""
        # いまのリンク先を調べると、移動したあとに置かれたリンクの先の、別のフォルダを外してしまう
        self._save([p for p in self.roots() if p != folder])

    def resolve(self, path: str) -> Path | None:
        """選んだフォルダの中にあるファイルの実体の場所

        シンボリックリンクや .. で外を指すものと、隠しファイル・隠しフォルダの中（.env や .git など、
        学ぶ人が読ませるつもりのない設定や秘密が置かれやすい）と、サインインの情報があるアプリ自身の
        データの場所を指すものは None。
        """
        return _locate(Path(path), self.roots(), self._data_dir())

    def files(self) -> Iterator[Path]:
        """選んだフォルダにある、resolve が場所を返すファイル。読めない場所のフォルダには入らない"""
        roots = self.roots()
        data_dir = self._data_dir()
        for root in roots:
            for parent, folders, names in os.walk(root):
                here = Path(parent)
                folders[:] = sorted(
                    name for name in folders if here / name != data_dir and not _hidden(here / name)
                )
                for name in sorted(names):
                    if (found := _locate(here / name, roots, data_dir)) is not None:
                        yield found

    def _data_dir(self) -> Path:
        return self._path.parent.resolve()

    def _save(self, folders: list[Path]) -> None:
        write_private(self._path, json.dumps([str(p) for p in folders], ensure_ascii=False))


def _locate(path: Path, roots: list[Path], data_dir: Path) -> Path | None:
    try:
        resolved = path.resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if not resolved.is_file() or resolved.is_relative_to(data_dir):
        return None
    return resolved if any(_visible_inside(resolved, root) for root in roots) else None


def _visible_inside(path: Path, root: Path) -> bool:
    if not path.is_relative_to(root):
        return False
    depth = len(path.relative_to(root).parts)
    return not any(_hidden(p) for p in [path, *path.parents][:depth])


def _hidden(path: Path) -> bool:
    if path.name.startswith("."):
        return True
    try:
        status = path.stat()
    except OSError:
        return True
    # Windows の AppData や macOS の ~/Library は、名前ではなく OS の属性で隠れている
    return bool(
        getattr(status, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_HIDDEN
        or getattr(status, "st_flags", 0) & stat.UF_HIDDEN
    )
