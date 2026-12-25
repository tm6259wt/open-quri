"""学習メモリの配置規則と、ローカルファイルへの保存を扱う。"""

import os
import re
import shutil
import tempfile
import warnings
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from pydantic import TypeAdapter

from quri_desktop_backend.confined_path import resolve_within
from quri_desktop_backend.memory_models import ProcessedThread

OVERVIEW_FILE = "memory.md"
PROCESSING_FILE = ".processing.json"
DETAILS_DIRECTORY = "details"
_DETAIL_PATH = re.compile(rf"{DETAILS_DIRECTORY}/[a-z0-9]+(?:-[a-z0-9]+)*\.md")
_PROCESSING = TypeAdapter(dict[str, ProcessedThread])


def detail_path(slug: str) -> str:
    return f"{DETAILS_DIRECTORY}/{slug}.md"


def is_detail_path(name: str) -> bool:
    return _DETAIL_PATH.fullmatch(name) is not None


@dataclass(frozen=True)
class MemorySnapshot:
    overview: str
    details: dict[str, str]
    processing: dict[str, ProcessedThread] | None = None

    @classmethod
    def from_markdown(
        cls, files: dict[str, str], *, processing: dict[str, ProcessedThread] | None = None
    ) -> "MemorySnapshot":
        if OVERVIEW_FILE not in files:
            raise ValueError("概要のmemory.mdがありません。")
        return cls(
            files[OVERVIEW_FILE], {p: t for p, t in files.items() if p != OVERVIEW_FILE}, processing
        )

    @property
    def markdown(self) -> dict[str, str]:
        return {OVERVIEW_FILE: self.overview, **self.details}

    @property
    def files(self) -> dict[str, str]:
        files = self.markdown
        if self.processing is not None:
            files[PROCESSING_FILE] = (
                _PROCESSING.dump_json(self.processing, indent=2).decode() + "\n"
            )
        return files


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
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".memory-") as temporary:
            staged = Path(temporary) / "memory"
            self._write(staged, files)
            os.rename(staged, destination)

    def get(self) -> MemorySnapshot:
        return self._read(self.destination)

    def _read(self, folder: Path) -> MemorySnapshot:
        if not folder.is_dir():
            raise FileNotFoundError("保存済みメモリがありません。先に初回生成してください。")
        files = {}
        for path in sorted(folder.rglob("*")):
            name = path.relative_to(folder).as_posix()
            if path.is_symlink():
                raise ValueError("メモリ内のシンボリックリンクは読み込めません。")
            if path.name == ".DS_Store" and path.is_file():
                continue
            if path.is_dir() and name == DETAILS_DIRECTORY:
                continue
            if not path.is_file() or (
                name not in {OVERVIEW_FILE, PROCESSING_FILE} and not is_detail_path(name)
            ):
                raise ValueError("メモリ以外のファイルがあるため更新できません。")
            files[name] = path.read_text(encoding="utf-8")
        text = files.pop(PROCESSING_FILE, None)
        processing = _PROCESSING.validate_json(text) if text is not None else None
        return MemorySnapshot.from_markdown(files, processing=processing)

    def _write(
        self, folder: Path, files: dict[str, str], *, reuse: dict[str, Path] | None = None
    ) -> None:
        if any(n not in {OVERVIEW_FILE, PROCESSING_FILE} and not is_detail_path(n) for n in files):
            raise ValueError("メモリの保存パスが不正です。")
        folder.mkdir(mode=0o700)
        for name, text in files.items():
            path = folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if reuse is not None and name in reuse:
                os.link(reuse[name], path)
            else:
                path.write_text(text, encoding="utf-8")
                path.chmod(0o600)

    def replace(self, memory: MemorySnapshot, *, previous: MemorySnapshot) -> bool:
        """候補を書き終えてから差し替え、通常の反映失敗では原本へ戻す。"""
        destination = self.destination
        if self.get() != previous:
            raise ValueError("処理中にメモリが変更されたため更新を中止しました。")
        if memory == previous:
            return False
        files = memory.files
        with tempfile.TemporaryDirectory(
            dir=destination.parent, prefix=".memory-update-"
        ) as temporary:
            staged = Path(temporary) / "memory"
            old_files = previous.files
            self._write(
                staged,
                files,
                reuse={n: destination / n for n, text in files.items() if old_files.get(n) == text},
            )
            if self.get() != previous:
                raise ValueError("処理中にメモリが変更されたため更新を中止しました。")
            # 復元自体に失敗しても、原本を一時領域の自動削除に巻き込まない。
            backup = destination.with_name(f".{destination.name}.previous-{uuid4().hex}")
            try:
                os.rename(destination, backup)
                if self._read(backup) != previous:
                    raise ValueError("反映直前にメモリが変更されたため更新を中止しました。")
                os.rename(staged, destination)
            except BaseException:
                if backup.exists() or backup.is_symlink():
                    os.rename(backup, destination)
                raise
            try:
                shutil.rmtree(backup)
            except OSError:
                warnings.warn(
                    f"更新は完了しましたが、退避データを削除できませんでした: {backup}",
                    UserWarning,
                    stacklevel=2,
                )
        return True
