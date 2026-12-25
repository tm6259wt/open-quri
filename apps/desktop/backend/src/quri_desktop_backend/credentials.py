"""ChatGPT の資格情報と、このインストールの host_id を保存する

検証用に、利用者だけが読めるファイル（0600）へ JSON で保存する。製品では OS の資格情報保管庫
（macOS のキーチェーン、Windows の資格情報マネージャー）に置き換える。
"""

import asyncio
import json
import os
import sys
import tempfile
import uuid
from dataclasses import asdict
from pathlib import Path

from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTCredentials


def default_data_dir() -> Path:
    """OS ごとのアプリのデータの場所。QURI_DESKTOP_DATA_DIR で上書きできる"""
    if override := os.environ.get("QURI_DESKTOP_DATA_DIR"):
        return Path(override)
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Quri Desktop"
    if sys.platform == "win32":
        return Path(os.environ["APPDATA"]) / "Quri Desktop"
    return Path.home() / ".local" / "share" / "quri-desktop"


def write_private(path: Path, text: str) -> None:
    """利用者だけが読める権限で、途中で落ちても壊れないように書き換える"""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        os.chmod(tmp, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def load_or_create_host_id(data_dir: Path) -> str:
    """このインストールを表す ID。OpenAI はインストールごとに同じ値を送ることを求める"""
    path = data_dir / "host_id"
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    host_id = uuid.uuid4().urn
    write_private(path, host_id)
    return host_id


class FileCredentialStore:
    """OpenAIChatGPTCredentialSource の実装。更新されたトークンを保存し直す（refresh token は使い捨て）"""

    def __init__(self, path: Path) -> None:
        self._path = path

    def exists(self) -> bool:
        return self._path.exists()

    def read(self) -> OpenAIChatGPTCredentials:
        data = json.loads(self._path.read_text(encoding="utf-8"))
        return OpenAIChatGPTCredentials(**data)

    def write(self, credentials: OpenAIChatGPTCredentials) -> None:
        write_private(self._path, json.dumps(asdict(credentials)))

    def delete(self) -> None:
        self._path.unlink(missing_ok=True)

    # OpenAIChatGPTCredentialSource の口。ファイルの読み書きでイベントループを止めないよう、スレッドで行う
    async def load(self) -> OpenAIChatGPTCredentials:
        return await asyncio.to_thread(self.read)

    async def save(self, credentials: OpenAIChatGPTCredentials) -> None:
        await asyncio.to_thread(self.write, credentials)
